// Runs the real hook as a child process (like Claude Code does) through a session's life.
const { execFileSync, spawn } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), assert = require('assert');

const HOOK = path.join(__dirname, '..', 'hook', 'nuzzles-hook.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bats-'));
const env = { ...process.env, NUZZLES_DIR: dir, CLAUDE_CODE_ENTRYPOINT: 'cli' };
for (const p of ['NUZZLES', 'NUDGELINGS', 'CLAUDE_BATS']) for (const k of [p, `${p}_URL`, `${p}_TOKEN`]) delete env[k];
for (const k of ['NUDGELINGS_DIR', 'CLAUDE_BATS_DIR']) delete env[k];

// a throwaway git repo so branch detection has something to find
const repo = path.join(dir, 'shop-frontend');
fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/feature/dark-mode\n');
fs.mkdirSync(path.join(repo, 'src'));

const SID = 'sess-1234';
const file = (sid = SID) => path.join(dir, 'sessions', sid + '.json');
const fire = (ev, extraEnv = {}, sid = SID, cwd = path.join(repo, 'src')) => {
  const out = execFileSync('node', [HOOK], { input: JSON.stringify({ session_id: sid, cwd, ...ev }), env: { ...env, ...extraEnv } });
  assert.strictEqual(out.length, 0, 'hook must never print');
  return fs.existsSync(file(sid)) ? JSON.parse(fs.readFileSync(file(sid), 'utf8')) : null;
};
const st = (ev, want, check) => {
  const s = fire(ev);
  const tag = ev.tool_name || ev.notification_type || ev.error || ev.agent_type || '';
  console.log(`${ev.hook_event_name.padEnd(18)} ${tag.padEnd(18)} -> ${s.status.padEnd(10)} | ${s.detail}`);
  assert.strictEqual(s.status, want);
  if (check) check(s);
  return s;
};

