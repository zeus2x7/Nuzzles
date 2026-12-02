#!/usr/bin/env node
// Nuzzles doctor: checks each link between Claude Code / Codex / AGY and the
// pets, and says what to fix.
//
//   npm run doctor            read-only checks
//   npm run doctor -- --pet   also shows a test Codex pet for ~15 s, sent
//                             through the exact command Codex would run
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const names = require('./lib/names');

const HOME = os.homedir();
const CLAUDE_DIR = names.claudeDir();
const BASE = names.dataDir();
const SETTINGS = path.join(CLAUDE_DIR, 'settings.json');
const HOOK_SRC = path.join(__dirname, 'hook', names.HOOK_FILE);
const HOOK_DEST = path.join(BASE, names.HOOK_FILE);
const SESS_DIR = path.join(BASE, 'sessions');
const ACTIVITY = path.join(BASE, 'activity.log');
const ERRORS = path.join(BASE, 'hook-errors.log');
const APP_CONFIG = path.join(BASE, 'config.json');
const CODEX_DIR = process.env.CODEX_HOME || path.join(HOME, '.codex');
const CODEX_HOOKS = path.join(CODEX_DIR, 'hooks.json');
const CODEX_CONFIG = path.join(CODEX_DIR, 'config.toml');
const GEMINI_DIR = process.env.GEMINI_CONFIG_DIR || path.join(HOME, '.gemini');
const AGY_DIR = process.env.AGY_HOME || path.join(GEMINI_DIR, 'config');
const AGY_HOOKS = path.join(AGY_DIR, 'hooks.json');
// ~/.gemini is shared with Gemini CLI, so only AGY's own folders in it count.
const agyFound = () => [AGY_DIR, path.join(GEMINI_DIR, 'antigravity'), path.join(GEMINI_DIR, 'antigravity-cli')].some(p => fs.existsSync(p));
const MARKER = names.HOOK_FILE;
const UPGRADE = 'Finish the upgrade to the new name: npm run install-hooks';
const CLAUDE_EVENTS = 16;
const CODEX_EVENTS = 12;
const AGY_EVENTS = 6;

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const OK = paint(32, '✓');
const BAD = paint(31, '✗');
const WARN = paint(33, '!');
const fixes = [];
const say = (mark, text) => console.log(`  ${mark} ${text}`);
const head = (text) => console.log(`\n${paint(1, text)}`);
const fix = (text) => { if (!fixes.includes(text)) fixes.push(text); };

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}
function sha(file) {
  try { return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex'); } catch (_) { return null; }
}
function ago(ms) {
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}
// the node binary a hook command starts with ("…/node" "…/nuzzles-hook.js" …)
function commandNode(cmd) {
  const m = /^"((?:[^"\\]|\\.)*)"/.exec(String(cmd || '')) || /^(\S+)/.exec(String(cmd || ''));
  return m ? m[1].replace(/\\(.)/g, '$1') : '';
}
const isOurs = (h) => h && typeof h === 'object' && String(h.command || '').replace(/\\/g, '/').includes(MARKER);
// which old version (Nudgelings, Claude Bats) a handler belongs to, if any
const legacyOf = (h) => (h && typeof h === 'object' && names.LEGACY.find(l => String(h.command || '').replace(/\\/g, '/').includes(l.marker))) || null;

// Every handler of ours in a hooks file, with its position (Codex keys trust on it).
function ourHandlers(file) {
  const data = readJson(file);
  const out = [];
  const legacy = new Map(); // old name -> handler count
  const events = data && data.hooks && typeof data.hooks === 'object' ? data.hooks : {};
  for (const [event, groups] of Object.entries(events)) {
    (Array.isArray(groups) ? groups : []).forEach((group, g) => {
      ((group && group.hooks) || []).forEach((h, i) => {
        if (isOurs(h)) out.push({ event, g, i, group, handler: h });
        else { const old = legacyOf(h); if (old) legacy.set(old.name, (legacy.get(old.name) || 0) + 1); }
      });
    });
  }
  return { data, handlers: out, legacy };
}

