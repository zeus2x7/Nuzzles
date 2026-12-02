// Installer must merge into existing settings, be idempotent, set up start-at-login,
// support relay-only remote installs, and uninstall cleanly.
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-cfg-'));
const xdg = fs.mkdtempSync(path.join(os.tmpdir(), 'xdg-cfg-')); // never touch the real autostart folder
const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
const agyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-home-'));
const home = path.join(dir, 'nuzzles');
// a fake HOME too, so the upgrade code never sees a real ~/.nudgelings
const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'));
const env = { ...process.env, HOME: fakeHome, CLAUDE_CONFIG_DIR: dir, NUZZLES_DIR: home, XDG_CONFIG_HOME: xdg, CODEX_HOME: codexHome, AGY_HOME: agyHome };
for (const k of ['NUDGELINGS_DIR', 'CLAUDE_BATS_DIR']) delete env[k];
// and no pets app to ask: never ping (or stop) one that runs on this machine
const quiet = () => { fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ remotePort: 0 })); };
quiet();
const CODEX_HOOKS = path.join(codexHome, 'hooks.json');
const codexOriginal = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'notify-send "Codex done"' }] }] } };
fs.writeFileSync(CODEX_HOOKS, JSON.stringify(codexOriginal, null, 2));
const AGY_HOOKS = path.join(agyHome, 'hooks.json');
const agyOriginal = { 'lint-checker': { PostToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: './lint.sh' }] }] } };
fs.writeFileSync(AGY_HOOKS, JSON.stringify(agyOriginal, null, 2));
const SETTINGS = path.join(dir, 'settings.json');
const DESKTOP = path.join(xdg, 'autostart', 'nuzzles.desktop');
const linux = process.platform === 'linux';
const original = {
  model: 'opus',
  permissions: { allow: ['Bash(git status)'] },
  hooks: {
    PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'npx prettier --write' }] }],
    Notification: [{ matcher: 'permission_prompt', hooks: [{ type: 'command', command: 'notify-send Claude' }] }],
  },
};
fs.writeFileSync(SETTINGS, JSON.stringify(original, null, 2));
const run = (...a) => execFileSync('node', [path.join(__dirname, '..', 'install.js'), ...a], { env }).toString();
const oursIn = (s) => Object.entries(s.hooks || {}).flatMap(([ev, gs]) =>
  gs.flatMap(g => g.hooks.filter(h => /nuzzles-hook\.js/.test(h.command)).map(h => [ev, h])));

run(); run(); // twice: must not duplicate
const s = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
const ours = oursIn(s);
console.log(`installed handlers: ${ours.length}`);
assert.strictEqual(ours.length, 16);
assert.ok(ours.some(([ev]) => ev === 'SubagentStart') && ours.some(([ev]) => ev === 'SubagentStop'));
assert.deepStrictEqual(s.hooks.PostToolUse[0], original.hooks.PostToolUse[0], 'user hook kept first');
assert.strictEqual(s.model, 'opus');
assert.ok(ours.every(([ev, h]) => ev === 'SessionEnd' ? h.timeout === 3 && !h.async : h.async === true));
assert.ok(fs.existsSync(path.join(home, 'nuzzles-hook.js')));
console.log('sample handler:', JSON.stringify(ours[0][1]));

// Codex: found because CODEX_HOME exists; merged next to the user's own hook
const cx = JSON.parse(fs.readFileSync(CODEX_HOOKS, 'utf8'));
const cxOurs = oursIn(cx);
console.log(`codex handlers: ${cxOurs.length}`, JSON.stringify(cxOurs[0][1]));
assert.strictEqual(cxOurs.length, 12);
assert.ok(cxOurs.every(([, h]) => h.command.endsWith('--agent codex')));
assert.ok(cxOurs.some(([ev]) => ev === 'Interrupt') && !cxOurs.some(([ev]) => ev === 'Notification'));
assert.ok(cxOurs.every(([ev, h]) => ev === 'SessionEnd' ? h.timeout === 3 && !h.async : h.async === true));
assert.ok(cxOurs.every(([ev, h]) => ev === 'Interrupt' || ev === 'SessionEnd' ? h.timeout === 3 : h.timeout === 10), 'codex timeouts within limits');
assert.deepStrictEqual(cx.hooks.Stop[0], codexOriginal.hooks.Stop[0], "user's Codex hook kept first");
// the Codex command really runs and tags the session
execFileSync('/bin/sh', ['-c', cxOurs[0][1].command], { input: JSON.stringify({ session_id: 'cx1', cwd: '/tmp/p', hook_event_name: 'SessionStart', model: 'm' }), env });
assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'sessions', 'cx1.json'), 'utf8')).agent, 'codex');