console.log('— core flow —');
st({ hook_event_name: 'SessionStart', source: 'startup' }, 'idle', s => assert.strictEqual(s.branch, 'feature/dark-mode'));
st({ hook_event_name: 'UserPromptSubmit', prompt: 'add dark mode to the settings page' }, 'working');
st({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } }, 'working', s => assert.ok(s.step_since));
st({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm test' } }, 'permission');
st({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }, 'permission');
st({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } }, 'working', s => assert.strictEqual(s.step_since, null));
// parallel batch: A needs permission, B finishes first -> must stay "permission"
st({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf dist' } }, 'working');
st({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/x/theme.ts' } }, 'working');
st({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm -rf dist' } }, 'permission');
st({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: '/x/theme.ts' } }, 'permission');
st({ hook_event_name: 'PostToolBatch' }, 'working'); // user denied; batch resolved
st({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Follow the OS theme or add a toggle?', header: 'Theme' }] } }, 'question');
st({ hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Follow the OS theme or add a toggle?' }] } }, 'question');
st({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission' }, 'question');
st({ hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [], answers: { a: 'b' } } }, 'working');
st({ hook_event_name: 'PreToolUse', tool_name: 'ExitPlanMode', tool_input: { plan: '# Plan\n\n1. Add a theme context\n2. Swap hard-coded colors' } }, 'plan');
st({ hook_event_name: 'PostToolUse', tool_name: 'ExitPlanMode', tool_input: {} }, 'working');
st({ hook_event_name: 'PreCompact' }, 'compacting');
st({ hook_event_name: 'PostCompact' }, 'working');

console.log('— helpers, failures —');
st({ hook_event_name: 'SubagentStart', agent_id: 'ag1', agent_type: 'Explore' }, 'working', s => assert.strictEqual(s.subagents, 1));
st({ hook_event_name: 'SubagentStart', agent_id: 'ag2', agent_type: 'general-purpose' }, 'working', s => assert.strictEqual(s.subagents, 2));
st({ hook_event_name: 'PreToolUse', agent_id: 'ag1', tool_name: 'Grep', tool_input: { pattern: 'color:' } }, 'working', s => assert.match(s.detail, /^Helper › /));
st({ hook_event_name: 'SubagentStop', agent_id: 'ag1' }, 'working', s => assert.strictEqual(s.subagents, 1));
for (let i = 1; i <= 3; i++) {
  st({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'exit 1' }, 'working', s => assert.strictEqual(s.fail_streak, i));
}
st({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } }, 'working', s => assert.strictEqual(s.fail_streak, 0));
st({ hook_event_name: 'Stop', last_assistant_message: '**Done!** Dark mode follows the OS setting now.' }, 'done', s => assert.strictEqual(s.subagents, 1, 'background helper still out'));

console.log('— limits, errors, interrupts —');
st({ hook_event_name: 'UserPromptSubmit', prompt: 'now add a toggle' }, 'working');
st({ hook_event_name: 'StopFailure', error: 'rate_limit', last_assistant_message: 'API Error: Rate limit reached' }, 'limit');
st({ hook_event_name: 'Notification', notification_type: 'quota_auto_resume_fired', message: 'Resuming' }, 'working');
st({ hook_event_name: 'StopFailure', error: 'authentication_failed', last_assistant_message: 'Please run /login' }, 'error', s => assert.strictEqual(s.error_kind, 'auth'));
st({ hook_event_name: 'Notification', notification_type: 'auth_success', message: 'Logged in' }, 'idle');
st({ hook_event_name: 'UserPromptSubmit', prompt: 'retry' }, 'working');
st({ hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' }, 'idle'); // Esc-interrupt fallback
st({ hook_event_name: 'SessionEnd', reason: 'clear' }, 'ended', s => assert.strictEqual(s.end_reason, 'clear'));

console.log('— session names —');
{
  const T = 'sess-title';
  const tr = path.join(dir, 'transcript.jsonl');
  const line = (o) => fs.appendFileSync(tr, JSON.stringify(o) + '\n');
  fs.writeFileSync(tr, '');
  const go = (ev) => fire({ transcript_path: tr, ...ev }, {}, T);
  let s = go({ hook_event_name: 'SessionStart', source: 'startup' });
  assert.strictEqual(s.title, '', 'brand new session: no name yet, the bat shows the folder');
  s = go({ hook_event_name: 'UserPromptSubmit', prompt: '<ide_opened_file>The user opened the file /home/you/app/Settings.tsx in the IDE.</ide_opened_file>hey hi' });
  assert.strictEqual(s.prompt, 'hey hi', 'IDE context stripped from the prompt');
  assert.deepStrictEqual([s.title, s.title_source], ['hey hi', 'prompt'], 'first message names it until Claude Code does');
  line({ type: 'user', message: { content: 'hey hi' }, sessionId: T });
  line({ type: 'ai-title', sessionId: 'someone-else', aiTitle: 'Wrong session' });
  line({ type: 'ai-title', sessionId: T, aiTitle: 'Add a dark mode toggle' });
  s = go({ hook_event_name: 'Stop', last_assistant_message: 'ok' });
  assert.deepStrictEqual([s.title, s.title_source], ['Add a dark mode toggle', 'ai'], 'generated title from the transcript');
  s = go({ hook_event_name: 'UserPromptSubmit', prompt: 'next', session_title: 'dark-mode' });
  assert.deepStrictEqual([s.title, s.title_source], ['dark-mode', 'custom'], 'custom name from the hook input wins');
  line({ type: 'ai-title', sessionId: T, aiTitle: 'Regenerated title' });
  s = go({ hook_event_name: 'Stop' });
  assert.strictEqual(s.title, 'dark-mode', 'a later generated title never beats your own name');
  // big transcript: the title near the start must still be found
  const big = path.join(dir, 'big.jsonl');
  fs.writeFileSync(big, JSON.stringify({ type: 'custom-title', sessionId: 'big', customTitle: 'Long haul' }) + '\n' +
    (JSON.stringify({ type: 'assistant', message: { content: 'x'.repeat(2000) } }) + '\n').repeat(800));
  s = fire({ hook_event_name: 'SessionStart', transcript_path: big }, {}, 'big');
  assert.strictEqual(s.title, 'Long haul');
  console.log(`names: "hey hi" (first message) -> "${'Add a dark mode toggle'}" (generated) -> "dark-mode" (/rename); 1.6 MB transcript ok`);
}

console.log('— codex —');
{
  const C = 'codex-thread-1';
  const cx = (ev, extraEnv = {}) => {
    const out = execFileSync('node', [HOOK, '--agent', 'codex'], {
      input: JSON.stringify({ session_id: C, cwd: path.join(repo, 'src'), transcript_path: null, model: 'gpt-5-codex', ...ev }),
      env: { ...env, ...extraEnv },
    }).toString();
    const want = ['Stop', 'SubagentStop', 'Interrupt'].includes(ev.hook_event_name) ? '{}' : '';
    assert.strictEqual(out, want, `codex ${ev.hook_event_name} stdout`);
    const s = JSON.parse(fs.readFileSync(file(C), 'utf8'));
    console.log(`codex ${ev.hook_event_name.padEnd(18)} -> ${s.status.padEnd(10)} | ${s.detail}`);
    return s;
  };
  const sh = (cmd) => ({ command: ['bash', '-lc', cmd] });
  // inherited from a Claude Code shell: must not make the Codex session "headless"
  let s = cx({ hook_event_name: 'SessionStart', source: 'startup' }, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' });
  assert.deepStrictEqual([s.agent, s.headless, s.status], ['codex', false, 'idle']);
  s = cx({ hook_event_name: 'UserPromptSubmit', turn_id: 't1', prompt: 'make the ingest tests pass' });
  assert.deepStrictEqual([s.status, s.title], ['working', 'make the ingest tests pass']);
  s = cx({ hook_event_name: 'PreToolUse', turn_id: 't1', tool_name: 'Bash', tool_use_id: 'u1', tool_input: sh('pytest -x') });
  assert.strictEqual(s.detail, 'Running: pytest -x');
  s = cx({ hook_event_name: 'PermissionRequest', turn_id: 't1', tool_name: 'Bash', tool_input: { ...sh('pytest -x'), description: 'run tests' } });
  assert.deepStrictEqual([s.status, s.detail], ['permission', 'Bash: pytest -x']);
  for (let k = 0; k < 3; k++) {
    s = cx({ hook_event_name: 'PostToolUse', turn_id: 't1', tool_name: 'Bash', tool_use_id: 'u1', tool_input: sh('pytest -x'), tool_response: { exit_code: 1, output: 'FAILED' } });
  }
  assert.deepStrictEqual([s.status, s.fail_streak], ['working', 3], 'exit codes count as failures');
  s = cx({ hook_event_name: 'PreToolUse', turn_id: 't1', tool_name: 'apply_patch', tool_use_id: 'u2', tool_input: { input: '*** Begin Patch\n*** Update File: ingest/parse.py\n*** End Patch' } });
  assert.strictEqual(s.detail, 'Editing parse.py');
  s = cx({ hook_event_name: 'PostToolUse', turn_id: 't1', tool_name: 'apply_patch', tool_use_id: 'u2', tool_input: {}, tool_response: { exit_code: 0 } });
  assert.strictEqual(s.fail_streak, 0);
  s = cx({ hook_event_name: 'Stop', turn_id: 't1', stop_hook_active: false, last_assistant_message: 'All 18 ingest tests pass.' });
  assert.deepStrictEqual([s.status, s.detail], ['done', 'All 18 ingest tests pass.']);
  s = cx({ hook_event_name: 'UserPromptSubmit', turn_id: 't2', prompt: 'also add a CLI flag' });
  s = cx({ hook_event_name: 'Interrupt', turn_id: 't2', permission_mode: 'default' });
  assert.deepStrictEqual([s.status, s.title], ['idle', 'make the ingest tests pass'], 'Esc in Codex -> idle; name stays the first message');
  s = cx({ hook_event_name: 'SessionEnd', reason: 'other' });
  assert.strictEqual(s.status, 'ended');
}

console.log('— codex: real payload shapes + late background hooks —');
{
  // Shapes taken from the Codex source: shell tools arrive as "Bash" with a
  // string command and text output; apply_patch puts the patch in "command".
  const C = 'codex-thread-2';
  const cx = (ev) => {
    execFileSync('node', [HOOK, '--agent', 'codex'], { input: JSON.stringify({ session_id: C, cwd: repo, model: 'gpt-5-codex', ...ev }), env });
    return JSON.parse(fs.readFileSync(file(C), 'utf8'));
  };
  cx({ hook_event_name: 'SessionStart', source: 'startup' });
  let s = cx({ hook_event_name: 'UserPromptSubmit', turn_id: 'a', prompt: 'fix the build' });
  s = cx({ hook_event_name: 'PreToolUse', turn_id: 'a', tool_name: 'Bash', tool_use_id: 'c1', tool_input: { command: 'cargo build' } });
  assert.strictEqual(s.detail, 'Running: cargo build');
  s = cx({ hook_event_name: 'PostToolUse', turn_id: 'a', tool_name: 'Bash', tool_use_id: 'c1', tool_input: { command: 'cargo build' }, tool_response: 'error[E0425]: cannot find value' });
  assert.strictEqual(s.status, 'working');
  s = cx({ hook_event_name: 'PreToolUse', turn_id: 'a', tool_name: 'apply_patch', tool_use_id: 'c2', tool_input: { command: '*** Begin Patch\n*** Update File: src/main.rs\n*** End Patch' } });
  assert.strictEqual(s.detail, 'Editing main.rs');
  // the PostToolUse finishes before its PreToolUse (background hooks race)
  s = cx({ hook_event_name: 'PostToolUse', turn_id: 'a', tool_name: 'Bash', tool_use_id: 'c3', tool_input: { command: 'cargo test' }, tool_response: 'ok' });
  s = cx({ hook_event_name: 'PreToolUse', turn_id: 'a', tool_name: 'Bash', tool_use_id: 'c3', tool_input: { command: 'cargo test' } });
  assert.notStrictEqual(s.detail, 'Running: cargo test', 'a PreToolUse after its own PostToolUse is ignored');
  s = cx({ hook_event_name: 'Stop', turn_id: 'a', last_assistant_message: 'Build is green.' });
  assert.strictEqual(s.status, 'done');
  // a tool hook from the finished turn lands late: the pet stays done
  s = cx({ hook_event_name: 'PostToolUse', turn_id: 'a', tool_name: 'Bash', tool_use_id: 'c4', tool_input: { command: 'cargo fmt' }, tool_response: '' });
  s = cx({ hook_event_name: 'PreToolUse', turn_id: 'a', tool_name: 'Bash', tool_use_id: 'c5', tool_input: { command: 'cargo fmt' } });
  assert.deepStrictEqual([s.status, s.detail], ['done', 'Build is green.'], 'late hooks from a finished turn are ignored');
  // the next turn works normally
  s = cx({ hook_event_name: 'UserPromptSubmit', turn_id: 'b', prompt: 'now run clippy' });
  s = cx({ hook_event_name: 'PreToolUse', turn_id: 'b', tool_name: 'Bash', tool_use_id: 'c6', tool_input: { command: 'cargo clippy' } });
  assert.deepStrictEqual([s.status, s.detail], ['working', 'Running: cargo clippy']);
  const log = fs.readFileSync(path.join(dir, 'activity.log'), 'utf8');
  assert.ok(/ codex PreToolUse codex-th late-skipped\n/.test(log), 'activity log records events, including skipped ones');
  assert.ok(!/fix the build|cargo/.test(log), 'activity log holds no prompts or commands');
  console.log('codex late events ignored; activity log ok');
}

console.log('— codex: questions (request_user_input, sync and async) —');
{
  const C = 'codex-thread-q';
  const cx = (ev) => {
    execFileSync('node', [HOOK, '--agent', 'codex'], { input: JSON.stringify({ session_id: C, cwd: repo, model: 'gpt-5-codex', ...ev }), env });
    const s = JSON.parse(fs.readFileSync(file(C), 'utf8'));
    console.log(`codex ${(ev.hook_event_name + ' ' + (ev.tool_name || '')).padEnd(40)} -> ${s.status.padEnd(10)} | ${s.detail}`);
    return s;
  };
  cx({ hook_event_name: 'SessionStart', source: 'startup' });
  // sync: blocks until you answer; PostToolUse carries the answers
  let s = cx({ hook_event_name: 'UserPromptSubmit', turn_id: 'q1', prompt: 'plan the redesign' });
  const syncQ = { questions: [{ header: 'Daily job', id: 'flagship', question: 'Which workflow should be the flagship?', options: [{ label: 'Papers', description: '' }] }] };
  s = cx({ hook_event_name: 'PreToolUse', turn_id: 'q1', tool_name: 'request_user_input', tool_use_id: 'r1', tool_input: syncQ });
  assert.deepStrictEqual([s.status, s.detail], ['question', 'Which workflow should be the flagship?'], 'Codex request_user_input is a question');
  s = cx({ hook_event_name: 'PostToolUse', turn_id: 'q1', tool_name: 'request_user_input', tool_use_id: 'r1', tool_input: syncQ, tool_response: '{"answers":{"flagship":{"answers":["Papers"]}}}' });
  assert.strictEqual(s.status, 'working', 'answered sync question clears');
  s = cx({ hook_event_name: 'Stop', turn_id: 'q1', last_assistant_message: 'Plan ready.' });
  assert.strictEqual(s.status, 'done');

  // async: returns {"accepted":true} at once, then Codex sleeps or ends the
  // turn; your answer comes back as the next prompt (shapes from a real rollout)
  const asyncQ = { questions: [{ title: 'What is your favorite color?', options: ['Blue', 'Red'] }] };
  s = cx({ hook_event_name: 'UserPromptSubmit', turn_id: 'q2', prompt: 'ask me something' });
  s = cx({ hook_event_name: 'PreToolUse', turn_id: 'q2', tool_name: 'request_user_input_async', tool_use_id: 'r2', tool_input: asyncQ });
  assert.deepStrictEqual([s.status, s.detail], ['question', 'What is your favorite color?']);
  s = cx({ hook_event_name: 'PostToolUse', turn_id: 'q2', tool_name: 'request_user_input_async', tool_use_id: 'r2', tool_input: asyncQ, tool_response: '{"accepted":true}' });
  assert.strictEqual(s.status, 'question', 'async question stays open after the tool returns');
  s = cx({ hook_event_name: 'PreToolUse', turn_id: 'q2', tool_name: 'sleep', tool_use_id: 'r3', tool_input: { duration_ms: 60000 } });
  assert.strictEqual(s.status, 'question', 'still waiting on you while Codex sleeps');
  s = cx({ hook_event_name: 'Stop', turn_id: 'q2', last_assistant_message: 'Waiting for your answer.' });
  assert.strictEqual(s.status, 'question', 'and after the turn ends');
  s = cx({ hook_event_name: 'UserPromptSubmit', turn_id: 'q3', prompt: 'Blue' });
  assert.strictEqual(s.status, 'working', 'your reply answers it');

  // background hooks race: the PostToolUse lands first, its PreToolUse is dropped
  s = cx({ hook_event_name: 'PostToolUse', turn_id: 'q3', tool_name: 'request_user_input_async', tool_use_id: 'r4', tool_input: asyncQ, tool_response: { accepted: true } });
  s = cx({ hook_event_name: 'PreToolUse', turn_id: 'q3', tool_name: 'request_user_input_async', tool_use_id: 'r4', tool_input: asyncQ });
  assert.deepStrictEqual([s.status, s.detail], ['question', 'What is your favorite color?'], 'async question shown even when hooks arrive out of order');
  s = cx({ hook_event_name: 'Interrupt', turn_id: 'q3' });
  assert.strictEqual(s.status, 'idle', 'Esc clears it');
  s = cx({ hook_event_name: 'UserPromptSubmit', turn_id: 'q4', prompt: 'again' });
  s = cx({ hook_event_name: 'PostToolUse', turn_id: 'q4', tool_name: 'request_user_input_async', tool_use_id: 'r5', tool_input: asyncQ, tool_response: '{"accepted":false}' });
  assert.strictEqual(s.status, 'working', 'a rejected async question is not shown');
}

console.log('— agy —');
{
  const A = 'agy-conv-1';
  const agyTr = path.join(dir, 'agy-transcript.jsonl');
  fs.writeFileSync(agyTr, JSON.stringify({ type: 'USER_INPUT', content: 'fix the failing tests' }) + '\n');
  const agy = (ev, extraEnv = {}) => {
    const out = execFileSync('node', [HOOK, '--agent', 'agy'], {
      input: JSON.stringify({ conversationId: A, cwd: path.join(repo, 'src'), workspacePaths: [repo], transcriptPath: agyTr, modelName: 'auto', ...ev }),
      env: { ...env, ...extraEnv },
    }).toString();
    const want = (ev.hookEventName === 'PreToolUse' || ev.hookEventName === 'Stop') ? '{"decision":"allow"}' : '{}';
    assert.strictEqual(out, want, `agy ${ev.hookEventName} stdout`);
    const s = JSON.parse(fs.readFileSync(file(A), 'utf8'));
    console.log(`agy   ${ev.hookEventName.padEnd(18)} -> ${s.status.padEnd(10)} | ${s.detail}`);
    return s;
  };
  let s = agy({ hookEventName: 'SessionStart', lastUserInput: '' }, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' });
  assert.deepStrictEqual([s.agent, s.headless, s.status, s.branch], ['agy', false, 'idle', 'feature/dark-mode']);
  s = agy({ hookEventName: 'PreInvocation', invocationNum: 1, lastUserInput: 'fix the failing tests' });
  assert.deepStrictEqual([s.status, s.title], ['working', 'fix the failing tests']);
  s = agy({ hookEventName: 'PreToolUse', stepIdx: 1, toolCall: { id: 't1', name: 'run_command', args: { CommandLine: 'npm test' } } });
  assert.strictEqual(s.detail, 'Running: npm test');
  for (let k = 0; k < 3; k++) {
    s = agy({ hookEventName: 'PostToolUse', stepIdx: 1, toolCall: { id: 't1', name: 'run_command', args: { CommandLine: 'npm test' } }, error: 'exit status 1' });
  }
  assert.deepStrictEqual([s.status, s.fail_streak], ['working', 3], 'AGY tool error increments fail_streak');
  // Mid-turn PreInvocation must preserve fail_streak
  s = agy({ hookEventName: 'PreInvocation', invocationNum: 2, lastUserInput: 'fix the failing tests' });
  assert.deepStrictEqual([s.status, s.fail_streak], ['working', 3], 'mid-turn PreInvocation keeps fail_streak');
  s = agy({ hookEventName: 'PreToolUse', stepIdx: 2, toolCall: { id: 't2', name: 'edit_file', args: { Path: 'src/app.ts' } } });
  assert.strictEqual(s.detail, 'Editing app.ts');
  s = agy({ hookEventName: 'PostToolUse', stepIdx: 2, toolCall: { id: 't2', name: 'edit_file', args: { Path: 'src/app.ts' } } });
  assert.strictEqual(s.fail_streak, 0, 'clean PostToolUse resets fail_streak');
  s = agy({ hookEventName: 'PreToolUse', stepIdx: 3, toolCall: { id: 't3', name: 'ask_question', args: { questions: [{ question: 'Run integration suite too?' }] } } });
  assert.deepStrictEqual([s.status, s.detail], ['question', 'Run integration suite too?']);
  s = agy({ hookEventName: 'PostToolUse', stepIdx: 3, toolCall: { id: 't3', name: 'ask_question', args: {} } });
  assert.strictEqual(s.status, 'working');
  s = agy({ hookEventName: 'PostInvocation', invocationNum: 2 });
  assert.strictEqual(s.status, 'working');
  fs.appendFileSync(agyTr, JSON.stringify({ type: 'PLANNER_RESPONSE', content: '**Fixed!** All unit tests pass now.' }) + '\n');
  s = agy({ hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL', fullyIdle: true });
  assert.deepStrictEqual([s.status, s.detail], ['done', 'Fixed! All unit tests pass now.']);
  s = agy({ hookEventName: 'PreInvocation', invocationNum: 1, lastUserInput: 'try again' });
  assert.deepStrictEqual([s.status, s.fail_streak], ['working', 0]);
  s = agy({ hookEventName: 'Stop', terminationReason: 'USER_CANCELED' });
  assert.strictEqual(s.status, 'idle');
  s = agy({ hookEventName: 'Stop', terminationReason: 'ERROR', error: '429 rate limit exceeded' });
  assert.strictEqual(s.status, 'limit');
  s = agy({ hookEventName: 'Stop', terminationReason: 'ERROR', error: { message: '429 quota exceeded' } });
  assert.deepStrictEqual([s.status, s.detail], ['limit', '429 quota exceeded']);
  s = agy({ hookEventName: 'Stop', terminationReason: 'MAX_TOKEN_BUDGET_EXCEEDED' });
  assert.deepStrictEqual([s.status, s.error_kind], ['error', 'output']);
  // AGY payload without --agent flag still resolves agent as 'agy'
  execFileSync('node', [HOOK], {
    input: JSON.stringify({ conversationId: 'agy-auto', cwd: repo, hookEventName: 'SessionStart' }),
    env,
  });
  assert.strictEqual(JSON.parse(fs.readFileSync(file('agy-auto'), 'utf8')).agent, 'agy');
  // NUZZLES=off still replies with valid AGY JSON on stdout
  const optOut = execFileSync('node', [HOOK, '--agent', 'agy'], {
    input: JSON.stringify({ conversationId: 'agy-optout', cwd: repo, hookEventName: 'PreToolUse', toolCall: { id: 'x', name: 'read_file', args: { Path: 'a.txt' } } }),
    env: { ...env, NUZZLES: 'off' },
  }).toString();
  assert.strictEqual(optOut, '{"decision":"allow"}');
  assert.strictEqual(fs.existsSync(file('agy-optout')), false);
  // unreadable input: PreToolUse needs a decision, and "allow" only defers to AGY's own rules
  const bad = execFileSync('node', [HOOK, '--agent', 'agy'], { input: '{not json', env }).toString();
  assert.strictEqual(bad, '{"decision":"allow"}', 'unreadable AGY event still gets a decision');
  // an AGY payload without --agent agy still gets its JSON reply
  const auto = execFileSync('node', [HOOK], {
    input: JSON.stringify({ conversationId: 'agy-auto2', cwd: repo, hookEventName: 'PreToolUse', toolCall: { id: 'y', name: 'read_file', args: { Path: 'a.txt' } } }),
    env,
  }).toString();
  assert.strictEqual(auto, '{"decision":"allow"}', 'auto-detected AGY event gets a reply');
}

console.log('— opt-out and headless —');
assert.strictEqual(fire({ hook_event_name: 'SessionStart' }, { NUZZLES: 'off' }, 'sess-optout'), null, 'NUZZLES=off writes nothing');
assert.strictEqual(fire({ hook_event_name: 'SessionStart' }, { NUDGELINGS: 'off' }, 'sess-optout2'), null, 'the old NUDGELINGS=off still works');
assert.strictEqual(fire({ hook_event_name: 'SessionStart' }, { CLAUDE_BATS: 'off' }, 'sess-optout3'), null, 'the old CLAUDE_BATS=off still works');
const h = fire({ hook_event_name: 'SessionStart' }, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, 'sess-headless');
assert.strictEqual(h.headless, true);
assert.strictEqual(fire({ hook_event_name: 'SessionStart' }, { CLAUDE_CODE_ENTRYPOINT: 'agent-sdk' }, 'sess-agent-sdk').headless, true);
for (const ep of ['cli', 'claude-desktop', 'vscode', 'jetbrains']) {
  assert.strictEqual(fire({ hook_event_name: 'SessionStart' }, { CLAUDE_CODE_ENTRYPOINT: ep }, `sess-${ep}`).headless, false, `${ep} gets a bat`);
}
console.log('NUZZLES=off (or old NUDGELINGS=off / CLAUDE_BATS=off) -> no file; sdk-cli/agent-sdk -> headless; cli/desktop/IDE -> shown');

// Concurrency: 40 hooks at once must not corrupt the file or lose the lock.
const SID2 = 'sess-race';
const jobs = Array.from({ length: 40 }, (_, i) => new Promise(res => {
  const p = spawn('node', [HOOK], { env });
  p.stdin.end(JSON.stringify({ session_id: SID2, cwd: '/tmp/x', hook_event_name: i === 0 ? 'SessionStart' : 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'f' + i } }));
  p.on('exit', res);
}));

Promise.all(jobs).then(() => new Promise((resolve) => {
  const s = JSON.parse(fs.readFileSync(file(SID2), 'utf8'));
  const leftovers = fs.readdirSync(path.join(dir, 'sessions')).filter(f => /\.(lock|tmp)$/.test(f));
  console.log(`race: seq=${s.seq} (want 40), leftovers=${leftovers.length}`);
  assert.strictEqual(s.seq, 40); assert.strictEqual(leftovers.length, 0);
  assert.strictEqual(execFileSync('node', [HOOK], { input: 'not json', env }).length, 0);

  // Remote relay: the hook must POST the state with the token, and survive a dead tunnel.
  const got = [];
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', d => body += d);
    req.on('end', () => { got.push({ token: req.headers['x-nuzzles-token'], old: req.headers['x-nudgelings-token'], url: req.url, body: JSON.parse(body) }); res.writeHead(204); res.end(); });
  }).listen(0, '127.0.0.1', () => {
    const port = srv.address().port;
    const relayEnv = { NUZZLES_URL: `http://127.0.0.1:${port}`, NUZZLES_TOKEN: 'sekrit' };
    const p = spawn('node', [HOOK], { env: { ...env, ...relayEnv } });
    p.stdin.end(JSON.stringify({ session_id: 'sess-remote', cwd: '/srv/api-server', hook_event_name: 'UserPromptSubmit', prompt: 'profile the slow endpoint' }));
    p.on('exit', () => {
      srv.close();
      assert.strictEqual(got.length, 1);
      assert.strictEqual(got[0].token, 'sekrit');
      assert.strictEqual(got[0].old, 'sekrit', 'also readable by a desktop still on the previous version');
      assert.strictEqual(got[0].url, '/v1/state');
      assert.strictEqual(got[0].body.state.status, 'working');
      console.log(`relay: received ${got[0].body.state.project}/${got[0].body.state.status} from host ${got[0].body.state.host}`);
      const t0 = Date.now();
      execFileSync('node', [HOOK], { input: JSON.stringify({ session_id: 'sess-remote', cwd: '/srv/api-server', hook_event_name: 'Stop' }), env: { ...env, ...relayEnv } });
      console.log(`relay with tunnel down: exited cleanly in ${Date.now() - t0} ms`);
      resolve();
    });
  });
})).then(() => console.log('ALL HOOK TESTS PASSED'));
