#!/usr/bin/env node
/*
 * Nuzzles — hook for Claude Code, Codex and AGY (Antigravity)
 * Licensed under the Apache License, Version 2.0
 *
 * Claude Code, Codex (`--agent codex`), and AGY (`--agent agy`) call this for
 * every registered hook event and pipe the event JSON on stdin. We fold the
 * event into a small per-session state file:
 *
 *   ~/.nuzzles/sessions/<session_id>.json
 *
 * The widget app polls that folder and shows one pet per file. On a remote
 * machine (installed with --remote), the state is also POSTed to the widget
 * through an SSH tunnel.
 *
 * Rules this script lives by:
 *   - never print to stdout for Claude Code (for UserPromptSubmit/SessionStart,
 *     stdout would be injected into the model's context). Codex wants "{}" from
 *     Stop/SubagentStop/Interrupt hooks, and AGY expects JSON on stdout (e.g.
 *     {"decision":"allow"} for PreToolUse/Stop and "{}" otherwise).
 *   - never block, never fail: always exit 0, log errors to a file
 *   - stdlib only, so it starts fast
 *
 * Opt a session out entirely with:  NUZZLES=off claude ...   (or codex / agy)
 * (The project used to be called Nudgelings, and before that Claude Bats; the
 * old NUDGELINGS* and CLAUDE_BATS* variable names still work.)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

// NUZZLES_X, else the older NUDGELINGS_X / CLAUDE_BATS_X (see lib/names.js)
const envAny = (suffix, source = process.env) => {
  for (const p of ['NUZZLES', 'NUDGELINGS', 'CLAUDE_BATS']) { const v = source[suffix ? `${p}_${suffix}` : p]; if (v) return v; }
  return '';
};
const BASE = envAny('DIR') || path.join(os.homedir(), '.nuzzles');
const SESS_DIR = path.join(BASE, 'sessions');
const LOG_FILE = path.join(BASE, 'hook-errors.log');
const REMOTE_FILE = path.join(BASE, 'remote.json');
// One short line per event (time, agent, event, session id): lets
// `npm run doctor` tell whether Claude Code / Codex are calling us at all.
const ACTIVITY_FILE = path.join(BASE, 'activity.log');

const MAX_TEXT = 400;
const ATTENTION_PRIORITY = { question: 3, plan: 2, permission: 1 };
const AUTH_ERRORS = new Set(['authentication_failed', 'oauth_org_not_allowed', 'cloud_credential_error']);
const BILLING_ERRORS = new Set(['billing_error', 'account_on_hold']);
const BUSY_ERRORS = new Set(['overloaded', 'server_error']);
// Shell tools: Claude Code calls it Bash; Codex reports its shell / exec tools
// under these names; AGY calls it run_command.
const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'shell', 'local_shell', 'exec_command', 'unified_exec', 'container.exec', 'run_command']);
const AGENTS = new Set(['claude', 'codex', 'agy']);
const JSON_REPLY_EVENTS = new Set(['Stop', 'SubagentStop', 'Interrupt']);
const AGY_DECISION_EVENTS = new Set(['PreToolUse', 'Stop']);
// Tools that stop and ask you something; the question is answered when the
// tool returns. (Claude Code: AskUserQuestion, AGY: ask_question, Codex:
// request_user_input.)
const QUESTION_TOOLS = new Set(['AskUserQuestion', 'ask_question', 'request_user_input']);
// Codex's request_user_input_async returns {"accepted":true} at once and the
// answer arrives later as a new prompt, so its question stays open past
// PostToolUse and Stop, until you reply (UserPromptSubmit) or press Esc.
const ASYNC_QUESTION_TOOLS = new Set(['request_user_input_async']);

function logError(err) {
  try {
    fs.mkdirSync(BASE, { recursive: true });
    const line = `[${new Date().toISOString()}] ${err && err.stack ? err.stack : String(err)}\n`;
    fs.appendFileSync(LOG_FILE, line);
  } catch (_) { /* nothing else we can do */ }
}

function logActivity(agent, ev, note = '') {
  try {
    fs.mkdirSync(BASE, { recursive: true });
    const sid = String(ev.session_id || '').slice(0, 8);
    fs.appendFileSync(ACTIVITY_FILE, `${new Date().toISOString()} ${agent} ${ev.hook_event_name} ${sid}${note ? ' ' + note : ''}\n`);
    // keep it small: past 64 KB, keep the newest 300 lines
    if (ev.hook_event_name === 'SessionStart' && fs.statSync(ACTIVITY_FILE).size > 64 * 1024) {
      const lines = fs.readFileSync(ACTIVITY_FILE, 'utf8').trim().split('\n');
      fs.writeFileSync(ACTIVITY_FILE, lines.slice(-300).join('\n') + '\n');
    }
  } catch (_) { /* best effort */ }
}

// Codex runs hooks in the background and they can finish out of order. Drop
// events that arrive after the thing they describe is already over, so a pet
// never goes back to "Running…" after the turn has ended.
const TURN_EVENTS = new Set(['PreToolUse', 'PermissionRequest', 'PostToolUse', 'PreCompact', 'PostCompact']);
function isLate(state, ev) {
  const name = ev.hook_event_name;
  if (ev.turn_id && TURN_EVENTS.has(name) && (state.closed_turns || []).includes(ev.turn_id)) return true;
  if ((name === 'PreToolUse' || name === 'PermissionRequest') && ev.tool_use_id && (state.done_tools || []).includes(ev.tool_use_id)) return true;
  return false;
}
function remember(list, id, keep) {
  const out = (list || []).filter(x => x !== id);
  out.push(id);
  return out.slice(-keep);
}