// AGY hooks live in ~/.gemini/config/hooks.json under { <name>: { <Event>: [...] } }.
function ourAgyHandlers(file) {
  const data = readJson(file);
  const out = [];
  const legacy = new Map();
  const disabled = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { data, handlers: out, legacy, disabled };
  for (const [hookName, spec] of Object.entries(data)) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) continue;
    let hasOurs = false;
    for (const [event, items] of Object.entries(spec)) {
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        const list = item && Array.isArray(item.hooks) ? item.hooks : [item];
        for (const h of list) {
          if (isOurs(h)) { out.push({ hookName, event, handler: h }); hasOurs = true; }
          else { const old = legacyOf(h); if (old) legacy.set(old.name, (legacy.get(old.name) || 0) + 1); }
        }
      }
    }
    if (hasOurs && spec.enabled === false) disabled.push(hookName);
  }
  return { data, handlers: out, legacy, disabled };
}

function agyBinaries() {
  const found = [];
  const win = process.platform === 'win32';
  for (const cmd of ['agy', 'antigravity']) {
    const which = win
      ? spawnSync('where.exe', [cmd], { encoding: 'utf8' })
      : spawnSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' });
    if (which.status === 0 && which.stdout.trim()) {
      const bin = which.stdout.trim().split(/\r?\n/)[0].trim();
      const v = spawnSync(bin, ['--version'], {
        encoding: 'utf8',
        timeout: 5000,
        shell: win && /\.(cmd|bat)$/i.test(bin),
      });
      found.push({ cmd, bin, version: v.status === 0 ? (v.stdout || '').trim().split(/\r?\n/)[0] : '' });
    }
  }
  return found;
}

// --------------------------------------------------- Codex trust (config.toml)
// Codex stores trust as [hooks.state."<hooks.json path>:<event>:<group>:<handler>"]
// trusted_hash = "sha256:…", where the hash covers the normalized hook (see
// hook_hash() in codex-rs/hooks/src/engine/discovery.rs). We recompute it to
// tell "trusted" from "changed since you trusted it".