// AGY: found because AGY_HOME exists; merged next to existing top-level hook specs
const ag = JSON.parse(fs.readFileSync(AGY_HOOKS, 'utf8'));
assert.deepStrictEqual(ag['lint-checker'], agyOriginal['lint-checker'], "user's AGY hook kept");
assert.ok(ag.nuzzles && typeof ag.nuzzles === 'object', 'nuzzles AGY hook spec written');
assert.strictEqual(Object.keys(ag.nuzzles).length, 6);
assert.strictEqual(ag.nuzzles.PreToolUse[0].matcher, '*');
assert.strictEqual(ag.nuzzles.PostToolUse[0].matcher, '*');
assert.ok(ag.nuzzles.SessionStart[0].command.endsWith('--agent agy'));
assert.strictEqual(ag.nuzzles.SessionStart[0].timeout, 5);
const agOut = execFileSync('/bin/sh', ['-c', ag.nuzzles.SessionStart[0].command], {
  input: JSON.stringify({ conversationId: 'ag1', cwd: '/tmp/p', hookEventName: 'SessionStart', modelName: 'auto' }),
  env,
}).toString();
assert.strictEqual(agOut, '{}');
assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'sessions', 'ag1.json'), 'utf8')).agent, 'agy');

if (linux) {
  assert.ok(fs.existsSync(DESKTOP), 'start-at-login entry written by default');
  const desk = fs.readFileSync(DESKTOP, 'utf8');
  assert.ok(desk.includes('bin/start.js') && desk.includes(process.execPath), 'entry runs the launcher with this node');
  console.log('login entry Exec:', desk.split('\n').find(l => l.startsWith('Exec=')));
}
console.log(run('--status').trim());

// the installed command must actually run and write a state file
const cmd = ours[0][1].command;
execFileSync('/bin/sh', ['-c', cmd], { input: JSON.stringify({ session_id: 'x1', cwd: '/tmp/p', hook_event_name: 'SessionStart' }), env });
assert.ok(fs.existsSync(path.join(home, 'sessions', 'x1.json')), 'hook command works via sh');

run('--uninstall');
const after = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
assert.deepStrictEqual(after, original, 'uninstall restores the original settings exactly');
assert.deepStrictEqual(JSON.parse(fs.readFileSync(CODEX_HOOKS, 'utf8')), codexOriginal, 'and the Codex hooks.json');
assert.deepStrictEqual(JSON.parse(fs.readFileSync(AGY_HOOKS, 'utf8')), agyOriginal, 'and the AGY hooks.json');

// --no-codex / --no-claude / --no-agy
run('--no-codex', '--no-agy', '--no-autostart');
assert.strictEqual(oursIn(JSON.parse(fs.readFileSync(CODEX_HOOKS, 'utf8'))).length, 0);
assert.ok(!JSON.parse(fs.readFileSync(AGY_HOOKS, 'utf8')).nuzzles);
run('--uninstall');
run('--no-claude', '--no-agy', '--no-autostart');
assert.strictEqual(oursIn(JSON.parse(fs.readFileSync(SETTINGS, 'utf8'))).length, 0);
assert.strictEqual(oursIn(JSON.parse(fs.readFileSync(CODEX_HOOKS, 'utf8'))).length, 12);
assert.ok(!JSON.parse(fs.readFileSync(AGY_HOOKS, 'utf8')).nuzzles);
run('--uninstall');
if (linux) assert.ok(!fs.existsSync(DESKTOP), 'uninstall removes the login entry');
const baks = fs.readdirSync(dir).filter(f => f.includes('.bak-nuzzles-'));
console.log(`backups written: ${baks.length}`);
assert.ok(baks.length >= 3);

// --no-autostart: hooks only
run('--no-autostart');
assert.strictEqual(oursIn(JSON.parse(fs.readFileSync(SETTINGS, 'utf8'))).length, 16);
if (linux) assert.ok(!fs.existsSync(DESKTOP), '--no-autostart leaves login alone');
run('--uninstall');