// ---------------------------------------------------------------- helpers --

function clip(text, n = MAX_TEXT) {
  if (text == null) return '';
  let s = String(text).replace(/\s+/g, ' ').trim();
  if (s.length > n) s = s.slice(0, n - 1) + '…';
  return s;
}

function base(p) {
  if (!p) return '';
  return String(p).split(/[\\/]/).filter(Boolean).pop() || String(p);
}

// What you typed, minus the context the IDE extensions wrap around it
// (<ide_opened_file>, <ide_selection>…) and other machine-added blocks.
function cleanPrompt(p) {
  return String(p || '')
    .replace(/<pasted_content[\s\S]*?<\/pasted_content[^>]*>/g, '[pasted]')
    .replace(/<(ide_[a-z_]+|system-reminder|command-message|local-command-stdout)\b[^>]*>[\s\S]*?<\/\1>/g, ' ')
    .replace(/<(command-name|command-args)>([\s\S]*?)<\/\1>/g, ' $2 ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Session names the way Claude Code shows them: a custom name (/rename,
// --name, a rename in the IDE) beats the generated title. Generated titles
// only live in the transcript, as {"type":"ai-title","aiTitle":…} lines next to
// {"type":"custom-title","customTitle":…}. That format is undocumented, so this
// is best-effort: it reads the first and last 256 KB (titles are written near
// the start and re-written as the session goes) and never throws.
const TITLE_CHUNK = 256 * 1024;
function transcriptTitles(file, sessionId) {
  const out = { custom: '', ai: '' };
  if (!file) return out;
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const read = (pos, len) => {
      const buf = Buffer.alloc(len);
      const n = fs.readSync(fd, buf, 0, len, pos);
      return buf.toString('utf8', 0, n);
    };
    const parts = size <= 2 * TITLE_CHUNK ? [read(0, size)] : [read(0, TITLE_CHUNK), read(size - TITLE_CHUNK, TITLE_CHUNK)];
    for (const text of parts) {
      for (const line of text.split('\n')) {
        if (!line.includes('-title"')) continue;
        let rec;
        try { rec = JSON.parse(line); } catch (_) { continue; } // cut off at a chunk edge
        if (!rec || (rec.sessionId && sessionId && rec.sessionId !== sessionId)) continue;
        if (rec.type === 'custom-title' && typeof rec.customTitle === 'string' && rec.customTitle.trim()) out.custom = rec.customTitle;
        else if (rec.type === 'ai-title' && typeof rec.aiTitle === 'string' && rec.aiTitle.trim()) out.ai = rec.aiTitle;
      }
    }
  } catch (_) { /* no transcript yet, or unreadable */ }
  finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) { /* ignore */ } } }
  return out;
}

// AGY writes JSONL transcripts with {"type":"PLANNER_RESPONSE","content":...}.
// Read at most the tail 64 KB on Stop to grab the latest reply summary.
const AGY_TAIL = 64 * 1024;
function agyLastMessage(file) {
  if (!file) return '';
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (!size) return '';
    const start = Math.max(0, size - AGY_TAIL);
    const len = size - start;
    const buf = Buffer.alloc(len);
    const n = fs.readSync(fd, buf, 0, len, start);
    const lines = buf.toString('utf8', 0, n).split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line || !line.includes('PLANNER_RESPONSE')) continue;
      let rec;
      try { rec = JSON.parse(line); } catch (_) { continue; }
      if (rec && rec.type === 'PLANNER_RESPONSE' && typeof rec.content === 'string' && rec.content.trim()) {
        return rec.content;
      }
    }
  } catch (_) { /* no transcript yet, or unreadable */ }
  finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) { /* ignore */ } } }
  return '';
}

