/*
 * Nuzzles — start-at-login helpers. Licensed under the Apache License, Version 2.0
 *
 *   Linux   ~/.config/autostart/nuzzles.desktop   (XDG autostart: GNOME, KDE, XFCE, …)
 *   macOS   ~/Library/LaunchAgents/com.nuzzles.widget.plist   (launchd, restarts on crash)
 *   Windows %APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\nuzzles.vbs (hidden window)
 *
 * Every entry runs `node bin/start.js`, the launcher that keeps the widget
 * alive (it restarts Electron if it crashes).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const names = require('./names');

const ROOT = path.join(__dirname, '..');
const LAUNCHER = path.join(ROOT, 'bin', 'start.js');
const ICON = path.join(ROOT, 'assets', 'icon.png');

function nodeBinary() {
  // The launcher passes its own Node path to Electron; inside plain Node it's execPath.
  const fromLauncher = names.env('NODE');
  if (fromLauncher) return fromLauncher;
  return process.versions.electron ? 'node' : process.execPath;
}

const MAC_LABEL = `com.${names.ID}.widget`;
function entryPath(name = names.ID, macLabel = MAC_LABEL) {
  switch (process.platform) {
    case 'linux': return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart', `${name}.desktop`);
    case 'darwin': return path.join(os.homedir(), 'Library', 'LaunchAgents', `${macLabel}.plist`);
    case 'win32': return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
      'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', `${name}.vbs`);
    default: return null;
  }
}

// The entries this project used under its old names (Nudgelings, Claude Bats).
const legacyPaths = () => names.LEGACY.map(l => entryPath(...l.autostart)).filter(Boolean);
// Removes any that exist; returns the files removed.
function removeLegacy() {
  const removed = [];
  for (const old of names.LEGACY) {
    const file = entryPath(...old.autostart);
    if (!file || !fs.existsSync(file)) continue;
    fs.unlinkSync(file);
    removed.push(file);
    if (process.platform === 'darwin') {
      try { require('child_process').spawnSync('launchctl', ['remove', old.autostart[1]], { stdio: 'ignore' }); } catch (_) { /* best effort */ }
    }
  }
  return removed;
}

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const desktopQuote = (s) => `"${String(s).replace(/(["`$\\])/g, '\\$1')}"`;

function contents(logDir) {
  const node = nodeBinary();
  switch (process.platform) {
    case 'linux':
      return [
        '[Desktop Entry]',
        'Type=Application',
        `Name=${names.APP}`,
        'Comment=Cute pets that show what your Claude Code and Codex sessions are doing',
        `Exec=${desktopQuote(node)} ${desktopQuote(LAUNCHER)}`,
        `Icon=${ICON}`,
        'Terminal=false',
        'X-GNOME-Autostart-enabled=true',
        'X-GNOME-Autostart-Delay=4',
        '',
      ].join('\n');
    case 'darwin':
      return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${MAC_LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(node)}</string><string>${xml(LAUNCHER)}</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardErrorPath</key><string>${xml(path.join(logDir, 'widget.log'))}</string>
</dict>
</plist>
`;
    case 'win32': {
      const q = (s) => `""${String(s).replace(/"/g, '""')}""`;
      return `' ${names.APP}: start the status pets at login (hidden console)\r\nSet sh = CreateObject("WScript.Shell")\r\nsh.Run "${q(node)} ${q(LAUNCHER)}", 0, False\r\n`;
    }
    default:
      return null;
  }
}

function enable(logDir = os.tmpdir()) {
  removeLegacy();
  const file = entryPath();
  const body = contents(logDir);
  if (!file || !body) return null;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let current = null;
  try { current = fs.readFileSync(file, 'utf8'); } catch (_) { /* not there yet */ }
  if (current !== body) fs.writeFileSync(file, body); // also heals moved folders / new Node paths
  return file;
}

function disable() {
  removeLegacy();
  const file = entryPath();
  if (file && fs.existsSync(file)) { fs.unlinkSync(file); return file; }
  return null;
}

function isEnabled() {
  const file = entryPath();
  return !!file && fs.existsSync(file);
}

module.exports = { enable, disable, isEnabled, entryPath, removeLegacy, legacyPaths };
