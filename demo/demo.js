#!/usr/bin/env node
/*
 * Nuzzles — demo. Licensed under the Apache License, Version 2.0
 *
 * Fakes four Claude Code sessions, one Codex session and one AGY session by
 * feeding events through the real hook, so you can watch every state without
 * spending tokens. Each session loops through its own story:
 *
 *   zsh             permission → question → plan → done → idle
 *   zsh (Codex)     failing tests → patch → asks to push → done → Esc
 *   zsh (AGY)       run_command → edit_file → ask_question → done → canceled
 *   api-server      sends out three helpers, one needs permission → done
 *   data-pipeline   tests keep failing (struggling) → rate-limited → auto-resumes → done
 *   notes           compacting → a long step → login expired → logged in again
 *
 * Ctrl+C sends every pet home.
 */
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOOK = path.join(__dirname, '..', 'hook', 'nuzzles-hook.js');
const HOME = '/home/you/projects';

function fire(s, ev) {
  if (s.agy) {
    execFileSync(process.execPath, [HOOK, '--agent', 'agy'], {
      input: JSON.stringify({ conversationId: s.id, cwd: s.cwd, workspacePaths: [s.cwd], transcriptPath: '', modelName: 'auto', ...ev }),
      env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: '' },
    });
    return;
  }
  if (s.codex) {
    // Codex runs the same hook with --agent codex; it has no transcript titles
    execFileSync(process.execPath, [HOOK, '--agent', 'codex'], {
      input: JSON.stringify({ session_id: s.id, cwd: s.cwd, transcript_path: null, model: 'gpt-5-codex', permission_mode: 'default', ...ev }),
      env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: '' },
    });
    return;
  }
  execFileSync(process.execPath, [HOOK], {
    input: JSON.stringify({ session_id: s.id, cwd: s.cwd, transcript_path: s.transcript, permission_mode: 'default', ...ev }),
    env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'cli' },
  });
}

const pre = (tool_name, tool_input, extra = {}) => ({ hook_event_name: 'PreToolUse', tool_name, tool_input, ...extra });
const post = (tool_name, tool_input, extra = {}) => ({ hook_event_name: 'PostToolUse', tool_name, tool_input, ...extra });
const fail = (tool_name, tool_input, error) => ({ hook_event_name: 'PostToolUseFailure', tool_name, tool_input, error });
const perm = (tool_name, tool_input, extra = {}) => ({ hook_event_name: 'PermissionRequest', tool_name, tool_input, ...extra });
const prompt = (text) => ({ hook_event_name: 'UserPromptSubmit', prompt: text });
const sh = (cmd) => ({ command: ['bash', '-lc', cmd] }); // how Codex passes shell commands
const patch = (file) => ({ input: `*** Begin Patch\n*** Update File: ${file}\n@@\n*** End Patch` });