function stripMarkdown(s) {
  return String(s || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
}

function firstMeaningfulLine(s) {
  const lines = stripMarkdown(s).split('\n').map(l => l.trim()).filter(Boolean);
  return lines[0] || '';
}

function safeId(id) {
  return String(id || 'unknown').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
}

function hashInput(obj) {
  // Small, fast, non-crypto hash (FNV-1a) of the tool input.
  const s = JSON.stringify(obj == null ? null : obj);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

function sleepMs(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (_) { /* ignore */ }
}

// Codex passes shell commands as an argv array: ["bash", "-lc", "npm test"];
// AGY passes { CommandLine: "npm test" }.
function shellCommand(i) {
  let c = i.command != null ? i.command : (i.cmd != null ? i.cmd : i.CommandLine);
  if (Array.isArray(c)) {
    const shellWrapped = c.length >= 3 && /(^|\/)(ba|z|da|fi)?sh$/.test(String(c[0])) && /^-\w*c$/.test(String(c[1]));
    c = (shellWrapped ? c.slice(2) : c).join(' ');
  }
  return c == null ? '' : String(c);
}

// Files touched by a Codex apply_patch call ("*** Update File: src/a.ts").
function patchFiles(i) {
  const text = [i.input, i.patch, Array.isArray(i.command) ? i.command.join('\n') : i.command].filter(x => typeof x === 'string').join('\n');
  const files = [...text.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map(m => base(m[1].trim()));
  return files.length ? clip(files.slice(0, 3).join(', ') + (files.length > 3 ? ` +${files.length - 3}` : ''), 120) : 'files';
}

// Describe what a tool call is doing, in a few cute-but-useful words.
function describeTool(name, input) {
  const i = input || {};
  if (SHELL_TOOLS.has(name)) return `Running: ${clip(i.description || i.toolSummary || shellCommand(i), 160)}`;
  switch (name) {
    case 'apply_patch':
      return `Editing ${patchFiles(i)}`;
    case 'update_plan':
      return 'Updating the plan';
    case 'spawn_agent':
      return `Sent a helper: ${clip(i.description || i.message || i.agent_type || 'subtask', 80)}`;
    case 'invoke_subagent':
      return `Sent a helper: ${clip(i.Role || i.TypeName || i.description || 'subtask', 80)}`;
    case 'send_message':
      return 'Messaging a helper';
    case 'swarm':
      return `Swarm: ${clip(i.action ? (i.name ? `${i.action} ${i.name}` : i.action) : 'managing', 80)}`;
    case 'run_workflow':
      return `Running workflow: ${clip(i.Description || 'script', 80)}`;
    case 'schedule':
      return i.CronExpression ? 'Scheduling a recurring job' : 'Setting a timer';
    case 'command_status':
      return 'Checking a running command';
    case 'send_command_input':
      return 'Sending input to a command';
    case 'read_terminal':
      return 'Reading terminal output';
    case 'view_image':
      return 'Looking at an image';
    case 'Read':
    case 'read_file':
    case 'view_file':
      return `Reading ${base(i.file_path || i.Path || i.AbsolutePath)}`;
    case 'view_file_outline':
    case 'view_code_item':
      return `Inspecting ${base(i.AbsolutePath || i.File || i.Path)}`;
    case 'Edit':
    case 'MultiEdit':
    case 'edit_file':
    case 'replace_file_content':
    case 'multi_replace_file_content':
      return `Editing ${base(i.file_path || i.Path || i.TargetFile)}`;
    case 'Write':
    case 'write_file':
    case 'write_to_file':
      return `Writing ${base(i.file_path || i.Path || i.TargetFile)}`;
    case 'NotebookEdit':
      return `Editing notebook ${base(i.notebook_path)}`;
    case 'Grep':
    case 'grep_search':
      return `Searching for "${clip(i.pattern || i.Query, 60)}"`;
    case 'Glob':
    case 'find_by_name':
      return `Looking for ${clip(i.pattern || i.Pattern, 60)}`;
    case 'LS':
    case 'list_dir':
      return `Peeking into ${base(i.path || i.DirectoryPath)}`;
    case 'WebFetch':
    case 'read_url_content':
    case 'fetch_url':
      return `Reading ${clip(i.url || i.Url, 80)}`;
    case 'WebSearch':
    case 'search_web':
      return `Searching the web: ${clip(i.query, 80)}`;
    case 'Task':
    case 'Agent':
      return `Sent a helper: ${clip(i.description || i.subagent_type || 'subtask', 80)}`;
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
      return 'Updating the to-do list';
    case 'AskUserQuestion':
    case 'ask_question':
    case 'request_user_input':
    case 'request_user_input_async':
      return 'Asking you something';
    case 'ExitPlanMode':
      return 'Presenting a plan';
    case 'Skill':
      return `Using skill ${clip(i.skill || i.name, 60)}`;
    default:
      if (name && name.startsWith('mcp__')) {
        const parts = name.split('__');
        return `Using ${parts[1] || 'MCP'} › ${parts.slice(2).join('__') || 'tool'}`;
      }
      return `Using ${name || 'a tool'}`;
  }
}

function describePermission(name, input) {
  const i = input || {};
  if (SHELL_TOOLS.has(name)) return `${name === 'PowerShell' ? 'PowerShell' : 'Bash'}: ${clip(shellCommand(i) || i.description || i.toolSummary, 200)}`;
  if (name === 'apply_patch') return `Edit: ${patchFiles(i)}`;
  if (i.file_path || i.Path || i.TargetFile) return `${name}: ${base(i.file_path || i.Path || i.TargetFile)}`;
  if (i.url || i.Url) return `${name}: ${clip(i.url || i.Url, 120)}`;
  return describeTool(name, input);
}

function describeQuestion(input) {
  const qs = (input && Array.isArray(input.questions)) ? input.questions : [];
  if (!qs.length) return 'Has a question for you';
  const first = clip(qs[0].question || qs[0].title || qs[0].header || 'A question', 260);
  return qs.length > 1 ? `${first} (+${qs.length - 1} more)` : first;
}

function describePlan(input) {
  const plan = String((input && (input.plan || input.planContent)) || '');
  // Prefer a descriptive heading ("# Migrate auth to OAuth"), skip generic ones ("# Plan").
  const heading = (plan.match(/^#+\s*(.+)$/m) || [])[1] || '';
  const generic = /^(the\s+)?(implementation\s+|proposed\s+)?plan:?$/i.test(heading.trim());
  const body = plan.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');
  const pick = (heading && !generic && heading.length > 8) ? stripMarkdown(heading) : firstMeaningfulLine(body);
  return clip(pick || 'A plan is ready for review', 260);
}

// Current git branch for the session's folder (handles worktrees). Cheap:
// a few stats and one small read, no git process.
function gitBranch(cwd) {
  if (!cwd) return '';
  try {
    let dir = cwd;
    for (let i = 0; i < 40; i++) {
      const dotgit = path.join(dir, '.git');
      let st = null;
      try { st = fs.statSync(dotgit); } catch (_) { /* keep walking up */ }
      if (st) {
        let gitdir = dotgit;
        if (st.isFile()) {
          const m = fs.readFileSync(dotgit, 'utf8').match(/gitdir:\s*(.+)/);
          if (!m) return '';
          gitdir = path.resolve(dir, m[1].trim());
        }
        const head = fs.readFileSync(path.join(gitdir, 'HEAD'), 'utf8').trim();
        const ref = head.match(/^ref:\s*refs\/heads\/(.+)$/);
        return clip(ref ? ref[1] : head.slice(0, 7), 60);
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch (_) { /* not a repo, or unreadable */ }
  return '';
}

// Find the Claude Code / Codex process that spawned us (Linux only) so the
// widget can notice sessions that died without a SessionEnd (killed terminal,
// crash...). Also returns its arguments, to spot `codex exec` runs.
function findAgentProcess() {
  if (process.platform !== 'linux') return null;
  try {
    let pid = process.ppid;
    for (let hop = 0; hop < 6 && pid > 1; hop++) {
      const comm = fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim();
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      // Claude Code shows up as "claude" (native build) or "node"/"bun" (npm
      // build); Codex as "codex…"; AGY as "agy" or "antigravity". Shells in between are skipped.
      // fields[19] = starttime, which guards against the PID being reused later.
      if (/claude|codex|agy|antigravity|node|bun/i.test(comm)) {
        let args = [];
        try { args = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean); } catch (_) { /* ignore */ }
        return { pid, start: fields[19] || null, args };
      }
      pid = parseInt(fields[1], 10);
    }
  } catch (_) { /* not fatal */ }
  return null;
}

// ------------------------------------------------------------ state store --

function withLock(file, fn) {
  const lock = file + '.lock';
  let fd = null;
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      fd = fs.openSync(lock, 'wx');
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const age = Date.now() - fs.statSync(lock).mtimeMs;
        if (age > 2000) { fs.unlinkSync(lock); continue; } // stale lock
      } catch (_) { /* raced with the owner; retry */ }
      sleepMs(8);
    }
  }
  try {
    return fn();
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) { /* ignore */ }
      try { fs.unlinkSync(lock); } catch (_) { /* ignore */ }
    }
  }
}

function readState(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

function writeState(file, state) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
  fs.renameSync(tmp, file); // atomic on the same filesystem
}

// Old files pile up when no widget is running to tidy them (e.g. on a remote
// machine). Sweep them when a session starts.
function sweepOldFiles(now) {
  try {
    for (const f of fs.readdirSync(SESS_DIR)) {
      const file = path.join(SESS_DIR, f);
      const age = now - fs.statSync(file).mtimeMs;
      if (age > 3 * 24 * 3600 * 1000 || (/\.(lock|tmp)$/.test(f) && age > 60000)) fs.unlinkSync(file);
    }
  } catch (_) { /* best effort */ }
}

function freshState(ev, now, agent = 'claude') {
  return {
    v: 2,
    agent,
    session_id: ev.session_id,
    cwd: ev.cwd || '',
    project: base(ev.cwd) || agent,
    title: '',          // what the pet calls this session (see refreshTitle)
    title_source: '',   // custom | ai | prompt | '' (= just the folder)
    custom_title: '',
    ai_title: '',
    first_prompt: '',
    transcript: '',
    branch: '',
    host: os.hostname(),
    entrypoint: '',
    headless: false,
    phase: 'idle',
    pending: {},
    agents: {},
    subagents: 0,
    fail_streak: 0,
    step_since: null,
    activity: '',
    prompt: '',
    last_message: '',
    note: '',
    error: '',
    error_kind: '',
    permission_mode: ev.permission_mode || '',
    status: 'idle',
    status_since: now,
    detail: '',
    started: now,
    updated: now,
    seq: 0,
    ended: false,
    end_reason: '',
    claude_pid: null,
    claude_pid_start: null,
  };
}

// ------------------------------------------------------------ the reducer --

function clearPendingWhere(state, pred) {
  for (const k of Object.keys(state.pending)) {
    if (pred(state.pending[k], k)) delete state.pending[k];
  }
}

// Clear everything that is waiting on you except Codex async questions, which
// only your reply (UserPromptSubmit) or Esc (Interrupt) answers.
function keepAsyncQuestions(state) {
  state.pending = Object.fromEntries(Object.entries(state.pending || {}).filter(([, p]) => p && p.async));
}

// request_user_input_async answers {"accepted":true} (as text or an object);
// only an explicit "accepted": false means no question was shown.
function asyncAccepted(r) {
  let v = r;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (_) { return true; } }
  return !(v && typeof v === 'object' && v.accepted === false);
}

function resolveTool(state, ev) {
  const name = ev.tool_name || '';
  const exactKey = `perm:${name}:${hashInput(ev.tool_input)}`;
  if (QUESTION_TOOLS.has(name)) clearPendingWhere(state, p => p.kind === 'question' && p.tool === name);
  else if (name === 'ExitPlanMode') clearPendingWhere(state, p => p.kind === 'plan');
  else if (state.pending[exactKey]) delete state.pending[exactKey];
  else {
    // Input may have been rewritten between the prompt and the run: drop the
    // oldest pending permission for the same tool instead.
    const same = Object.entries(state.pending)
      .filter(([, p]) => p.kind === 'permission' && p.tool === name)
      .sort((a, b) => a[1].since - b[1].since);
    if (same.length) delete state.pending[same[0][0]];
  }
  clearPendingWhere(state, (_p, k) => k.startsWith('notif:'));
}

const TITLE_EVENTS = new Set(['SessionStart', 'UserPromptSubmit', 'PreInvocation', 'Stop', 'StopFailure', 'PostCompact', 'Notification']);
function refreshTitle(state, eventName, now) {
  // The transcript is written asynchronously, so look again on the events where
  // a new title is likely, and at most every 5 s otherwise.
  // (Codex and AGY transcripts don't carry Claude titles, so their sessions go by first message)
  if (state.transcript && state.agent === 'claude' && (TITLE_EVENTS.has(eventName) || now - (state.title_checked || 0) > 5000)) {
    const t = transcriptTitles(state.transcript, state.session_id);
    if (t.custom) state.custom_title = clip(t.custom, 80);
    if (t.ai) state.ai_title = clip(t.ai, 80);
    state.title_checked = now;
  }
  state.title_source = state.custom_title ? 'custom' : state.ai_title ? 'ai' : state.first_prompt ? 'prompt' : '';
  state.title = state.custom_title || state.ai_title || state.first_prompt || '';
}

function apply(state, ev, now, env = process.env) {
  const name = ev.hook_event_name;
  const tool = ev.tool_name || '';
  const fromHelper = !!ev.agent_id && name !== 'SubagentStart' && name !== 'SubagentStop';

  if (ev.cwd) { state.cwd = ev.cwd; state.project = base(ev.cwd) || state.project; }
  if (ev.permission_mode) state.permission_mode = ev.permission_mode;
  if (ev.session_title) state.custom_title = clip(ev.session_title, 80);
  if (ev.transcript_path) state.transcript = ev.transcript_path;
  // (a Codex or AGY started from inside a Claude Code shell inherits this variable, so
  // only trust it for Claude Code sessions)
  if (env.CLAUDE_CODE_ENTRYPOINT && state.agent === 'claude') {
    state.entrypoint = env.CLAUDE_CODE_ENTRYPOINT;
    // Undocumented but observed: "cli" = terminal, "claude-desktop" = app,
    // "sdk-*" = `claude -p`, "agent-sdk" = Agent SDK. Treat SDK, MCP and CI runs as headless.
    state.headless = /^(sdk|agent-sdk|mcp|claude-code-github-action)/i.test(state.entrypoint);
  }
  state.agents = state.agents || {};

  switch (name) {
    case 'SessionStart':
      if (ev.source !== 'compact') {
        state.phase = 'idle';
        state.pending = {};
        state.activity = '';
        state.agents = {};
        state.fail_streak = 0;
        state.step_since = null;
        state.note = ev.source === 'resume' ? 'Welcome back!' : '';
      }
      state.ended = false;
      state.branch = gitBranch(state.cwd);
      break;

    case 'UserPromptSubmit':
      state.phase = 'working';
      state.pending = {};
      state.activity = 'Thinking…';
      state.error = '';
      state.error_kind = '';
      state.note = '';
      state.fail_streak = 0;
      state.step_since = null;
      state.branch = gitBranch(state.cwd);
      if (ev.prompt) {
        const said = cleanPrompt(ev.prompt);
        if (said) state.prompt = clip(said, 240);
        // until Claude Code names the session, call it by its first real message
        if (said && !state.first_prompt && !said.startsWith('/')) state.first_prompt = clip(said, 80);
      }
      break;

    case 'PreInvocation': {
      // AGY fires PreInvocation before each model call (both at the start of a
      // user turn and again after tool calls within the same turn).
      const said = ev.prompt ? cleanPrompt(ev.prompt) : '';
      const nextPrompt = said ? clip(said, 240) : '';
      const newTurn = state.phase !== 'working' || (nextPrompt && nextPrompt !== state.prompt);
      if (state.phase !== 'compacting') state.phase = 'working';
      state.pending = {};
      state.activity = 'Thinking…';
      state.error = '';
      state.error_kind = '';
      state.note = '';
      state.step_since = null;
      if (newTurn) {
        state.fail_streak = 0;
        state.branch = gitBranch(state.cwd);
      }
      if (nextPrompt) {
        state.prompt = nextPrompt;
        if (!state.first_prompt && !said.startsWith('/')) state.first_prompt = clip(said, 80);
      }
      break;
    }

    case 'PostInvocation':
      state.pending = {};
      if (state.phase === 'working') {
        state.activity = 'Thinking…';
        state.step_since = null;
      }
      break;

    case 'PreToolUse':
      if (QUESTION_TOOLS.has(tool)) {
        state.pending[`q:${tool}`] = { kind: 'question', tool, detail: describeQuestion(ev.tool_input), since: now };
      } else if (ASYNC_QUESTION_TOOLS.has(tool)) {
        state.pending[`q:${tool}`] = { kind: 'question', tool, detail: describeQuestion(ev.tool_input), since: now, async: true };
      } else if (tool === 'ExitPlanMode') {
        state.pending[`plan:${tool}`] = { kind: 'plan', tool, detail: describePlan(ev.tool_input), since: now };
      }
      if (state.phase !== 'compacting') state.phase = 'working';
      state.activity = (fromHelper ? 'Helper › ' : '') + describeTool(tool, ev.tool_input);
      if (!fromHelper) state.step_since = now;
      break;

    case 'PermissionRequest':
      if (QUESTION_TOOLS.has(tool)) {
        state.pending[`q:${tool}`] = state.pending[`q:${tool}`] ||
          { kind: 'question', tool, detail: describeQuestion(ev.tool_input), since: now };
      } else if (tool === 'ExitPlanMode') {
        state.pending[`plan:${tool}`] = state.pending[`plan:${tool}`] ||
          { kind: 'plan', tool, detail: describePlan(ev.tool_input), since: now };
      } else {
        state.pending[`perm:${tool}:${hashInput(ev.tool_input)}`] =
          { kind: 'permission', tool, detail: (fromHelper ? 'Helper › ' : '') + describePermission(tool, ev.tool_input), since: now };
      }
      break;

    case 'PostToolUse':
    case 'PostToolUseFailure':
    case 'PermissionDenied':
      resolveTool(state, ev);
      if (ev.tool_use_id) state.done_tools = remember(state.done_tools, ev.tool_use_id, 16);
      // A Codex async question returns at once but is still unanswered. Its
      // PreToolUse may land after this (background hooks race) and be dropped,
      // so record the question here too.
      if (name === 'PostToolUse' && ASYNC_QUESTION_TOOLS.has(tool) && asyncAccepted(ev.tool_response)) {
        state.pending[`q:${tool}`] = state.pending[`q:${tool}`] ||
          { kind: 'question', tool, detail: describeQuestion(ev.tool_input), since: now, async: true };
      }
      if (state.phase !== 'compacting') state.phase = 'working';
      state.activity = 'Thinking…';
      if (!fromHelper) state.step_since = null;
      {
        // Claude Code reports failures as PostToolUseFailure. Codex uses
        // PostToolUse; AGY sets ev.error on PostToolUse when a tool fails.
        const r = ev.tool_response;
        const code = r && typeof r === 'object' ? (r.exit_code != null ? r.exit_code : r.exitCode) : undefined;
        const failed = name === 'PostToolUseFailure' ? !ev.is_interrupt
          : (name === 'PostToolUse' && (!!ev.error || (typeof code === 'number' && code !== 0)));
        if (failed) state.fail_streak = (state.fail_streak || 0) + 1;
        else if (name === 'PostToolUse' && !fromHelper) state.fail_streak = 0;
      }
      if (SHELL_TOOLS.has(tool) && name === 'PostToolUse') state.branch = gitBranch(state.cwd);
      break;

    case 'PostToolBatch':
      // Every call in the batch has resolved (approved, denied or answered),
      // so nothing from it can still be waiting on you.
      keepAsyncQuestions(state);
      if (state.phase !== 'compacting') state.phase = 'working';
      break;

    case 'SubagentStart':
      state.agents[ev.agent_id || `anon-${now}`] = { type: clip(ev.agent_type || 'helper', 40), since: now };
      break;

    case 'SubagentStop': {
      if (ev.agent_id && state.agents[ev.agent_id]) delete state.agents[ev.agent_id];
      else {
        const oldest = Object.entries(state.agents).sort((a, b) => a[1].since - b[1].since)[0];
        if (oldest) delete state.agents[oldest[0]];
      }
      break;
    }

    case 'Notification': {
      const type = ev.notification_type || '';
      const msg = clip(ev.message || ev.title || '', 260);
      if (type === 'permission_prompt') {
        if (!Object.keys(state.pending).length) {
          state.pending['notif:permission'] = { kind: 'permission', tool: '', detail: msg || 'Claude needs your permission', since: now };
        }
      } else if (type === 'idle_prompt') {
        // Claude has been waiting on you for ~60s. Also our safety net for
        // Esc-interrupts, which don't fire Stop.
        state.pending = {};
        state.step_since = null;
        if (state.phase === 'working' || state.phase === 'compacting') state.phase = 'idle';
      } else if (type === 'elicitation_dialog' || type === 'elicitation_url_dialog' || type === 'agent_needs_input') {
        state.pending[`notif:${type}`] = { kind: 'question', tool: '', detail: msg || 'Waiting for your input', since: now };
      } else if (type === 'elicitation_complete' || type === 'elicitation_response') {
        clearPendingWhere(state, (_p, k) => k.startsWith('notif:elicitation'));
      } else if (type === 'quota_auto_resume_fired') {
        state.phase = 'working';
        state.activity = 'Back from the usage limit — resuming';
        state.error = '';
      } else if (type === 'quota_auto_resume_stale' || type === 'quota_auto_resume_disabled') {
        state.phase = 'idle';
        state.note = 'Did not auto-resume after the usage limit. Nudge it when you are back.';
      } else if (type === 'auth_success' && state.phase === 'error' && state.error_kind === 'auth') {
        state.phase = 'idle';
        state.note = 'Logged in again';
      }
      break;
    }

    case 'Stop': {
      if (ev.turn_id) state.closed_turns = remember(state.closed_turns, ev.turn_id, 8);
      const tr = ev.terminationReason || '';
      // (a Codex async question is still waiting for your reply after the turn ends)
      keepAsyncQuestions(state);
      state.activity = '';
      state.step_since = null;
      if (tr === 'USER_CANCELED') {
        state.phase = 'idle';
        state.note = 'Interrupted — over to you';
      } else if (tr === 'MAX_TOKEN_BUDGET_EXCEEDED') {
        state.phase = 'error';
        state.error_kind = 'output';
        state.error = 'Token budget exceeded';
      } else if (tr === 'MAX_INVOCATIONS' || tr === 'MAX_FORCED_INVOCATIONS') {
        state.phase = 'error';
        state.error_kind = 'other';
        state.error = 'Max invocations reached';
      } else if (tr === 'ERROR' || (state.agent === 'agy' && ev.error)) {
        const rawErr = ev.error && typeof ev.error === 'object'
          ? (ev.error.message || ev.error.error || JSON.stringify(ev.error))
          : ev.error;
        const msg = String(rawErr || 'Stopped due to an error');
        state.error = clip(msg, 200);
        if (/rate.?limit|quota|429|resource.?exhausted/i.test(msg)) {
          state.phase = 'limit';
          state.error_kind = 'limit';
        } else {
          state.phase = 'error';
          state.error_kind = /auth|login|credential|unauthorized|401|403/i.test(msg) ? 'auth'
            : /billing|payment/i.test(msg) ? 'billing'
              : /overload|capacity|503|unavailable|server.?error/i.test(msg) ? 'busy' : 'other';
        }
      } else {
        state.phase = 'done';
        const reply = ev.last_assistant_message || (state.agent === 'agy' ? agyLastMessage(state.transcript) : '');
        if (reply) state.last_message = clip(stripMarkdown(reply), 300);
      }
      break;
    }

    case 'StopFailure': {
      const kind = ev.error || 'unknown';
      state.pending = {};
      state.step_since = null;
      state.error = clip(ev.last_assistant_message || ev.error_details || kind, 200);
      if (kind === 'rate_limit') {
        state.phase = 'limit';
        state.error_kind = 'limit';
      } else {
        state.phase = 'error';
        state.error_kind = AUTH_ERRORS.has(kind) ? 'auth' : BILLING_ERRORS.has(kind) ? 'billing'
          : BUSY_ERRORS.has(kind) ? 'busy' : kind === 'max_output_tokens' ? 'output' : 'other';
      }
      break;
    }

    case 'PreCompact':
      state.phase_before_compact = state.phase;
      state.phase = 'compacting';
      break;

    case 'PostCompact': {
      const prev = state.phase_before_compact;
      state.phase = (prev === 'idle' || prev === 'done') ? prev : 'working';
      delete state.phase_before_compact;
      break;
    }

    case 'Interrupt':
      // Codex tells us when you press Esc (Claude Code doesn't; see idle_prompt)
      if (ev.turn_id) state.closed_turns = remember(state.closed_turns, ev.turn_id, 8);
      state.phase = 'idle';
      state.pending = {};
      state.activity = '';
      state.step_since = null;
      state.note = 'Interrupted — over to you';
      break;

    case 'SessionEnd':
      state.ended = true;
      state.end_reason = ev.reason || 'other';
      state.pending = {};
      break;

    default:
      break;
  }

  // helpers that never reported back (crash, interrupt) expire after 3 hours
  for (const [id, a] of Object.entries(state.agents)) if (now - a.since > 3 * 3600 * 1000) delete state.agents[id];
  state.subagents = Object.keys(state.agents).length;

  refreshTitle(state, name, now);

  // ---- derive what the pet should show
  const pend = Object.values(state.pending)
    .sort((a, b) => (ATTENTION_PRIORITY[b.kind] - ATTENTION_PRIORITY[a.kind]) || (a.since - b.since));
  let status;
  let detail;
  if (state.ended) {
    status = 'ended';
    detail = 'Session closed — flying home';
  } else if (pend.length) {
    status = pend[0].kind;
    detail = pend[0].detail;
    if (pend.length > 1) detail += `  (+${pend.length - 1} more waiting)`;
  } else {
    status = state.phase;
    detail = status === 'working' ? (state.activity || 'Thinking…')
      : status === 'done' ? (state.last_message || 'Finished!')
      : status === 'error' || status === 'limit' ? state.error
      : status === 'compacting' ? 'Squishing old memories to make room'
      : status === 'idle' ? (state.note || '')
      : '';
  }
  if (status !== state.status) {
    state.status = status;
    state.status_since = now;
  }
  state.detail = detail;
  state.last_event = name;
  state.updated = now;
  state.seq = (state.seq || 0) + 1;
  return state;
}

// ----------------------------------------------------------------- remote --

function remoteConfig() {
  const url = envAny('URL');
  if (url) return { url, token: envAny('TOKEN') };
  try {
    const cfg = JSON.parse(fs.readFileSync(REMOTE_FILE, 'utf8'));
    return cfg && cfg.url ? cfg : null;
  } catch (_) {
    return null;
  }
}

// Forward the state to a widget on another machine (through `ssh -R`).
function relay(state) {
  const cfg = remoteConfig();
  if (!cfg) return Promise.resolve();
  return new Promise((resolve) => {
    let url;
    try { url = new URL('/v1/state', cfg.url); } catch (_) { resolve(); return; }
    const mod = url.protocol === 'https:' ? require('https') : require('http');
    const body = JSON.stringify({ state });
    const req = mod.request(url, {
      method: 'POST',
      timeout: 1500,
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        'x-nuzzles-token': cfg.token || '',
        // a desktop still on the previous version (Nudgelings) reads this one
        'x-nudgelings-token': cfg.token || '',
      },
    }, (res) => { res.resume(); res.on('end', resolve); res.on('error', resolve); });
    req.on('error', () => resolve());     // tunnel down: the pet just won't update
    req.on('timeout', () => { req.destroy(); resolve(); });
    req.end(body);
  });
}

