#!/usr/bin/env node
/*
 * Nuzzles — installer. Licensed under the Apache License, Version 2.0
 *
 *   node install.js                         add the hooks + start the pets at login
 *                                           (Claude Code, plus Codex if ~/.codex exists,
 *                                            plus AGY if ~/.gemini/config or
 *                                            ~/.gemini/antigravity* exists)
 *   node install.js --no-autostart          hooks only
 *   node install.js --codex / --no-codex    force Codex hooks on / off
 *   node install.js --agy / --no-agy        force AGY hooks on / off
 *   node install.js --no-claude             skip Claude Code
 *   node install.js --remote <url> --token <token>
 *                                           on a remote machine: hooks that also
 *                                           relay status to your desktop's pets
 *   node install.js --uninstall             remove hooks and the login entry
 *   node install.js --status                show what's installed
 *
 * Existing settings and hooks are preserved, and a timestamped backup of
 * settings.json / hooks.json is written before any change.
 *
 * Upgrading from Nudgelings or Claude Bats (this project's old names) is
 * automatic: the old app is stopped, the old hooks, login entry and data
 * folder (~/.nudgelings or ~/.claude/claude-bats) are replaced, and your pet
 * settings come along. See lib/names.js.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const autostart = require('./lib/autostart');
const names = require('./lib/names');

const CLAUDE_DIR = names.claudeDir();
const SETTINGS = path.join(CLAUDE_DIR, 'settings.json');
const BATS_DIR = names.dataDir();
const HOOK_SRC = path.join(__dirname, 'hook', names.HOOK_FILE);
const HOOK_DEST = path.join(BATS_DIR, names.HOOK_FILE);
const REMOTE_FILE = path.join(BATS_DIR, 'remote.json');
const MARKER = names.HOOK_FILE;
// what our hooks looked like under the project's old names
const LEGACY_MARKERS = names.LEGACY.map(l => l.marker);
const CODEX_DIR = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const CODEX_HOOKS = path.join(CODEX_DIR, 'hooks.json');
const GEMINI_DIR = process.env.GEMINI_CONFIG_DIR || path.join(os.homedir(), '.gemini');
const AGY_DIR = process.env.AGY_HOME || path.join(GEMINI_DIR, 'config');
const AGY_HOOKS = path.join(AGY_DIR, 'hooks.json');
// ~/.gemini is shared with Gemini CLI, so only AGY's own folders in it count.
const agyFound = () => [AGY_DIR, path.join(GEMINI_DIR, 'antigravity'), path.join(GEMINI_DIR, 'antigravity-cli')].some(p => fs.existsSync(p));

// Every event the pets care about. All run async (in the background) so they
// never slow Claude down — except SessionEnd, which must finish before exit.
const EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PermissionDenied',
  'PostToolUse',
  'PostToolUseFailure',
  'PostToolBatch',
  'SubagentStart',
  'SubagentStop',
  'Notification',
  'Stop',
  'StopFailure',
  'PreCompact',
  'PostCompact',
  'SessionEnd',
];

// Codex has its own (very similar) hook events: no Notification/StopFailure,
// but it does tell us about Esc (Interrupt).
const CODEX_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PermissionRequest',
  'PostToolUse',
  'PreCompact',
  'PostCompact',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'Interrupt',
  'SessionEnd',
];

// AGY (Antigravity) keeps global hooks in ~/.gemini/config/hooks.json under
// named hook specs. PreToolUse and PostToolUse use a { matcher, hooks } group;
// the rest are flat handler arrays.
const AGY_EVENTS = [
  'SessionStart',
  'PreInvocation',
  'PostInvocation',
  'PreToolUse',
  'PostToolUse',
  'Stop',
];
const AGY_GROUPED_EVENTS = new Set(['PreToolUse', 'PostToolUse']);

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };

function quote(p) {
  return `"${String(p).replace(/(["\\$`])/g, '\\$1')}"`;
}

function hookEntry(event) {
  const entry = process.platform === 'win32'
    ? { type: 'command', command: process.execPath, args: [HOOK_DEST.replace(/\\/g, '/')] }
    : { type: 'command', command: `${quote(process.execPath)} ${quote(HOOK_DEST)}` };
  if (event === 'SessionEnd') entry.timeout = 3;
  else entry.async = true;
  return entry;
}

function codexEntry(event) {
  // Codex takes one command string on every platform
  const entry = { type: 'command', command: `${quote(process.execPath)} ${quote(HOOK_DEST)} --agent codex` };
  // SessionEnd always runs synchronously in Codex; SessionEnd and Interrupt
  // allow at most 3 s (more gets clamped, with a warning at startup)
  if (event === 'SessionEnd') entry.timeout = 3;
  else { entry.async = true; entry.timeout = event === 'Interrupt' ? 3 : 10; }
  return entry;
}

function agyEntry() {
  return { type: 'command', command: `${quote(process.execPath)} ${quote(HOOK_DEST)} --agent agy`, timeout: 5 };
}

function isOurs(h) {
  if (!h || typeof h !== 'object') return false;
  const norm = (s) => String(s || '').replace(/\\/g, '/');
  const mine = (s) => norm(s).includes(MARKER) || LEGACY_MARKERS.some(m => norm(s).includes(m));
  return mine(h.command) || (Array.isArray(h.args) && h.args.some(mine));
}

function readJson(file) {
  if (!fs.existsSync(file)) return {};
  const raw = fs.readFileSync(file, 'utf8');
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch (err) {
    console.error(`✗ ${file} isn't valid JSON (${err.message}). Fix it first; nothing was changed.`);
    process.exit(1);
  }
}

function backup(file) {
  if (!fs.existsSync(file)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = `${file}.bak-${names.ID}-${stamp}`;
  fs.copyFileSync(file, dest);
  return dest;
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}


function wantClaude() { return !flag('--no-claude'); }
function wantCodex() { return !flag('--no-codex') && (flag('--codex') || fs.existsSync(CODEX_DIR)); }
function wantAgy() { return !flag('--no-agy') && (flag('--agy') || agyFound()); }

// Merge our handlers into a { hooks: {…} } file (Claude settings or Codex hooks.json).
function addHooks(file, events, entryFor) {
  const data = readJson(file);
  const bak = backup(file);
  strip(data);
  data.hooks = data.hooks || {};
  for (const event of events) {
    data.hooks[event] = data.hooks[event] || [];
    data.hooks[event].push({ hooks: [entryFor(event)] });
  }
  writeJson(file, data);
  return bak;
}

function removeHooks(file) {
  if (!fs.existsSync(file)) return 0;
  const data = readJson(file);
  backup(file);
  const removed = strip(data);
  writeJson(file, data);
  return removed;
}

function countOurs(file) {
  const found = [];
  for (const [event, groups] of Object.entries(readJson(file).hooks || {})) {
    for (const g of groups || []) for (const h of g.hooks || []) if (isOurs(h)) found.push(event);
  }
  return found;
}

// Merge our handlers into AGY's ~/.gemini/config/hooks.json ({ <name>: { <Event>: [...] } }).
function stripAgy(data) {
  if (!data || typeof data !== 'object') return 0;
  let removed = 0;
  for (const hookName of Object.keys(data)) {
    const spec = data[hookName];
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) continue;
    let specRemoved = 0;
    for (const event of Object.keys(spec)) {
      if (event === 'enabled' || !Array.isArray(spec[event])) continue;
      const kept = [];
      for (const item of spec[event]) {
        if (item && Array.isArray(item.hooks)) {
          const others = item.hooks.filter(h => !isOurs(h));
          const diff = item.hooks.length - others.length;
          removed += diff; specRemoved += diff;
          if (others.length) kept.push({ ...item, hooks: others });
          else if (!item.hooks.length) kept.push(item);
        } else if (item && typeof item === 'object' && isOurs(item)) {
          removed++; specRemoved++;
        } else {
          kept.push(item);
        }
      }
      if (kept.length) spec[event] = kept;
      else delete spec[event];
    }
    const remainingEvents = Object.keys(spec).filter(k => k !== 'enabled');
    if (!remainingEvents.length && (hookName === names.ID || specRemoved > 0)) delete data[hookName];
  }
  return removed;
}

function addAgyHooks(file) {
  const data = readJson(file);
  const bak = backup(file);
  stripAgy(data);
  const spec = {};
  for (const event of AGY_EVENTS) {
    spec[event] = AGY_GROUPED_EVENTS.has(event) ? [{ matcher: '*', hooks: [agyEntry()] }] : [agyEntry()];
  }
  data[names.ID] = spec;
  writeJson(file, data);
  return bak;
}

function removeAgyHooks(file) {
  if (!fs.existsSync(file)) return 0;
  const data = readJson(file);
  backup(file);
  const removed = stripAgy(data);
  writeJson(file, data);
  return removed;
}

function countAgyOurs(file) {
  const found = [];
  const data = readJson(file);
  for (const spec of Object.values(data || {})) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) continue;
    for (const [event, items] of Object.entries(spec)) {
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (item && Array.isArray(item.hooks)) {
          if (item.hooks.some(isOurs)) found.push(event);
        } else if (isOurs(item)) {
          found.push(event);
        }
      }
    }
  }
  return found;
}

// Remove our handlers everywhere, leaving everyone else's untouched.
function strip(settings) {
  if (!settings.hooks || typeof settings.hooks !== 'object') return 0;
  let removed = 0;
  for (const event of Object.keys(settings.hooks)) {
    const groups = Array.isArray(settings.hooks[event]) ? settings.hooks[event] : [];
    const kept = [];
    for (const group of groups) {
      const handlers = Array.isArray(group.hooks) ? group.hooks : [];
      const others = handlers.filter(h => !isOurs(h));
      removed += handlers.length - others.length;
      if (others.length) kept.push({ ...group, hooks: others });
      else if (!handlers.length) kept.push(group); // odd empty group that wasn't ours: leave it
    }
    if (kept.length) settings.hooks[event] = kept;
    else delete settings.hooks[event];
  }
  if (!Object.keys(settings.hooks).length) delete settings.hooks;
  return removed;
}

// ------------------------------------------- upgrading from an older name

// Ask the pets app on this machine what it is: "nuzzles", or "nudgelings" /
// "claude-bats" for older versions.
function runningAppName() {
  let port = 47474;
  for (const dir of [BATS_DIR, ...names.LEGACY.map(l => l.dir())]) {
    try { const p = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).remotePort; if (p != null) { port = Number(p); break; } } catch (_) { /* default */ }
  }
  if (!port) return '';
  const r = spawnSync(process.execPath, ['-e', `require('http').get({host:'127.0.0.1',port:${port},path:'/v1/ping',timeout:1500},r=>{let b='';r.on('data',c=>b+=c);r.on('end',()=>process.stdout.write(b))}).on('error',()=>{}).on('timeout',function(){this.destroy()})`], { encoding: 'utf8', timeout: 4000 });
  return (r.stdout || '').trim();
}