// remote (relay-only) install: writes remote.json, private perms, no login entry
run('--remote', 'http://127.0.0.1:47474', '--token', 'sekrit');
const remoteFile = path.join(home, 'remote.json');
assert.deepStrictEqual(JSON.parse(fs.readFileSync(remoteFile, 'utf8')), { url: 'http://127.0.0.1:47474', token: 'sekrit' });
if (linux) {
  assert.strictEqual(fs.statSync(remoteFile).mode & 0o077, 0, 'token file is private');
  assert.ok(!fs.existsSync(DESKTOP), 'relay-only install adds no login entry');
}
console.log(run('--status').trim().split('\n').pop());
run('--uninstall');
assert.ok(!fs.existsSync(remoteFile), 'uninstall removes remote.json');
assert.deepStrictEqual(JSON.parse(fs.readFileSync(SETTINGS, 'utf8')), original);

// a bad --remote is refused before anything changes
let refused = false;
try { execFileSync('node', [path.join(__dirname, '..', 'install.js'), '--remote'], { env, stdio: 'pipe' }); } catch (_) { refused = true; }
assert.ok(refused);
assert.deepStrictEqual(JSON.parse(fs.readFileSync(SETTINGS, 'utf8')), original);

// upgrading from Claude Bats (the old name): old hooks, folder and login
// entry are replaced, and the pet settings come along
{
  const legacyDir = path.join(dir, 'claude-bats');
  fs.mkdirSync(path.join(legacyDir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(legacyDir, 'config.json'), JSON.stringify({ remotePort: 0, pets: { claude: 'puppy', codex: 'cat' } }));
  fs.writeFileSync(path.join(legacyDir, 'bat-hook.js'), '// old');
  const oldCmd = (extra = '') => ({ type: 'command', command: `"${process.execPath}" "${legacyDir}/bat-hook.js"${extra}`, async: true });
  const withOld = JSON.parse(JSON.stringify(original));
  withOld.hooks.Stop = [{ hooks: [oldCmd()] }];
  withOld.hooks.SessionStart = [{ hooks: [oldCmd()] }];
  fs.writeFileSync(SETTINGS, JSON.stringify(withOld, null, 2));
  fs.writeFileSync(CODEX_HOOKS, JSON.stringify({ hooks: { ...codexOriginal.hooks, Interrupt: [{ hooks: [oldCmd(' --agent codex')] }] } }, null, 2));
  const oldDesktop = path.join(xdg, 'autostart', 'claude-bats.desktop');
  if (linux) { fs.mkdirSync(path.dirname(oldDesktop), { recursive: true }); fs.writeFileSync(oldDesktop, '[Desktop Entry]\nName=Claude Bats\n'); }
  fs.rmSync(home, { recursive: true, force: true });

  const out = run();
  assert.ok(/upgraded from Claude Bats/.test(out), 'says it upgraded');
  const st = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
  assert.ok(!JSON.stringify(st).includes('bat-hook.js'), 'old Claude Code hooks removed');
  assert.strictEqual(oursIn(st).length, 16);
  const cx = JSON.parse(fs.readFileSync(CODEX_HOOKS, 'utf8'));
  assert.ok(!JSON.stringify(cx).includes('bat-hook.js'), 'old Codex hooks removed');
  assert.strictEqual(oursIn(cx).length, 12);
  assert.deepStrictEqual(cx.hooks.Stop[0], codexOriginal.hooks.Stop[0], "user's Codex hook still kept");
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).pets, { claude: 'puppy', codex: 'cat' }, 'pet choices moved over');
  assert.ok(!fs.existsSync(legacyDir), 'old folder removed');
  if (linux) assert.ok(!fs.existsSync(oldDesktop) && fs.existsSync(DESKTOP), 'old login entry replaced');
  run('--uninstall');
  console.log('upgrade from Claude Bats: ok');
}

