/*
 * Nuzzles — follow the system's light / dark setting.
 * Licensed under the Apache License, Version 2.0
 *
 * Electron's nativeTheme tells us on macOS and Windows. On GNOME-family Linux
 * desktops (Ubuntu, Fedora Workstation, Pop!_OS…) we read the desktop's own
 * setting with `gsettings`, and keep one small `gsettings monitor` process
 * running so the pets switch the moment you flip Settings → Appearance.
 * Everywhere else we fall back to nativeTheme.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const SCHEMA = 'org.gnome.desktop.interface';

// color-scheme is 'default' | 'prefer-dark' | 'prefer-light' (GNOME 42+).
// Older desktops only have a theme name such as "Yaru-dark" or "Adwaita-dark".
function gnomeIsDark(colorScheme, gtkTheme) {
  const cs = String(colorScheme || '').replace(/'/g, '').trim();
  if (cs === 'prefer-dark') return true;
  if (cs === 'prefer-light') return false;
  return /dark/i.test(String(gtkTheme || ''));
}

// "color-scheme: 'prefer-dark'" -> ['color-scheme', "'prefer-dark'"]
function parseMonitorLine(line) {
  const m = /^\s*([a-z0-9-]+):\s*(.*)$/i.exec(String(line));
  return m ? [m[1], m[2].trim()] : null;
}

function onPath(bin, env = process.env) {
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    try { fs.accessSync(path.join(dir, bin), fs.constants.X_OK); return true; } catch (_) { /* keep looking */ }
  }
  return false;
}

function isGnomeFamily(env = process.env) {
  const desk = `${env.XDG_CURRENT_DESKTOP || ''}:${env.DESKTOP_SESSION || ''}`;
  return /gnome|unity|budgie|pantheon|pop/i.test(desk);
}

/*
 * watch({ nativeTheme, onChange }) -> { isDark(), source, stop() }
 * onChange(isDark) fires only when the answer actually changes.
 */
function watch({ nativeTheme, onChange = () => {}, env = process.env, platform = process.platform } = {}) {
  let dark = !!(nativeTheme && nativeTheme.shouldUseDarkColors);
  let source = 'nativeTheme';
  const set = (v) => { v = !!v; if (v !== dark) { dark = v; onChange(dark); } };

  let child = null;
  let stopped = false;
  let restarts = 0;
  let restartTimer = null;
  const gnome = { 'color-scheme': '', 'gtk-theme': '' };

  const read = (key) => {
    try {
      return execFileSync('gsettings', ['get', SCHEMA, key], { env, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch (_) { return null; }
  };

  function startMonitor() {
    if (stopped) return;
    const startedAt = Date.now();
    try {
      child = spawn('gsettings', ['monitor', SCHEMA], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (_) { child = null; return; }
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const kv = parseMonitorLine(buf.slice(0, i));
        buf = buf.slice(i + 1);
        if (kv && kv[0] in gnome) {
          gnome[kv[0]] = kv[1];
          set(gnomeIsDark(gnome['color-scheme'], gnome['gtk-theme']));
        }
      }
    });
    child.on('error', () => {});
    child.on('exit', () => {
      child = null;
      if (stopped) return;
      // A monitor that keeps dying straight away isn't going to work here.
      restarts = Date.now() - startedAt < 5000 ? restarts + 1 : 0;
      if (restarts > 4) { source = 'nativeTheme'; set(nativeTheme && nativeTheme.shouldUseDarkColors); return; }
      restartTimer = setTimeout(() => {
        const cs = read('color-scheme'); const gt = read('gtk-theme');
        if (cs !== null || gt !== null) { gnome['color-scheme'] = cs || ''; gnome['gtk-theme'] = gt || ''; set(gnomeIsDark(cs, gt)); }
        startMonitor();
      }, 3000 * (restarts + 1));
    });
  }

  if (platform === 'linux' && isGnomeFamily(env) && onPath('gsettings', env)) {
    const cs = read('color-scheme');
    const gt = read('gtk-theme');
    if (cs !== null || gt !== null) {
      source = 'gsettings';
      gnome['color-scheme'] = cs || '';
      gnome['gtk-theme'] = gt || '';
      dark = gnomeIsDark(cs, gt);
      startMonitor();
    }
  }

  const onNative = () => { if (source === 'nativeTheme') set(nativeTheme.shouldUseDarkColors); };
  if (nativeTheme && nativeTheme.on) nativeTheme.on('updated', onNative);

  return {
    isDark: () => dark,
    get source() { return source; },
    stop() {
      stopped = true;
      clearTimeout(restartTimer);
      if (child) { try { child.kill(); } catch (_) { /* gone */ } }
      if (nativeTheme && nativeTheme.removeListener) nativeTheme.removeListener('updated', onNative);
    },
  };
}

module.exports = { watch, gnomeIsDark, parseMonitorLine, isGnomeFamily, onPath };
