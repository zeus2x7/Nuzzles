#!/usr/bin/env node
/*
 * Nuzzles launcher. Licensed under the Apache License, Version 2.0
 *
 *   node bin/start.js            run in the foreground (Ctrl+C to quit)
 *   node bin/start.js --detach   run in the background
 *
 * The launcher keeps the widget alive: if Electron crashes it is restarted
 * (up to 5 times in 10 minutes). Choosing "Quit" from a pet's menu exits
 * cleanly and is not restarted. It also (re)writes the start-at-login entry
 * unless you turned that off.
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const autostart = require('../lib/autostart');
const names = require('../lib/names');

const BASE = names.dataDir();
const root = path.join(__dirname, '..');

// --detach: re-launch this supervisor in the background and return.
if (process.argv.includes('--detach')) {
  const child = spawn(process.execPath, [__filename, ...process.argv.slice(2).filter(a => a !== '--detach')], {
    detached: true, stdio: 'ignore', env: process.env,
  });
  child.unref();
  console.log(`🐾 ${names.APP} are running in the background (pid ${child.pid}).`);
  process.exit(0);
}

let electron;
try {
  electron = require('electron'); // resolves to the Electron binary path when required from Node
} catch (_) {
  console.error(`Electron is not installed yet. Run \`npm install\` in the ${names.ID} folder first.`);
  process.exit(1);
}

// Unzipped over an older version but the installer hasn't run yet: the hooks
// still write to the old folder, so no pets would show up.
const oldInstall = names.LEGACY.find(l => fs.existsSync(l.dir()) && path.resolve(l.dir()) !== path.resolve(BASE));
if (oldInstall && !fs.existsSync(path.join(BASE, names.HOOK_FILE))) {
  console.warn(`⚠ Finish the upgrade from ${oldInstall.name} first: npm run install-hooks`);
}

// Start at login unless the user switched it off (config "autostart": false).
let config = {};
try { config = JSON.parse(fs.readFileSync(path.join(BASE, 'config.json'), 'utf8')); } catch (_) { /* defaults */ }
if (config.autostart !== false) {
  try { autostart.enable(BASE); } catch (err) { console.warn('could not set up start-at-login:', err.message); }
}

const args = [root];
if (process.platform === 'linux') {
  // Wayland doesn't let apps keep themselves on top or position their own
  // windows. XWayland does, so run as an X11 client (no-op on X11 sessions).
  args.push('--ozone-platform=x11');

  // Ubuntu 23.10+ blocks the unprivileged user namespaces Chromium's sandbox
  // needs; Electron installed from npm then refuses to start. The pets only
  // load their own local files, so fall back to --no-sandbox in that case.
  let restricted = false;
  try {
    restricted = fs.readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim() === '1';
  } catch (_) { /* not Ubuntu-style AppArmor */ }
  let suidHelperOk = false;
  try {
    const st = fs.statSync(path.join(path.dirname(electron), 'chrome-sandbox'));
    suidHelperOk = st.uid === 0 && (st.mode & 0o4000) !== 0;
  } catch (_) { /* no helper */ }
  if (restricted && !suidHelperOk) args.push('--no-sandbox');
}

const env = { ...process.env, NUZZLES_NODE: process.execPath, ELECTRON_NO_ATTACH_CONSOLE: '1' };
// Chromium on Linux (often with NVIDIA drivers) logs a harmless
// "GetVSyncParametersIfAvailable() failed" now and then. Keep it out of the log.
const NOISE = /GetVSyncParametersIfAvailable\(\) failed/;
const crashes = [];
let child = null;
let stopping = false;

function launch() {
  child = spawn(electron, args.concat(process.argv.slice(2)), { stdio: ['inherit', 'inherit', 'pipe'], env });
  let pending = '';
  child.stderr.on('data', (chunk) => {
    pending += chunk;
    let nl;
    while ((nl = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, nl + 1);
      pending = pending.slice(nl + 1);
      if (!NOISE.test(line)) process.stderr.write(line);
    }
  });
  child.on('exit', (code, signal) => {
    if (stopping || code === 0) process.exit(0);
    const now = Date.now();
    crashes.push(now);
    while (crashes.length && now - crashes[0] > 10 * 60 * 1000) crashes.shift();
    if (crashes.length > 5) {
      console.error(`${names.APP} crashed 5 times in 10 minutes; giving up. See the output above.`);
      process.exit(0); // exit 0 so launchd's KeepAlive doesn't loop us
    }
    console.error(`${names.APP} stopped unexpectedly (${signal || `code ${code}`}); restarting in 2s…`);
    setTimeout(launch, 2000);
  });
}

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => { stopping = true; if (child) child.kill('SIGTERM'); setTimeout(() => process.exit(0), 3000).unref(); });
}
launch();
