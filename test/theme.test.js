/* Nuzzles — system light/dark detection tests. CC BY-NC 4.0 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const theme = require('../lib/system-theme');

let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`  ok  ${name}`); } catch (err) { failed++; console.log(`  FAIL ${name}\n       ${err.message}`); }
}
const wait = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  console.log('— reading the GNOME setting —');
  await test('prefer-dark is dark, prefer-light is light', () => {
    assert.strictEqual(theme.gnomeIsDark("'prefer-dark'", "'Yaru'"), true);
    assert.strictEqual(theme.gnomeIsDark("'prefer-light'", "'Yaru-dark'"), false);
  });
  await test("'default' falls back to the theme name (older Ubuntu / GNOME)", () => {
    assert.strictEqual(theme.gnomeIsDark("'default'", "'Yaru-dark'"), true);
    assert.strictEqual(theme.gnomeIsDark("'default'", "'Adwaita'"), false);
    assert.strictEqual(theme.gnomeIsDark('', "'Adwaita-dark'"), true);
  });
  await test('monitor lines parse', () => {
    assert.deepStrictEqual(theme.parseMonitorLine("color-scheme: 'prefer-dark'"), ['color-scheme', "'prefer-dark'"]);
    assert.deepStrictEqual(theme.parseMonitorLine("gtk-theme: 'Yaru'"), ['gtk-theme', "'Yaru'"]);
    assert.strictEqual(theme.parseMonitorLine('garbage'), null);
  });
  await test('GNOME-family desktops are recognised', () => {
    assert.ok(theme.isGnomeFamily({ XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }));
    assert.ok(theme.isGnomeFamily({ XDG_CURRENT_DESKTOP: 'pop:GNOME' }));
    assert.ok(!theme.isGnomeFamily({ XDG_CURRENT_DESKTOP: 'KDE' }));
    assert.ok(!theme.isGnomeFamily({}));
  });

  console.log('— following the desktop live (fake gsettings) —');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ng-theme-'));
  const state = path.join(dir, 'scheme');
  fs.writeFileSync(state, 'default\nYaru\n');
  // `gsettings get` reads the file; `gsettings monitor` prints a line whenever it changes
  fs.writeFileSync(path.join(dir, 'gsettings'), `#!/bin/sh
f="${state}"
if [ "$1" = get ]; then
  if [ "$3" = color-scheme ]; then echo "'$(sed -n 1p "$f")'"; else echo "'$(sed -n 2p "$f")'"; fi
  exit 0
fi
if [ "$1" = monitor ]; then
  last=""
  while true; do
    cur="$(cat "$f")"
    if [ "$cur" != "$last" ] && [ -n "$last" ]; then echo "color-scheme: '$(echo "$cur" | sed -n 1p)'"; fi
    last="$cur"; sleep 0.1
  done
fi
exit 1
`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' };
  const native = Object.assign(new EventEmitter(), { shouldUseDarkColors: true });

  const changes = [];
  const w = theme.watch({ nativeTheme: native, env, platform: 'linux', onChange: (d) => changes.push(d) });
  await test('starts from the desktop setting, not Chromium (light)', () => {
    assert.strictEqual(w.source, 'gsettings');
    assert.strictEqual(w.isDark(), false);
  });
  await wait(400);
  fs.writeFileSync(state, 'prefer-dark\nYaru-dark\n');
  await wait(800);
  await test('switching the desktop to dark is picked up live', () => {
    assert.strictEqual(w.isDark(), true);
    assert.deepStrictEqual(changes, [true]);
  });
  fs.writeFileSync(state, 'default\nYaru\n');
  await wait(800);
  await test('…and back to light', () => {
    assert.strictEqual(w.isDark(), false);
    assert.deepStrictEqual(changes, [true, false]);
  });
  await test('Chromium updates are ignored while the desktop setting is used', () => {
    native.shouldUseDarkColors = false; native.emit('updated');
    assert.deepStrictEqual(changes, [true, false]);
  });
  w.stop();

  console.log('— elsewhere: Electron nativeTheme —');
  const n2 = Object.assign(new EventEmitter(), { shouldUseDarkColors: false });
  const seen = [];
  const w2 = theme.watch({ nativeTheme: n2, env: { ...env, XDG_CURRENT_DESKTOP: 'KDE' }, platform: 'linux', onChange: (d) => seen.push(d) });
  await test('non-GNOME desktop uses nativeTheme and follows its updates', () => {
    assert.strictEqual(w2.source, 'nativeTheme');
    assert.strictEqual(w2.isDark(), false);
    n2.shouldUseDarkColors = true; n2.emit('updated');
    assert.strictEqual(w2.isDark(), true);
    assert.deepStrictEqual(seen, [true]);
  });
  w2.stop();
  const w3 = theme.watch({ nativeTheme: n2, env: { ...env, PATH: '/nonexistent' }, platform: 'linux' });
  await test('GNOME without gsettings falls back to nativeTheme', () => assert.strictEqual(w3.source, 'nativeTheme'));
  w3.stop();
  const w4 = theme.watch({ nativeTheme: n2, env, platform: 'darwin' });
  await test('macOS uses nativeTheme', () => { assert.strictEqual(w4.source, 'nativeTheme'); assert.strictEqual(w4.isDark(), true); });
  w4.stop();

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failed ? `\n${failed} failed` : '\nall theme tests passed');
  process.exit(failed ? 1 : 0);
})();