// The package name of the copy a process runs from, or '' if it isn't ours.
function packageName(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name || ''; } catch (_) { return ''; }
}

// Stop an old pets app (launcher + Electron): one running from this folder
// (a new version unzipped over it), or from any other copy whose package.json
// still has an old name. `npm start` shows up as a relative "node bin/start.js",
// so on Linux resolve each process's arguments against its working directory.
function stopOldApp() {
  if (process.platform === 'win32') return 0;
  const here = path.resolve(__dirname);
  const isOld = (root) => root === here || names.LEGACY_IDS.includes(packageName(root));
  const pids = { launcher: [], app: [] };
  const consider = (pid, argv, cwd) => {
    if (pid === process.pid || !argv.length) return;
    const abs = argv.map(a => path.resolve(cwd || '/', a));
    const launcher = abs.find(a => a.endsWith(`${path.sep}bin${path.sep}start.js`));
    if (launcher) { if (isOld(path.dirname(path.dirname(launcher)))) pids.launcher.push(pid); return; }
    if (!/electron/i.test(path.basename(argv[0]))) return;
    const root = abs.slice(1).find(a => !a.startsWith('-') && fs.existsSync(path.join(a, 'app', 'main.js')));
    if (root && isOld(root)) pids.app.push(pid);
  };
  if (fs.existsSync('/proc/self/cmdline')) {
    for (const d of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(d)) continue;
      let argv = [];
      let cwd = '';
      try { argv = fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0').filter(Boolean); } catch (_) { continue; }
      try { cwd = fs.readlinkSync(`/proc/${d}/cwd`); } catch (_) { /* not ours to read */ }
      consider(+d, argv, cwd);
    }
  } else {
    const r = spawnSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' });
    for (const line of (r.stdout || '').split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (m) consider(+m[1], m[2].split(' '), here);
    }
  }
  // the launcher first, or it would restart the app
  for (const pid of [...pids.launcher, ...pids.app]) { try { process.kill(pid, 'SIGTERM'); } catch (_) { /* gone */ } }
  return pids.launcher.length + pids.app.length;
}