function splitKey(s) {
  const parts = [];
  let i = 0;
  while (i < s.length) {
    while (s[i] === ' ' || s[i] === '\t') i++;
    if (s[i] === '"') {
      let j = i + 1;
      let v = '';
      while (j < s.length && s[j] !== '"') { if (s[j] === '\\') { v += s[j + 1] === 'n' ? '\n' : s[j + 1]; j += 2; } else v += s[j++]; }
      parts.push(v); i = j + 1;
    } else if (s[i] === "'") {
      const j = s.indexOf("'", i + 1);
      parts.push(s.slice(i + 1, j)); i = j + 1;
    } else {
      let j = i;
      while (j < s.length && s[j] !== '.') j++;
      parts.push(s.slice(i, j).trim()); i = j;
    }
    while (s[i] === ' ' || s[i] === '\t') i++;
    if (s[i] === '.') i++;
  }
  return parts;
}
// split "a = 1, b = 'x'" on commas outside quotes / braces
function splitTop(s, sep) {
  const out = [];
  let depth = 0; let q = null; let cur = '';
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if (q) { cur += c; if (c === '\\' && q === '"') { cur += s[++k]; } else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '{' || c === '[') depth++;
    if (c === '}' || c === ']') depth--;
    if (c === sep && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out;
}
function tomlValue(v) {
  v = v.trim();
  if (v.startsWith('"')) { try { return JSON.parse(v.replace(/\s+#.*$/, '')); } catch (_) { return v.slice(1, v.lastIndexOf('"')); } }
  if (v.startsWith("'")) return v.slice(1, v.indexOf("'", 1));
  if (/^true\b/.test(v)) return true;
  if (/^false\b/.test(v)) return false;
  if (v.startsWith('{')) {
    const obj = {};
    for (const pair of splitTop(v.slice(1, v.lastIndexOf('}')), ',')) {
      const eq = splitTop(pair, '=');
      if (eq.length >= 2) obj[splitKey(eq[0]).join('.')] = tomlValue(eq.slice(1).join('='));
    }
    return obj;
  }
  return v;
}
function readCodexConfig(file) {
  const out = { states: new Map(), features: {} };
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return out; }
  let table = [];
  const put = (keyPath, value) => {
    if (keyPath[0] === 'features' && keyPath.length === 2) out.features[keyPath[1]] = value;
    if (keyPath[0] === 'hooks' && keyPath[1] === 'state' && keyPath.length >= 3) {
      const id = keyPath[2];
      const st = out.states.get(id) || {};
      if (keyPath.length === 3 && value && typeof value === 'object') Object.assign(st, value);
      if (keyPath.length === 4) st[keyPath[3]] = value;
      out.states.set(id, st);
    }
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const header = /^\[\s*([^[\]]+?)\s*\]\s*(#.*)?$/.exec(line);
    if (header) { table = splitKey(header[1]); if (table[0] === 'hooks' && table[1] === 'state' && table.length === 3) put(table, {}); continue; }
    if (line.startsWith('[[')) { table = ['__array__']; continue; }
    const eq = splitTop(line, '=');
    if (eq.length < 2) continue;
    put([...table, ...splitKey(eq[0])], tomlValue(eq.slice(1).join('=')));
  }
  return out;
}

function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
const snake = (e) => e.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
function codexHookHash(event, handler) {
  const short = event === 'SessionEnd' || event === 'Interrupt';
  const t = Number.isInteger(handler.timeout) ? handler.timeout : null;
  const timeout = short ? Math.min(3, Math.max(1, t == null ? 1 : t)) : Math.max(1, t == null ? 600 : t);
  const command = process.platform === 'win32' ? (handler.commandWindows || handler.command_windows || handler.command) : handler.command;
  const h = { type: 'command', command, timeout, async: !!handler.async };
  if (typeof handler.statusMessage === 'string') h.statusMessage = handler.statusMessage;
  if (handler.onFailure != null) h.onFailure = handler.onFailure;
  if (handler.additionalContextLimit != null && handler.additionalContextLimit !== 2500) h.additionalContextLimit = handler.additionalContextLimit;
  // our groups never set a matcher, so the identity is just event + handler
  return 'sha256:' + crypto.createHash('sha256').update(canonical({ event_name: snake(event), hooks: [h] })).digest('hex');
}

// ----------------------------------------------------------- Codex binaries
function codexBinaries() {
  const found = [];
  const which = spawnSync('sh', ['-c', 'command -v codex'], { encoding: 'utf8' });
  if (which.status === 0 && which.stdout.trim()) found.push({ where: 'terminal (PATH)', bin: which.stdout.trim() });
  // the VS Code / Cursor extension ships its own Codex binary
  for (const root of ['.vscode/extensions', '.vscode-server/extensions', '.cursor/extensions', '.windsurf/extensions']) {
    const dir = path.join(HOME, root);
    let exts = [];
    try { exts = fs.readdirSync(dir).filter(n => /^openai\.chatgpt-/.test(n)).sort().reverse(); } catch (_) { continue; }
    for (const ext of exts.slice(0, 1)) {
      const stack = [[path.join(dir, ext), 0]];
      while (stack.length) {
        const [d, depth] = stack.pop();
        let entries = [];
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { continue; }
        for (const e of entries) {
          const p = path.join(d, e.name);
          if (e.isDirectory() && depth < 4 && e.name !== 'node_modules') stack.push([p, depth + 1]);
          else if (e.isFile() && /^codex(\.exe)?$/.test(e.name)) found.push({ where: `${root.split('/')[0].slice(1)} extension (${ext})`, bin: p });
        }
      }
    }
  }
  for (const f of found) {
    const v = spawnSync(f.bin, ['--version'], { encoding: 'utf8', timeout: 8000 });
    f.version = v.status === 0 ? (v.stdout || '').trim().split('\n')[0] : '';
  }
  return found;
}
function hooksFeature(bin) {
  const r = spawnSync(bin, ['features', 'list'], { encoding: 'utf8', timeout: 15000 });
  if (r.status !== 0) return null;
  const row = r.stdout.split('\n').map(l => l.trim().split(/\s+/)).find(c => c[0] === 'hooks' || c[0] === 'codex_hooks');
  return row ? { key: row[0], stage: row[1], on: row[row.length - 1] === 'true' } : { missing: true };
}

function ping(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/v1/ping', timeout: 1500 }, (res) => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => resolve(body.trim() || false));
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function activity() {
  const last = {};
  const count = {};
  const late = {};
  let lines = [];
  try { lines = fs.readFileSync(ACTIVITY, 'utf8').trim().split('\n'); } catch (_) { return { last, count, late, exists: false }; }
  const dayAgo = Date.now() - 24 * 3600 * 1000;
  for (const l of lines) {
    const [ts, agent, event, , note] = l.split(' ');
    const t = Date.parse(ts);
    if (!agent || Number.isNaN(t)) continue;
    last[agent] = { t, event };
    if (t > dayAgo) count[agent] = (count[agent] || 0) + 1;
    if (note === 'late-skipped') late[agent] = (late[agent] || 0) + 1;
  }
  return { last, count, late, exists: true };
}

async function main() {
  const wantPet = process.argv.includes('--pet');
  console.log(paint(1, `${names.APP} doctor`));
  const act = activity();
  const now = Date.now();

  // ------------------------------------------------------------ hook script
  head('Hook script');
  say(OK, `Node ${process.version} (${process.execPath})`);
  if (!fs.existsSync(HOOK_DEST)) {
    say(BAD, `not installed at ${HOOK_DEST}`);
    fix('Install the hooks: npm run install-hooks');
  } else if (fs.existsSync(HOOK_SRC) && sha(HOOK_SRC) !== sha(HOOK_DEST)) {
    say(WARN, 'the installed hook is a different version from this folder');
    fix('Reinstall so the hook matches this folder: npm run install-hooks');
  } else {
    say(OK, `installed (${HOOK_DEST})`);
  }
  try {
    const errs = fs.readFileSync(ERRORS, 'utf8').trim().split('\n').filter(l => /^\[/.test(l));
    const recent = errs.filter(l => now - Date.parse(l.slice(1, 25)) < 24 * 3600 * 1000);
    if (recent.length) { say(WARN, `${recent.length} hook error(s) in the last day, latest:`); console.log(`      ${recent[recent.length - 1].slice(0, 300)}`); }
  } catch (_) { /* no error log is good news */ }

  // ---------------------------------------------------------------- the app
  head('Pets app');
  const appCfg = readJson(APP_CONFIG) || {};
  const port = appCfg.remotePort === 0 ? 0 : Number(appCfg.remotePort) || 47474;
  let running = null;
  if (port) running = await ping(port);
  if (running === null || running === false) {
    const p = spawnSync('pgrep', ['-f', path.join(__dirname, 'bin', 'start.js')], { encoding: 'utf8' });
    running = p.status === 0 ? names.ID : false;
  }
  const oldApp = names.legacyById(running);
  if (oldApp) {
    say(BAD, `the OLD app (${oldApp.name}) is the one running`);
    fix('Upgrade and restart: npm run install-hooks (it stops the old app), then npm run start:bg');
  } else if (running) say(OK, 'running');
  else { say(BAD, 'not running'); fix('Start the pets: npm run start:bg'); }
  for (const old of names.LEGACY) {
    const dir = old.dir();
    if (fs.existsSync(dir) && path.resolve(dir) !== path.resolve(BASE)) {
      say(WARN, `leftovers from the old name (${old.name}) are still in ${dir}`);
      fix(UPGRADE);
    }
  }
  let files = [];
  try { files = fs.readdirSync(SESS_DIR).filter(f => f.endsWith('.json')); } catch (_) { /* none yet */ }
  const sessions = files.map(f => readJson(path.join(SESS_DIR, f))).filter(Boolean).sort((a, b) => (b.updated || 0) - (a.updated || 0));
  if (!sessions.length) say(WARN, 'no sessions tracked right now');
  for (const s of sessions.slice(0, 8)) {
    const name = [s.project, s.title].filter(Boolean).join(' · ') || s.session_id;
    const hidden = s.headless && !appCfg.showHeadless ? '  (hidden: scripted run)' : '';
    say(' ', `${(s.agent || 'claude').padEnd(6)} ${String(s.status || '?').padEnd(10)} ${name.slice(0, 50)}  ${ago(now - (s.updated || now))}${hidden}`);
  }

  // ------------------------------------------------------------ Claude Code
  head('Claude Code');
  const cl = ourHandlers(SETTINGS);
  if (!cl.data) say(WARN, `no ${SETTINGS}`);
  const clEvents = new Set(cl.handlers.map(h => h.event));
  if (clEvents.size >= CLAUDE_EVENTS) say(OK, `hooks installed for ${clEvents.size}/${CLAUDE_EVENTS} events`);
  else { say(BAD, `hooks installed for ${clEvents.size}/${CLAUDE_EVENTS} events`); fix('Install the hooks: npm run install-hooks'); }
  for (const [old, n] of cl.legacy) { say(BAD, `${n} old ${old} hook(s) are still in ${SETTINGS}`); fix(UPGRADE); }
  const clNode = cl.handlers[0] && commandNode(cl.handlers[0].handler.command);
  if (clNode && !fs.existsSync(clNode)) { say(BAD, `hooks point at a Node that no longer exists: ${clNode}`); fix('Reinstall the hooks with your current Node: npm run install-hooks'); }
  if (act.last.claude) say(OK, `last event ${ago(now - act.last.claude.t)} (${act.last.claude.event}); ${act.count.claude || 0} in the last day`);
  else say(WARN, act.exists ? 'no Claude Code events logged yet' : 'no events logged yet (the activity log is new in this version)');

  // ------------------------------------------------------------------ Codex
  head('Codex');
  const cx = fs.existsSync(CODEX_DIR) ? ourHandlers(CODEX_HOOKS) : null;
  let trustProblem = false;
  if (!cx) {
    say(' ', `no ${CODEX_DIR}, so Codex looks unused here (skipped)`);
  } else {
    if (!cx.data && fs.existsSync(CODEX_HOOKS)) { say(BAD, `${CODEX_HOOKS} is not valid JSON`); fix(`Fix or remove ${CODEX_HOOKS}, then: npm run install-hooks`); }
    const cxEvents = new Set(cx.handlers.map(h => h.event));
    if (cxEvents.size >= CODEX_EVENTS) say(OK, `hooks installed in ${CODEX_HOOKS} for ${cxEvents.size}/${CODEX_EVENTS} events`);
    else { say(BAD, `hooks installed for ${cxEvents.size}/${CODEX_EVENTS} events`); fix('Install the Codex hooks: npm run install-hooks -- --codex'); }
    for (const [old, n] of cx.legacy) { say(BAD, `${n} old ${old} hook(s) are still in ${CODEX_HOOKS}`); fix(UPGRADE); }
    const cxNode = cx.handlers[0] && commandNode(cx.handlers[0].handler.command);
    if (cxNode && !fs.existsSync(cxNode)) { say(BAD, `hooks point at a Node that no longer exists: ${cxNode}`); fix('Reinstall the hooks with your current Node: npm run install-hooks'); }

    // which Codex do you have, and are hooks switched on in it?
    const bins = codexBinaries();
    if (!bins.length) say(WARN, 'could not find a codex binary (terminal PATH or VS Code / Cursor extension)');
    for (const b of bins) say(' ', `${b.where}: ${b.version || 'version unknown'}  ${paint(2, b.bin)}`);
    const cfg = readCodexConfig(CODEX_CONFIG);
    const feat = bins.length ? hooksFeature(bins[0].bin) : null;
    if (feat && feat.missing) {
      say(BAD, 'this Codex has no hooks feature; it is too old');
      fix('Update Codex (for the CLI: npm install -g @openai/codex@latest), and update the VS Code extension if you use it');
    } else if (feat) {
      if (feat.on) say(OK, `hooks feature is on (${feat.key}, ${feat.stage})`);
      else { say(BAD, `hooks feature is off (${feat.key}, ${feat.stage})`); fix(`Switch Codex hooks on: codex features enable ${feat.key}`); }
    } else if (cfg.features.hooks === false || cfg.features.codex_hooks === false) {
      say(BAD, `hooks are switched off in ${CODEX_CONFIG} ([features] hooks = false)`);
      fix(`Remove "hooks = false" / "codex_hooks = false" under [features] in ${CODEX_CONFIG}`);
    }

    // has each of our hooks been trusted (and not changed since)?
    if (cx.handlers.length) {
      let real = CODEX_HOOKS;
      try { real = fs.realpathSync(CODEX_HOOKS); } catch (_) { /* keep as is */ }
      const tally = { trusted: [], changed: [], untrusted: [], disabled: [] };
      for (const h of cx.handlers) {
        const tail = `:${snake(h.event)}:${h.g}:${h.i}`;
        const st = cfg.states.get(CODEX_HOOKS + tail) || cfg.states.get(real + tail);
        if (st && st.enabled === false) tally.disabled.push(h.event);
        else if (!st || !st.trusted_hash) tally.untrusted.push(h.event);
        else if (st.trusted_hash === codexHookHash(h.event, h.handler)) tally.trusted.push(h.event);
        else tally.changed.push(h.event);
      }
      if (tally.trusted.length === cx.handlers.length) say(OK, `all ${cx.handlers.length} ${names.APP} hooks are trusted`);
      else {
        trustProblem = true;
        if (tally.trusted.length) say(OK, `trusted: ${tally.trusted.length}`);
        if (tally.untrusted.length) say(BAD, `not trusted yet: ${tally.untrusted.length} (${tally.untrusted.join(', ')}), so Codex skips them`);
        if (tally.changed.length) say(BAD, `changed since you trusted them (reinstalled?): ${tally.changed.length} (${tally.changed.join(', ')}), so Codex skips them`);
        if (tally.disabled.length) say(BAD, `switched off in /hooks: ${tally.disabled.join(', ')}`);
        fix('Trust the hooks in Codex: run `codex` in a terminal, type /hooks, and trust every ' + names.APP + ' hook (desktop app: Settings → Hooks). Then start a NEW Codex session; open ones keep their old hook list.');
      }
    }

    if (act.last.codex) {
      say(OK, `last Codex event ${ago(now - act.last.codex.t)} (${act.last.codex.event}); ${act.count.codex || 0} in the last day`);
      if (act.late.codex) say(' ', `${act.late.codex} late background event(s) were ignored, as intended`);
    } else if (act.exists || fs.existsSync(HOOK_DEST)) {
      say(trustProblem ? BAD : WARN, 'Codex has not called the hook yet' + (trustProblem ? ' (expected until the hooks are trusted)' : ''));
      if (!trustProblem) fix('Start a new Codex session after installing; already-open sessions keep their old hook list. If you only use the VS Code extension, also restart VS Code once.');
    }
  }

  // -------------------------------------------------------------------- AGY
  head('AGY');
  const agyPresent = fs.existsSync(AGY_HOOKS) || agyFound();
  if (!agyPresent) {
    say(' ', `no ${AGY_DIR}, so AGY looks unused here (skipped)`);
  } else {
    const ag = ourAgyHandlers(AGY_HOOKS);
    if (!ag.data && fs.existsSync(AGY_HOOKS)) { say(BAD, `${AGY_HOOKS} is not valid JSON`); fix(`Fix or remove ${AGY_HOOKS}, then: npm run install-hooks -- --agy`); }
    const agEvents = new Set(ag.handlers.map(h => h.event));
    if (agEvents.size >= AGY_EVENTS) say(OK, `hooks installed in ${AGY_HOOKS} for ${agEvents.size}/${AGY_EVENTS} events`);
    else { say(BAD, `hooks installed for ${agEvents.size}/${AGY_EVENTS} events`); fix('Install the AGY hooks: npm run install-hooks -- --agy'); }
    if (ag.disabled.length) {
      say(BAD, `hook spec disabled ("enabled": false) in ${AGY_HOOKS}: ${ag.disabled.join(', ')}`);
      fix(`Remove "enabled": false from ${ag.disabled.join(', ')} in ${AGY_HOOKS}`);
    }
    for (const [old, n] of ag.legacy) { say(BAD, `${n} old ${old} hook(s) are still in ${AGY_HOOKS}`); fix(UPGRADE); }
    const agNode = ag.handlers[0] && commandNode(ag.handlers[0].handler.command);
    if (agNode && !fs.existsSync(agNode)) { say(BAD, `hooks point at a Node that no longer exists: ${agNode}`); fix('Reinstall the hooks with your current Node: npm run install-hooks'); }

    const bins = agyBinaries();
    if (!bins.length) say(' ', 'no agy / antigravity binary found on PATH');
    for (const b of bins) say(' ', `${b.cmd}: ${b.version || 'version unknown'}  ${paint(2, b.bin)}`);

    if (act.last.agy) {
      say(OK, `last AGY event ${ago(now - act.last.agy.t)} (${act.last.agy.event}); ${act.count.agy || 0} in the last day`);
    } else if (act.exists || fs.existsSync(HOOK_DEST)) {
      say(WARN, 'AGY has not called the hook yet');
      fix('Start a new AGY session after installing so it loads ~/.gemini/config/hooks.json.');
    }
  }

  // -------------------------------------------------------- test pet (opt-in)
  if (wantPet) {
    head('Test pet');
    const entry = cx && cx.handlers.find(h => h.event === 'SessionStart');
    const cmd = entry ? entry.handler.command : `"${process.execPath}" "${HOOK_DEST}" --agent codex`;
    const sid = `doctor-${process.pid}`;
    const send = (ev) => spawnSync('sh', ['-c', cmd], { input: JSON.stringify({ session_id: sid, cwd: process.cwd(), model: 'test', ...ev }), encoding: 'utf8', timeout: 10000 });
    const r = send({ hook_event_name: 'SessionStart', source: 'startup' });
    send({ hook_event_name: 'UserPromptSubmit', turn_id: 't', prompt: 'doctor check: hello from the test pet' });
    send({ hook_event_name: 'PreToolUse', turn_id: 't', tool_name: 'Bash', tool_use_id: 'x', tool_input: { command: 'echo the pets can hear Codex' } });
    if (r.status === 0) {
      say(OK, 'sent a test Codex session through the same command Codex runs; a pet should show up now');
      await new Promise(res => setTimeout(res, 15000));
      send({ hook_event_name: 'SessionEnd', reason: 'other' });
      say(OK, 'test pet sent home');
    } else {
      say(BAD, `the hook command failed (exit ${r.status}): ${(r.stderr || '').trim().slice(0, 300)}`);
      fix('Reinstall the hooks: npm run install-hooks');
    }
  }

  // ---------------------------------------------------------------- verdict
  head('What to do');
  if (!fixes.length) say(OK, 'Everything looks fine. If a pet is still missing, start a new session and run this again.');
  fixes.forEach((f, n) => console.log(`  ${n + 1}. ${f}`));
  if (!wantPet) console.log(paint(2, '\n  Tip: `npm run doctor -- --pet` shows a test Codex pet through the exact command Codex runs.'));
  console.log('');
}

if (require.main === module) main().catch((err) => { console.error(err); process.exit(1); });
module.exports = { readCodexConfig, codexHookHash, ourHandlers, ourAgyHandlers, splitKey };