// Each step: [seconds to wait first, event]
const stories = {
  'agy-ui': [
    [0, { hookEventName: 'PreInvocation', invocationNum: 1, lastUserInput: 'polish the sidebar animations' }],
    [2, { hookEventName: 'PreToolUse', stepIdx: 1, toolCall: { id: 'a1', name: 'read_file', args: { Path: 'src/Sidebar.tsx' } } }],
    [2, { hookEventName: 'PostToolUse', stepIdx: 1, toolCall: { id: 'a1', name: 'read_file', args: { Path: 'src/Sidebar.tsx' } } }],
    [1, { hookEventName: 'PreToolUse', stepIdx: 2, toolCall: { id: 'a2', name: 'ask_question', args: { questions: [{ question: 'Use spring physics or ease-out?' }] } } }],
    [5, { hookEventName: 'PostToolUse', stepIdx: 2, toolCall: { id: 'a2', name: 'ask_question', args: {} } }],
    [1, { hookEventName: 'PreToolUse', stepIdx: 3, toolCall: { id: 'a3', name: 'edit_file', args: { Path: 'src/Sidebar.tsx' } } }],
    [3, { hookEventName: 'PostToolUse', stepIdx: 3, toolCall: { id: 'a3', name: 'edit_file', args: { Path: 'src/Sidebar.tsx' } } }],
    [1, { hookEventName: 'PreToolUse', stepIdx: 4, toolCall: { id: 'a4', name: 'run_command', args: { CommandLine: 'npm run build', toolSummary: 'Build bundle' } } }],
    [3, { hookEventName: 'PostToolUse', stepIdx: 4, toolCall: { id: 'a4', name: 'run_command', args: { CommandLine: 'npm run build' } } }],
    [1, { hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL' }],
    [7, { hookEventName: 'PreInvocation', invocationNum: 1, lastUserInput: 'add keyboard shortcuts' }],
    [3, { hookEventName: 'Stop', terminationReason: 'USER_CANCELED' }],
    [6, null],
  ],
  'codex-login': [
    [0, prompt('make the login tests pass')],
    [2, pre('Bash', sh('pytest -x tests/test_auth.py'))],
    [3, post('Bash', sh('pytest -x tests/test_auth.py'), { tool_response: { exit_code: 1 } })],
    [1, pre('apply_patch', patch('tests/test_auth.py'))],
    [3, post('apply_patch', patch('tests/test_auth.py'), { tool_response: { exit_code: 0 } })],
    [1, pre('Bash', sh('git push origin fix/login'))],
    [0, perm('Bash', { ...sh('git push origin fix/login'), description: 'Push the fix' })],
    [5, post('Bash', sh('git push origin fix/login'), { tool_response: { exit_code: 0 } })],
    [1, { hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'Login tests pass and the fix is pushed to fix/login.' }],
    [7, prompt('also add a test for expired tokens')],
    [3, { hook_event_name: 'Interrupt' }],
    [6, null],
  ],
  'shop-frontend': [
    [0, prompt('add dark mode to the settings page')],
    [2, pre('Read', { file_path: 'src/settings/Settings.tsx' })],
    [2, post('Read', { file_path: 'src/settings/Settings.tsx' })],
    [1, pre('Bash', { command: 'npm install @fontsource/inter' })],
    [0, perm('Bash', { command: 'npm install @fontsource/inter' })],
    [5, post('Bash', { command: 'npm install @fontsource/inter' })],
    [2, pre('AskUserQuestion', { questions: [{ question: 'Follow the OS theme, or add a manual toggle?' }] })],
    [5, post('AskUserQuestion', {})],
    [2, pre('ExitPlanMode', { plan: '# Plan\nAdd a ThemeProvider that follows prefers-color-scheme, with a toggle in Settings\n1. ...' })],
    [5, post('ExitPlanMode', {})],
    [1, pre('Edit', { file_path: 'src/theme/ThemeProvider.tsx' })],
    [3, post('Edit', { file_path: 'src/theme/ThemeProvider.tsx' })],
    [1, { hook_event_name: 'Stop', last_assistant_message: 'Dark mode now follows the OS setting, with a toggle in Settings. 42 tests pass.' }],
    [8, { hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' }],
    [6],
  ],
  'api-server': [
    [0, prompt('review the auth, billing and search modules for N+1 queries')],
    [2, { hook_event_name: 'SubagentStart', agent_id: 'h1', agent_type: 'Explore' }],
    [0.3, { hook_event_name: 'SubagentStart', agent_id: 'h2', agent_type: 'Explore' }],
    [0.3, { hook_event_name: 'SubagentStart', agent_id: 'h3', agent_type: 'Explore' }],
    [2, pre('Grep', { pattern: 'findMany', path: 'src/billing' }, { agent_id: 'h2' })],
    [2, pre('Bash', { command: 'npm run db:explain -- search' }, { agent_id: 'h3' })],
    [0, perm('Bash', { command: 'npm run db:explain -- search' }, { agent_id: 'h3' })],
    [5, post('Bash', { command: 'npm run db:explain -- search' }, { agent_id: 'h3' })],
    [2, { hook_event_name: 'SubagentStop', agent_id: 'h1' }],
    [2, { hook_event_name: 'SubagentStop', agent_id: 'h2' }],
    [2, { hook_event_name: 'SubagentStop', agent_id: 'h3' }],
    [1, { hook_event_name: 'Stop', last_assistant_message: 'Found 3 N+1 queries (2 in billing, 1 in search). Fixes are sketched in REVIEW.md.' }],
    [12],
  ],
  'data-pipeline': [
    [0, prompt('make the nightly ingest tests pass')],
    ...[1, 2, 3, 4].flatMap(() => [
      [1.5, pre('Bash', { command: 'pytest tests/test_ingest.py -x' })],
      [1.5, fail('Bash', { command: 'pytest tests/test_ingest.py -x' }, 'exit code 1')],
    ]),
    [2, { hook_event_name: 'StopFailure', error: 'rate_limit', last_assistant_message: 'Usage limit reached, resets at 3:00 pm' }],
    [8, { hook_event_name: 'Notification', notification_type: 'quota_auto_resume_fired', message: 'Resuming' }],
    [2, pre('Edit', { file_path: 'ingest/parse.py' })],
    [2, post('Edit', { file_path: 'ingest/parse.py' })],
    [1, { hook_event_name: 'Stop', last_assistant_message: 'Fixed the timezone parsing bug; all 18 ingest tests pass.' }],
    [10],
  ],
  notes: [
    [0, prompt('tidy up my meeting notes from this week')],
    [2, { hook_event_name: 'PreCompact', trigger: 'auto' }],
    [4, { hook_event_name: 'PostCompact', trigger: 'auto' }],
    [1, pre('Bash', { command: 'python scripts/rebuild_index.py --all' })],
    [8, post('Bash', { command: 'python scripts/rebuild_index.py --all' })],
    [2, { hook_event_name: 'StopFailure', error: 'authentication_failed', last_assistant_message: 'Please run /login · API key expired' }],
    [8, { hook_event_name: 'Notification', notification_type: 'auth_success', message: 'Logged in' }],
    [8],
  ],
};

// Session names, the way Claude Code writes them into its transcripts:
// a generated title, or (for notes) a name you gave it with /rename.
const NAMES = {
  'shop-frontend': { type: 'ai-title', aiTitle: 'Add dark mode to settings' },
  'api-server': { type: 'ai-title', aiTitle: 'Find N+1 queries' },
  'data-pipeline': { type: 'ai-title', aiTitle: 'Fix nightly ingest tests' },
  notes: { type: 'custom-title', customTitle: 'weekly-notes' },
};
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nuzzles-demo-'));
// Two sessions share the "zsh" folder: their names tell them apart.
const FOLDERS = { 'shop-frontend': 'zsh', 'codex-login': 'zsh', 'agy-ui': 'zsh' };
const sessions = Object.keys(stories).map((name) => {
  const s = { name, id: `demo-${name}`, cwd: path.posix.join(HOME, FOLDERS[name] || name), codex: name.startsWith('codex-'), agy: name.startsWith('agy-') };
  if (!s.codex && !s.agy) {
    s.transcript = path.join(TMP, `demo-${name}.jsonl`);
    fs.writeFileSync(s.transcript, JSON.stringify({ ...NAMES[name], sessionId: s.id }) + '\n');
  }
  return s;
});
const sleep = (s) => new Promise(r => setTimeout(r, s * 1000));

async function run(s, offset) {
  fire(s, s.agy ? { hookEventName: 'SessionStart' } : { hook_event_name: 'SessionStart', source: 'startup' });
  await sleep(offset);
  for (;;) {
    for (const [delay, ev] of stories[s.name]) {
      await sleep(delay);
      if (ev) fire(s, ev);
    }
  }
}

function endAll() {
  for (const s of sessions) {
    try { fire(s, s.agy ? { hookEventName: 'SessionEnd', reason: 'other' } : { hook_event_name: 'SessionEnd', reason: 'other' }); } catch (_) { /* ignore */ }
  }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  console.log('\n🦇 Demo pets went home.');
  process.exit(0);
}
process.on('SIGINT', endAll);
process.on('SIGTERM', endAll);

console.log(`🦇 Demo running — ${sessions.length} fake sessions, each with its own story. Ctrl+C to stop.`);
console.log('   (Make sure the widget is running: npm start)');
sessions.forEach((s, i) => run(s, i * 2.5));