// upgrading from Nudgelings (the name after Claude Bats): ~/.nudgelings, its
// hooks and login entry go; config.json and the private remote.json move over
{
  const oldDir = path.join(fakeHome, '.nudgelings');
  fs.mkdirSync(path.join(oldDir, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(oldDir, 'config.json'), JSON.stringify({ remotePort: 0, theme: 'light', opacity: 0.7 }));
  fs.writeFileSync(path.join(oldDir, 'remote.json'), JSON.stringify({ url: 'http://127.0.0.1:47474', token: 't0k' }), { mode: 0o600 });
  fs.writeFileSync(path.join(oldDir, 'nudgelings-hook.js'), '// old');
  const oldCmd = (extra = '') => ({ type: 'command', command: `"${process.execPath}" "${oldDir}/nudgelings-hook.js"${extra}`, async: true });
  const withOld = JSON.parse(JSON.stringify(original));
  withOld.hooks.Stop = [{ hooks: [oldCmd()] }];
  fs.writeFileSync(SETTINGS, JSON.stringify(withOld, null, 2));
  fs.writeFileSync(CODEX_HOOKS, JSON.stringify({ hooks: { ...codexOriginal.hooks, Stop: [...codexOriginal.hooks.Stop, { hooks: [oldCmd(' --agent codex')] }] } }, null, 2));
  const oldDesktop = path.join(xdg, 'autostart', 'nudgelings.desktop');
  if (linux) { fs.mkdirSync(path.dirname(oldDesktop), { recursive: true }); fs.writeFileSync(oldDesktop, '[Desktop Entry]\nName=Nudgelings\n'); }
  fs.rmSync(home, { recursive: true, force: true });

  const out = run();
  assert.ok(/upgraded from Nudgelings/.test(out), 'says it upgraded from Nudgelings');
  const st = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
  assert.ok(!JSON.stringify(st).includes('nudgelings-hook.js'), 'old Claude Code hooks removed');
  assert.strictEqual(oursIn(st).length, 16);
  const cx = JSON.parse(fs.readFileSync(CODEX_HOOKS, 'utf8'));
  assert.ok(!JSON.stringify(cx).includes('nudgelings-hook.js'), 'old Codex hooks removed');
  assert.deepStrictEqual(cx.hooks.Stop[0], codexOriginal.hooks.Stop[0], "user's Codex hook still kept");
  const cfg = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  assert.ok(cfg.theme === 'light' && cfg.opacity === 0.7, 'settings moved over');
  const remote = path.join(home, 'remote.json');
  assert.strictEqual(JSON.parse(fs.readFileSync(remote, 'utf8')).token, 't0k', 'remote.json moved over');
  if (linux) assert.strictEqual(fs.statSync(remote).mode & 0o077, 0, 'and stays private');
  assert.ok(!fs.existsSync(oldDir), 'old folder removed');
  if (linux) assert.ok(!fs.existsSync(oldDesktop) && fs.existsSync(DESKTOP), 'old login entry replaced');
  run('--uninstall');
  console.log('upgrade from Nudgelings: ok');
}

// an old app still running from another copy is stopped by the upgrade
if (linux) {
  const { spawn } = require('child_process');
  const oldCopy = fs.mkdtempSync(path.join(os.tmpdir(), 'old-copy-'));
  fs.mkdirSync(path.join(oldCopy, 'bin'));
  fs.writeFileSync(path.join(oldCopy, 'package.json'), JSON.stringify({ name: 'nudgelings' }));
  // stands in for the old launcher: answers /v1/ping like the old app did
  fs.writeFileSync(path.join(oldCopy, 'bin', 'start.js'), `require('http').createServer((q, r) => r.end('nudgelings')).listen(0, '127.0.0.1', function () { process.stdout.write(String(this.address().port) + '\\n'); });`);
  const fake = spawn(process.execPath, ['bin/start.js'], { cwd: oldCopy, stdio: ['ignore', 'pipe', 'inherit'] });
  let got = '';
  const waitPort = () => new Promise((res) => fake.stdout.on('data', (d) => { got += d; if (got.includes('\n')) res(Number(got.trim())); }));
  waitPort().then((p) => {
    const oldDir = path.join(fakeHome, '.nudgelings');
    fs.mkdirSync(oldDir, { recursive: true });
    fs.writeFileSync(path.join(oldDir, 'config.json'), JSON.stringify({ remotePort: p }));
    fs.rmSync(home, { recursive: true, force: true });
    const exited = new Promise((res) => fake.on('exit', (code, sig) => res(sig || code)));
    const out = run('--no-autostart');
    assert.ok(/stopped the old Nudgelings app/.test(out), 'says it stopped the old app');
    return Promise.race([exited, new Promise((res) => setTimeout(() => res('still running'), 3000))]);
  }).then((how) => {
    assert.strictEqual(how, 'SIGTERM', 'old app stopped');
    run('--uninstall');
    console.log('stops an old app running from another copy: ok');
    console.log('ALL INSTALLER TESTS PASSED');
  }).catch((err) => { try { fake.kill(); } catch (_) {} console.error(err); process.exit(1); });
} else {
  console.log('ALL INSTALLER TESTS PASSED');
}