// Returns { from: ['Nudgelings', …], notes: [...] }.
function migrateFromOldNames() {
  const notes = [];
  const from = new Set();
  const running = names.legacyById(runningAppName());
  if (running) {
    from.add(running.name);
    if (stopOldApp()) notes.push(`stopped the old ${running.name} app that was still running`);
    else notes.push(`an old ${running.name} app is still running: quit it from its tray icon or pet menu`);
  }
  for (const old of names.LEGACY) {
    const dir = old.dir();
    if (fs.existsSync(dir) && path.resolve(dir) !== path.resolve(BATS_DIR)) {
      from.add(old.name);
      fs.mkdirSync(BATS_DIR, { recursive: true });
      for (const f of ['config.json', 'remote.json']) {
        const src = path.join(dir, f);
        const dest = path.join(BATS_DIR, f);
        if (fs.existsSync(src) && !fs.existsSync(dest)) {
          fs.copyFileSync(src, dest);
          if (f === 'remote.json') try { fs.chmodSync(dest, 0o600); } catch (_) { /* windows */ }
          notes.push(`moved your ${f} over from ${dir}`);
        }
      }
      fs.rmSync(dir, { recursive: true, force: true });
      notes.push(`removed the old ${dir}`);
    }
  }
  for (const entry of autostart.removeLegacy()) notes.push(`removed the old login entry ${entry}`);
  // files an older copy left behind when this one was unzipped over it
  const stale = names.LEGACY.flatMap(l => l.stale).filter(f => fs.existsSync(path.join(__dirname, f)));
  for (const f of stale) fs.unlinkSync(path.join(__dirname, f));
  if (stale.length) notes.push(`deleted ${stale.length} leftover file(s) from the old version in this folder`);
  return { from: [...from], notes };
}

