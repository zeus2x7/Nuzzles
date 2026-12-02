// The doctor must tell trusted / untrusted / changed Codex hooks apart, using
// the same hash Codex computes. Reference hashes come from a Rust program that
// serializes the hook identity with serde + toml + serde_json exactly as
// codex-rs/hooks/src/engine/discovery.rs (hook_hash) does.
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const doctor = require('../doctor');

const cmd = '"/usr/bin/node" "/home/u/.claude/claude-bats/bat-hook.js" --agent codex';
assert.strictEqual(doctor.codexHookHash('Stop', { type: 'command', command: cmd, async: true, timeout: 10 }),
  'sha256:87c657d72244f2771c9557c3a3b254ddd4c2fcedcc2830e9f720650f8bacbe01');
assert.strictEqual(doctor.codexHookHash('SessionEnd', { type: 'command', command: cmd, timeout: 3 }),
  'sha256:625ef27f9a6b27ad2b8f2e9f5fe07f05622cc29c09e0534c0d3399883c1c6f88');
assert.strictEqual(doctor.codexHookHash('Interrupt', { type: 'command', command: cmd, async: true, timeout: 3 }),
  'sha256:39104653733acca3e0256921a48735f1fe4faf62f46735eb22ed1f6782707e01');
console.log('codex trust hashes match the reference');

// config.toml: both table forms Codex may write
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-'));
fs.writeFileSync(path.join(tmp, 'c.toml'), [
  'model = "gpt-5"', '[features]', 'hooks = false', '',
  '[hooks.state."/h/.codex/hooks.json:stop:1:0"]', 'trusted_hash = "sha256:aaa"', '',
  '[hooks.state]', '"/h/.codex/hooks.json:session_end:0:0" = { trusted_hash = "sha256:bbb", enabled = false }', '',
].join('\n'));
const parsed = doctor.readCodexConfig(path.join(tmp, 'c.toml'));
assert.deepStrictEqual(parsed.states.get('/h/.codex/hooks.json:stop:1:0'), { trusted_hash: 'sha256:aaa' });
assert.deepStrictEqual(parsed.states.get('/h/.codex/hooks.json:session_end:0:0'), { trusted_hash: 'sha256:bbb', enabled: false });
assert.strictEqual(parsed.features.hooks, false);

// end to end in a sandbox: install, then trust some hooks, change one
const home = path.join(tmp, 'home');
const codexHome = path.join(home, '.codex');
const agyHome = path.join(home, '.gemini', 'config');
fs.mkdirSync(codexHome, { recursive: true });
fs.mkdirSync(agyHome, { recursive: true });
const bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\ncase "$1" in --version) echo "codex-cli 9.9.9";; features) echo "hooks  stable  true";; esac\n', { mode: 0o755 });
fs.writeFileSync(path.join(bin, 'agy'), '#!/bin/sh\ncase "$1" in --version) echo "1.5.22";; esac\n', { mode: 0o755 });
const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, CODEX_HOME: codexHome, AGY_HOME: agyHome, XDG_CONFIG_HOME: path.join(home, '.config'), NO_COLOR: '1' };
for (const k of ['CLAUDE_CONFIG_DIR', 'NUZZLES_DIR', 'NUDGELINGS_DIR', 'CLAUDE_BATS_DIR']) delete env[k];
fs.mkdirSync(path.join(home, '.nuzzles'), { recursive: true });
fs.writeFileSync(path.join(home, '.nuzzles', 'config.json'), JSON.stringify({ remotePort: 0 }));
execFileSync('node', [path.join(__dirname, '..', 'install.js'), '--no-autostart'], { env });
const run = () => execFileSync('node', [path.join(__dirname, '..', 'doctor.js')], { env }).toString();

let out = run();
assert.ok(/not trusted yet: 12/.test(out), 'nothing trusted yet');
assert.ok(/codex-cli 9\.9\.9/.test(out) && /hooks feature is on/.test(out));
assert.ok(/hooks installed in .*hooks\.json for 6\/6 events/.test(out), 'AGY hooks installed');
assert.ok(/agy: 1\.5\.22/.test(out), 'agy binary detected');

// disabled AGY hook spec is spotted
const agyFile = path.join(agyHome, 'hooks.json');
const agyCfg = JSON.parse(fs.readFileSync(agyFile, 'utf8'));
agyCfg.nuzzles.enabled = false;
fs.writeFileSync(agyFile, JSON.stringify(agyCfg, null, 2));
out = run();
assert.ok(/hook spec disabled \("enabled": false\)/.test(out), 'disabled AGY hook spotted');
delete agyCfg.nuzzles.enabled;
fs.writeFileSync(agyFile, JSON.stringify(agyCfg, null, 2));

const hooksFile = path.join(codexHome, 'hooks.json');
const { handlers } = doctor.ourHandlers(hooksFile);
const key = (h) => `${hooksFile}:${h.event.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase()}:${h.g}:${h.i}`;
let toml = '';
for (const h of handlers) toml += `[hooks.state."${key(h)}"]\ntrusted_hash = "${doctor.codexHookHash(h.event, h.handler)}"\n\n`;
fs.writeFileSync(path.join(codexHome, 'config.toml'), toml);
out = run();
assert.ok(/all 12 Nuzzles hooks are trusted/.test(out), 'all trusted');
assert.ok(!/old name|OLD app/.test(out), 'no upgrade warnings on a clean install');

toml = toml.replace(/sha256:[0-9a-f]+/, 'sha256:stale');
fs.writeFileSync(path.join(codexHome, 'config.toml'), toml);
out = run();
assert.ok(/changed since you trusted them \(reinstalled\?\): 1/.test(out), 'one changed');
assert.ok(/\/hooks/.test(out), 'tells you to use /hooks');
console.log('doctor: trusted / untrusted / changed all detected');

// leftovers from the old names are spotted, and point at the installer
fs.mkdirSync(path.join(home, '.nudgelings', 'sessions'), { recursive: true });
const settingsFile = path.join(home, '.claude', 'settings.json');
const st = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {};
st.hooks = st.hooks || {};
st.hooks.Stop = [...(st.hooks.Stop || []), { hooks: [{ type: 'command', command: `"/usr/bin/node" "${home}/.nudgelings/nudgelings-hook.js"`, async: true }] }];
st.hooks.SessionEnd = [...(st.hooks.SessionEnd || []), { hooks: [{ type: 'command', command: `"/usr/bin/node" "${home}/.claude/claude-bats/bat-hook.js"` }] }];
fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
fs.writeFileSync(settingsFile, JSON.stringify(st));
out = run();
assert.ok(/leftovers from the old name \(Nudgelings\)/.test(out), 'old data folder spotted');
assert.ok(/1 old Nudgelings hook\(s\)/.test(out) && /1 old Claude Bats hook\(s\)/.test(out), 'old hooks of both names spotted');
assert.ok(/Finish the upgrade to the new name: npm run install-hooks/.test(out), 'says how to fix it');
console.log('doctor: leftovers from old names detected');
console.log('ALL DOCTOR TESTS PASSED');