function normalizeAgyEvent(ev) {
  if (!ev || typeof ev !== 'object') return ev;
  const tc = ev.toolCall && typeof ev.toolCall === 'object' ? ev.toolCall : null;
  const cwd = ev.cwd || (Array.isArray(ev.workspacePaths) && ev.workspacePaths[0]) || '';
  return {
    ...ev,
    session_id: ev.session_id || ev.conversationId || '',
    hook_event_name: ev.hook_event_name || ev.hookEventName || '',
    cwd,
    transcript_path: ev.transcript_path != null ? ev.transcript_path : (ev.transcriptPath || ''),
    model: ev.model || ev.modelName || '',
    prompt: ev.prompt != null ? ev.prompt : (ev.lastUserInput || ''),
    tool_name: ev.tool_name || (tc && tc.name) || '',
    tool_input: ev.tool_input != null ? ev.tool_input : (tc && tc.args),
    tool_use_id: ev.tool_use_id || (tc && tc.id) || '',
  };
}

// ------------------------------------------------------------------- main --

async function handle(rawEv, env = process.env, agent = 'claude') {
  const isAgy = agent === 'agy' || looksLikeAgy(rawEv);
  const resolvedAgent = isAgy && agent === 'claude' ? 'agy' : agent;
  const ev = isAgy ? normalizeAgyEvent(rawEv) : rawEv;
  if (!ev || !ev.session_id || !ev.hook_event_name) return;
  if (/^(off|0|false|no)$/i.test(envAny('', env))) return;
  fs.mkdirSync(SESS_DIR, { recursive: true });
  const file = path.join(SESS_DIR, `${safeId(ev.session_id)}.json`);
  const now = Date.now();
  if (ev.hook_event_name === 'SessionStart') sweepOldFiles(now);

  let late = false;
  const state = withLock(file, () => {
    let s = readState(file);
    if (s && !s.ended && isLate(s, ev)) { late = true; return null; }
    if (!s || (s.ended && ev.hook_event_name !== 'SessionEnd')) s = freshState(ev, now, resolvedAgent);
    if (!s.agent) s.agent = resolvedAgent;
    if (!s.claude_pid) {
      const proc = findAgentProcess();
      if (proc) {
        s.claude_pid = proc.pid;
        s.claude_pid_start = proc.start;
        // `codex exec "…"` and `agy -p` / `--print` / `--prompt` are scripted runs, like `claude -p`
        if (s.agent === 'codex' && proc.args.slice(1).includes('exec')) s.headless = true;
        if (s.agent === 'agy' && proc.args.slice(1).some(a => a === '-p' || a === '--print' || a === '--prompt')) s.headless = true;
        // Codex in VS Code (and other editors) runs every chat in one long-lived
        // `codex app-server` that outlives the chat and never sends SessionEnd,
        // so the app can't use this process to tell when the chat was closed.
        if (s.agent === 'codex' && proc.args.slice(1).includes('app-server')) s.shared_host = true;
      }
    }
    const next = apply(s, ev, now, env);
    writeState(file, next);
    return next;
  });
  logActivity(resolvedAgent, ev, late ? 'late-skipped' : '');
  if (state) await relay(state);
}