function install() {
  const remoteUrl = option('--remote');
  if (flag('--remote') && !remoteUrl) {
    console.error('--remote needs a URL, e.g. --remote http://127.0.0.1:47474 --token <token from your desktop>');
    process.exit(1);
  }

  if (!wantClaude() && !wantCodex() && !wantAgy()) {
    console.error('Nothing to do: --no-claude and neither Codex nor AGY found (use --codex or --agy to set them up anyway).');
    process.exit(1);
  }
  const moved = migrateFromOldNames();
  fs.mkdirSync(path.join(BATS_DIR, 'sessions'), { recursive: true });
  fs.copyFileSync(HOOK_SRC, HOOK_DEST);
  try { fs.chmodSync(HOOK_DEST, 0o755); } catch (_) { /* windows */ }

  console.log(`🐾 ${names.APP} hooks installed.`);
  if (moved.notes.length) console.log(`   upgraded from ${moved.from.join(' / ') || 'an older version'}: ${moved.notes.join('; ')}.`);
  console.log(`   hook script : ${HOOK_DEST}`);
  if (wantClaude()) {
    const bak = addHooks(SETTINGS, EVENTS, hookEntry);
    console.log(`   Claude Code : ${SETTINGS}${bak ? `  (backup: ${path.basename(bak)})` : ''}`);
  }
  if (wantCodex()) {
    const bak = addHooks(CODEX_HOOKS, CODEX_EVENTS, codexEntry);
    console.log(`   Codex       : ${CODEX_HOOKS}${bak ? `  (backup: ${path.basename(bak)})` : ''}`);
    console.log('\n   ⚠ Codex skips new or changed hooks until you trust them: run `codex`, type');
    console.log(`     /hooks and trust the ${names.APP} ones (desktop app: Settings → Hooks).`);
    console.log('     Needed again after updates that change the hook command.');
  }
  if (wantAgy()) {
    const bak = addAgyHooks(AGY_HOOKS);
    console.log(`   AGY         : ${AGY_HOOKS}${bak ? `  (backup: ${path.basename(bak)})` : ''}`);
  }

  if (remoteUrl) {
    fs.writeFileSync(REMOTE_FILE, JSON.stringify({ url: remoteUrl, token: option('--token') || '' }, null, 2), { mode: 0o600 });
    console.log(`   relaying to : ${remoteUrl} (through your SSH tunnel)`);
    console.log('\n   This machine only relays: no widget or login entry is set up here.');
    return;
  }

  if (!flag('--no-autostart')) {
    const entry = autostart.enable(BATS_DIR);
    if (entry) console.log(`   at login    : ${entry}`);
  }
  console.log('\n   Restart any session that was already open so it picks up the hooks.');
  console.log('   Start the pets now with:  npm run start:bg     Check everything with:  npm run doctor');
}

