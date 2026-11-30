/*
 * Nuzzles — the project's name, and the names it had before.
 * Licensed under the Apache License, Version 2.0
 *
 * The project was called Claude Bats, then Nudgelings. Everything that tells
 * an old install apart lives here, so the installer, doctor and app agree:
 *   - the old NUDGELINGS* / CLAUDE_BATS* environment variables still work
 *   - `npm run install-hooks` replaces old hooks, login entries and data
 *     folders, and carries your settings over
 *
 * (hook/nuzzles-hook.js is copied on its own into the data folder, so it
 * repeats the environment-variable fallback instead of requiring this file.)
 */
'use strict';

const os = require('os');
const path = require('path');

const APP = 'Nuzzles';
const ID = 'nuzzles';
const HOOK_FILE = 'nuzzles-hook.js';
const TOKEN_HEADER = 'x-nuzzles-token';
const ENV_PREFIXES = ['NUZZLES', 'NUDGELINGS', 'CLAUDE_BATS'];

// NUZZLES_<suffix>, else NUDGELINGS_<suffix>, else CLAUDE_BATS_<suffix>.
// env('') reads the bare switch (NUZZLES=off).
function env(suffix = '', source = process.env) {
  for (const p of ENV_PREFIXES) {
    const v = source[suffix ? `${p}_${suffix}` : p];
    if (v) return v;
  }
  return '';
}

const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const dataDir = () => env('DIR') || path.join(os.homedir(), '.nuzzles');

// Newest first. `marker` is a piece of the hook command that only that
// version's hooks contain; `stale` are files an older copy leaves behind when
// a new one is unzipped over it.
const LEGACY = [
  {
    id: 'nudgelings',
    name: 'Nudgelings',
    dir: () => path.join(os.homedir(), '.nudgelings'),
    marker: 'nudgelings-hook.js',
    autostart: ['nudgelings', 'com.nudgelings.widget'],
    tokenHeader: 'x-nudgelings-token',
    stale: ['hook/nudgelings-hook.js'],
  },
  {
    id: 'claude-bats',
    name: 'Claude Bats',
    dir: () => path.join(claudeDir(), 'claude-bats'),
    marker: 'claude-bats/bat-hook.js',
    autostart: ['claude-bats', 'com.claudebats.widget'],
    tokenHeader: 'x-claude-bats-token',
    stale: ['hook/bat-hook.js', 'app/renderer/bat.html', 'app/renderer/bat.css', 'app/renderer/bat.js'],
  },
];

const LEGACY_IDS = LEGACY.map(l => l.id);
const legacyById = (id) => LEGACY.find(l => l.id === id) || null;

module.exports = { APP, ID, HOOK_FILE, TOKEN_HEADER, ENV_PREFIXES, env, claudeDir, dataDir, LEGACY, LEGACY_IDS, legacyById };