// AGY's PreToolUse requires a "decision", and "allow" only defers to the next
// hook / AGY's own permission rules (it never auto-approves). For Stop, any
// value but "continue" lets the agent stop. So when we couldn't read the event
// (bad JSON, or the safety timer fired first), "allow" is the safe answer.
function agyReply(ev) {
  const name = ev && (ev.hookEventName || ev.hook_event_name);
  return !name || AGY_DECISION_EVENTS.has(name) ? '{"decision":"allow"}' : '{}';
}

// AGY payloads carry conversationId / hookEventName (Claude Code and Codex use snake_case).
const looksLikeAgy = (ev) => !!(ev && typeof ev === 'object' && (ev.conversationId || ev.hookEventName));

if (require.main === module) {
  let raw = '';
  let ev = null;
  let replied = false;
  const ai = process.argv.indexOf('--agent');
  const agent = ai > 0 && AGENTS.has(process.argv[ai + 1]) ? process.argv[ai + 1] : 'claude';
  const sendReply = () => {
    if (replied) return;
    replied = true;
    if (agent === 'codex' && ev && JSON_REPLY_EVENTS.has(ev.hook_event_name)) process.stdout.write('{}');
    else if (agent === 'agy' || (agent === 'claude' && looksLikeAgy(ev))) process.stdout.write(agyReply(ev));
  };

  // Hard safety net: whatever happens, get out of the agent's way.
  setTimeout(() => { sendReply(); process.exit(0); }, 4000).unref();

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { raw += chunk; });
  process.stdin.on('end', async () => {
    try {
      if (raw.trim()) { ev = JSON.parse(raw); await handle(ev, process.env, agent); }
    } catch (err) {
      logError(err);
    }
    sendReply();
    process.exit(0);
  });
  process.stdin.on('error', err => {
    logError(err);
    sendReply();
    process.exit(0);
  });
}

module.exports = { isLate, ACTIVITY_FILE, apply, freshState, describeTool, describePermission, shellCommand, gitBranch, cleanPrompt, transcriptTitles, agyLastMessage, normalizeAgyEvent, handle, SESS_DIR };