function uninstall() {
  for (const [file, fn] of [[SETTINGS, removeHooks], [CODEX_HOOKS, removeHooks], [AGY_HOOKS, removeAgyHooks]]) {
    const removed = fn(file);
    if (removed) console.log(`Removed ${removed} ${names.APP} hook handler(s) from ${file} (backed up first).`);
  }
  for (const f of [HOOK_DEST, REMOTE_FILE]) { try { fs.unlinkSync(f); } catch (_) { /* already gone */ } }
  const entry = autostart.disable();
  if (entry) console.log(`Removed login entry ${entry}.`);
  console.log(`(Status files and settings in ${BATS_DIR} can be deleted safely.)`);
}

function status() {
  const found = countOurs(SETTINGS);
  const missing = EVENTS.filter(e => !found.includes(e));
  console.log(`Claude Code hooks: ${found.length}/${EVENTS.length} events${missing.length && found.length ? ` (missing: ${missing.join(', ')})` : ''}.`);
  const cfound = countOurs(CODEX_HOOKS);
  const cmissing = CODEX_EVENTS.filter(e => !cfound.includes(e));
  console.log(`Codex hooks: ${cfound.length}/${CODEX_EVENTS.length} events${cmissing.length && cfound.length ? ` (missing: ${cmissing.join(', ')})` : ''}${cfound.length ? ' (trust them once with /hooks in Codex)' : fs.existsSync(CODEX_DIR) ? '' : ' (Codex not found)'}.`);
  const afound = countAgyOurs(AGY_HOOKS);
  const amissing = AGY_EVENTS.filter(e => !afound.includes(e));
  console.log(`AGY hooks: ${afound.length}/${AGY_EVENTS.length} events${amissing.length && afound.length ? ` (missing: ${amissing.join(', ')})` : ''}${afound.length || agyFound() ? '' : ' (AGY not found)'}.`);
  console.log(`Hook script present: ${fs.existsSync(HOOK_DEST) ? 'yes' : 'no'} (${HOOK_DEST})`);
  let n = 0;
  try { n = fs.readdirSync(path.join(BATS_DIR, 'sessions')).filter(f => f.endsWith('.json')).length; } catch (_) { /* none */ }
  console.log(`Tracked sessions right now: ${n}`);
  console.log(`Start at login: ${autostart.isEnabled() ? `on (${autostart.entryPath()})` : 'off'}`);
  try {
    const r = JSON.parse(fs.readFileSync(REMOTE_FILE, 'utf8'));
    console.log(`Relaying to: ${r.url}`);
  } catch (_) { /* not a remote install */ }
}

if (flag('--uninstall')) uninstall();
else if (flag('--status')) status();
else if (flag('--autostart-only')) console.log(`Start at login: ${autostart.enable(BATS_DIR) || 'not supported on this platform'}`);
else if (flag('--no-autostart-only')) { autostart.disable(); console.log('Start at login: off'); }
else install();
