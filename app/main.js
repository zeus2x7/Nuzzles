/*
 * Nuzzles — Electron main process
 * Licensed under the Apache License, Version 2.0
 *
 * Polls ~/.nuzzles/sessions/*.json (written by hook/nuzzles-hook.js)
 * and keeps one small, frameless, always-on-top pet window per session.
 * Also listens on 127.0.0.1 for sessions relayed from other machines over an
 * SSH tunnel (see README → Remote sessions).
 */
'use strict';

const {
  app, BrowserWindow, ipcMain, screen, Menu, Tray, nativeImage,
  globalShortcut, shell, clipboard, nativeTheme, session,
} = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const autostart = require('../lib/autostart');
const systemTheme = require('../lib/system-theme');
const names = require('../lib/names');

// ------------------------------------------------------------------ setup --

const BASE = names.dataDir();
const SESS_DIR = path.join(BASE, 'sessions');
const CONFIG_FILE = path.join(BASE, 'config.json');
const ASSETS = path.join(__dirname, '..', 'assets');

const DEFAULTS = {
  sound: true,                  // little squeaks on status changes
  dnd: false,                   // do not disturb: silent, nothing pops up
  alwaysOnTop: true,
  allWorkspaces: true,          // follow you across virtual desktops
  autostart: true,              // start at login
  width: 300,
  height: 156,
  miniSize: 84,
  theme: 'system',              // 'system' follows your desktop's light/dark setting, or 'light' / 'dark'
  opacity: 1,                   // 0.2 – 1: how solid the pets are
  solidOnHover: true,           // fully visible while the mouse is over a pet
  solidWhenNeeded: true,        // fully visible while a pet waits on you
  batColors: true,              // give each session its own shade
  fps: 24,                      // animation frame rate cap (slow sleepy moves use half)
  calmPets: false,              // pets hold still unless they need you
  pets: { claude: 'bat', codex: 'owl', agy: 'cat' }, // which pet stands in for each agent: bat, owl, cat, ghost, puppy
  remindEveryMinutes: 5,        // re-squeak while a bat waits on you (0 = off)
  collapseDoneAfterMinutes: 0,  // shrink finished bats to mini after N minutes (0 = off)
  autoExpandOnAttention: false, // pop mini bats open when they need you
  showHeadless: false,          // show `claude -p` / SDK / CI runs too
  ignore: [],                   // folder substrings to never show, e.g. ["/tmp/", "agent-fleet"]
  staleHours: 12,               // don't resurrect sessions silent for longer than this
  editorChatIdleMinutes: 30,    // Codex chats in an editor never say they closed: send a finished/idle one home after N quiet minutes (0 = never)
  remotePort: 47474,            // 0 = don't accept relayed remote sessions
  remoteToken: '',              // generated on first run
  shortcut: 'CommandOrControl+Alt+B', // show/hide all bats
};
const THEMES = ['system', 'light', 'dark'];
const OPACITY_PRESETS = [100, 90, 80, 70, 60, 50, 40, 30, 20];
const MIN_OPACITY = 0.2;
const PETS = { bat: 'Bat', owl: 'Owl', cat: 'Cat', ghost: 'Ghost', puppy: 'Puppy' };
const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex', agy: 'AGY' };
const RESUME_CMDS = { claude: 'claude --resume', codex: 'codex resume', agy: 'agy --conversation' };
const agentOf = (s) => (s && AGENT_NAMES[s.agent] ? s.agent : 'claude');
// Codex chats in VS Code and other editors share one `codex app-server` that
// outlives them and never sends SessionEnd, so the dead-process check can't
// see them close. A finished or idle one that has been quiet for a while is
// treated as closed (it comes back with your next message there).
function editorChatGone(s, now = Date.now()) {
  const mins = Number(config.editorChatIdleMinutes);
  return !!(s && s.shared_host) && mins > 0 && (s.status === 'done' || s.status === 'idle') &&
    now - (s.updated || 0) > mins * 60000;
}
function petFor(agent) {
  const p = config.pets && config.pets[agent];
  return PETS[p] ? p : DEFAULTS.pets[agent];
}
// "zsh · Add dark mode" — the folder, then the session's own name
function sessionName(s) {
  const folder = s.project || agentOf(s);
  return s.title ? `${folder} · ${s.title}` : folder;
}
const MIN_W = 190, MIN_H = 104, MAX_W = 720, MAX_H = 520;
const ATTENTION = new Set(['question', 'plan', 'permission', 'error']);
const RESURFACE = new Set(['question', 'plan', 'permission', 'error', 'done', 'limit']);
const STATUS_TEXT = {
  working: 'working', question: 'has a question', plan: 'plan ready', permission: 'needs permission',
  done: 'done', idle: 'idle', error: 'error', limit: 'usage limit', compacting: 'compacting', ended: 'ended',
};

if (process.platform === 'linux') {
  // Transparent windows on X11/XWayland need ARGB visuals.
  app.commandLine.appendSwitch('enable-transparent-visuals');
}
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let config = { ...DEFAULTS };
const bats = new Map();          // bat id (file stem) -> bat record
const byContents = new Map();    // webContents.id -> bat record
const seenMtime = new Map();     // file -> mtime we last processed
let tray = null;
let allHidden = false;
let trayTimer = null;
let remoteServer = null;
let themeWatch = null;
const bootTime = Date.now() - os.uptime() * 1000;

// ------------------------------------------------------------ utilities --

function loadConfig() {
  try {
    const saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    config = { ...DEFAULTS, ...saved, pets: { ...DEFAULTS.pets, ...(saved && saved.pets) } };
  } catch (_) {
    config = { ...DEFAULTS };
  }
  if (!THEMES.includes(config.theme)) config.theme = 'system';
  config.opacity = petOpacity();
  if (!config.remoteToken) {
    config.remoteToken = crypto.randomBytes(18).toString('base64url');
    saveConfig();
  }
}

function saveConfig() {
  try {
    fs.mkdirSync(BASE, { recursive: true });
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
  } catch (err) {
    console.error('could not save config:', err.message);
  }
}

function setConfig(patch) {
  Object.assign(config, patch);
  saveConfig();
  for (const b of bats.values()) push(b);
  scheduleTray();
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
// 0.2 – 1, in whole percent; anything unreadable means fully solid
function petOpacity() {
  const o = Number(config.opacity);
  return Number.isFinite(o) && o > 0 ? Math.round(clamp(o, MIN_OPACITY, 1) * 100) / 100 : 1;
}
function systemIsDark() {
  return themeWatch ? themeWatch.isDark() : !!nativeTheme.shouldUseDarkColors;
}
function effectiveTheme() {
  if (config.theme === 'light' || config.theme === 'dark') return config.theme;
  return systemIsDark() ? 'dark' : 'light';
}
const alive = (b) => b && b.win && !b.win.isDestroyed();
const intersects = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const safeName = (s, n) => String(s || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, n);

function safeUnlink(file) {
  try { fs.unlinkSync(file); } catch (_) { /* already gone */ }
}

function fileFor(id) {
  return path.join(SESS_DIR, `${id}.json`);
}

function clampToArea(r, wa) {
  return {
    ...r,
    x: clamp(r.x, wa.x, wa.x + wa.width - Math.min(r.width, wa.width)),
    y: clamp(r.y, wa.y, wa.y + wa.height - Math.min(r.height, wa.height)),
  };
}

function processAlive(pid, start) {
  if (process.platform !== 'linux' || !pid) return true; // can't tell: assume alive
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return !start || fields[19] === start;
  } catch (_) {
    return false;
  }
}

function isFiltered(state) {
  if (state.headless && !config.showHeadless) return true;
  const cwd = String(state.cwd || '');
  return Array.isArray(config.ignore) && config.ignore.some(s => s && cwd.includes(s));
}

// --------------------------------------------------------- window layout --

function findSlot(w, h) {
  const wa = screen.getPrimaryDisplay().workArea;
  const margin = 16, gap = 10;
  const taken = [...bats.values()].filter(b => alive(b) && !b.hidden && !b.leaving).map(b => b.win.getBounds());
  for (let col = 0; col < 8; col++) {
    const x = wa.x + wa.width - margin - w - col * (w + gap);
    if (x < wa.x) break;
    for (let row = 0; row < 16; row++) {
      const y = wa.y + wa.height - margin - h - row * (h + gap);
      if (y < wa.y) break;
      const r = { x, y, width: w, height: h };
      if (!taken.some(t => intersects(t, r))) return r;
    }
  }
  const n = bats.size % 10; // everything is full: cascade
  return { x: wa.x + 40 + n * 24, y: wa.y + 40 + n * 24, width: w, height: h };
}

function lineUp() {
  const list = [...bats.values()].filter(b => alive(b) && !b.hidden && !b.leaving);
  for (const b of list) { const r = b.win.getBounds(); b.win.setBounds({ ...r, x: -10000, y: -10000 }); }
  for (const b of list) {
    const { width, height } = b.win.getBounds();
    b.win.setBounds(findSlot(width, height));
  }
}

function keepOnScreen(b) {
  if (!alive(b)) return;
  const r = b.win.getBounds();
  const wa = screen.getDisplayMatching(r).workArea;
  const fixed = clampToArea(r, wa);
  if (fixed.x !== r.x || fixed.y !== r.y) b.win.setBounds(fixed);
}

// ------------------------------------------------------------ bat windows --

function createBat(id, state) {
  const slot = findSlot(config.width, config.height);
  const win = new BrowserWindow({
    ...slot,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,           // we resize ourselves via the corner grip
    maximizable: false,
    fullscreenable: false,
    minimizable: true,
    skipTaskbar: true,
    hasShadow: false,
    thickFrame: false,
    show: false,
    alwaysOnTop: config.alwaysOnTop,
    title: `${names.APP} — ${sessionName(state)}`,
    icon: path.join(ASSETS, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });

  const b = {
    id, seed: id, win, state: null, mini: false, fullSize: null, hidden: allHidden, ready: false,
    leaving: false, follow: null, handoff: null, enteredAt: Date.now(), lastRemind: 0, autoCollapsedAt: 0,
  };
  bats.set(id, b);
  b.contentsId = win.webContents.id;
  byContents.set(b.contentsId, b);

  applyWindowPrefs(b);
  // Opacity is done in the page (CSS), not with win.setOpacity(): Electron's
  // window opacity does nothing on X11, and the page can still show a pet
  // fully when you hover it or when it needs you.
  win.loadFile(path.join(__dirname, 'renderer', 'pet.html'));
  win.once('ready-to-show', () => { if (!b.hidden) win.showInactive(); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('page-title-updated', (e) => e.preventDefault()); // keep "Nuzzles — project" for alt-tab / screen readers
  win.on('closed', () => {
    stopFollow(b);
    byContents.delete(b.contentsId);
    if (bats.get(b.id) === b) bats.delete(b.id);
    scheduleTray();
  });
  return b;
}

function applyWindowPrefs(b) {
  if (!alive(b)) return;
  const level = process.platform === 'darwin' ? 'screen-saver' : 'floating';
  b.win.setAlwaysOnTop(!!config.alwaysOnTop, level);
  try {
    b.win.setVisibleOnAllWorkspaces(!!config.allWorkspaces, { visibleOnFullScreen: true });
  } catch (_) { /* not supported everywhere */ }
}

function push(b, initial = false, remind = false) {
  if (!alive(b) || !b.ready) return;
  b.win.webContents.send('bat:update', {
    state: b.state,
    seed: b.seed,
    mini: b.mini,
    initial,
    remind,
    pet: petFor(agentOf(b.state)),
    visible: !b.hidden && !allHidden,
    config: {
      sound: !!config.sound && !config.dnd, batColors: config.batColors !== false, dnd: !!config.dnd,
      fps: Number(config.fps) || 24, calmPets: !!config.calmPets,
      theme: effectiveTheme(), opacity: petOpacity(),
      solidOnHover: config.solidOnHover !== false, solidWhenNeeded: config.solidWhenNeeded !== false,
    },
  });
}

function showBat(b) {
  if (!alive(b)) return;
  b.hidden = false;
  if (!allHidden) {
    b.win.showInactive();
    keepOnScreen(b);
  }
  push(b);
  scheduleTray();
}

function hideBat(b) {
  if (!alive(b)) return;
  b.hidden = true;
  b.win.hide();
  push(b); // hidden pets stop animating
  scheduleTray();
}

function setAllHidden(hidden) {
  allHidden = hidden;
  for (const b of bats.values()) {
    if (!alive(b)) continue;
    if (hidden) b.win.hide();
    else if (!b.hidden) b.win.showInactive();
    push(b);
  }
  scheduleTray();
}

function setMini(b, mini) {
  if (!alive(b) || b.mini === mini) return;
  const cur = b.win.getBounds();
  const wa = screen.getDisplayMatching(cur).workArea;
  const onRight = cur.x + cur.width / 2 > wa.x + wa.width / 2;
  const onBottom = cur.y + cur.height / 2 > wa.y + wa.height / 2;

  if (mini) {
    b.fullSize = { width: cur.width, height: cur.height };
    const s = config.miniSize;
    const x = onRight ? cur.x + cur.width - s : cur.x;
    const y = onBottom ? cur.y + cur.height - s : cur.y;
    b.mini = true;
    push(b); // switch layout first so the shrink doesn't flash the full card
    setTimeout(() => alive(b) && b.win.setBounds({ x, y, width: s, height: s }), 50);
  } else {
    const { width, height } = b.fullSize || { width: config.width, height: config.height };
    const x = onRight ? cur.x + cur.width - width : cur.x;
    const y = onBottom ? cur.y + cur.height - height : cur.y;
    b.win.setBounds(clampToArea({ x, y, width, height }, wa));
    b.mini = false;
    push(b);
  }
}

function flyAway(b) {
  if (!alive(b) || b.leaving) return;
  b.leaving = true;
  b.handoff = null;
  b.state = { ...(b.state || {}), status: 'ended', detail: 'Session closed — flying home', ended: true };
  push(b);
  setTimeout(() => {
    if (alive(b)) b.win.destroy();
    if (bats.get(b.id) === b) bats.delete(b.id);
    safeUnlink(fileFor(b.id));
    seenMtime.delete(fileFor(b.id));
    scheduleTray();
  }, 2100);
}

function forget(b) {
  if (!alive(b)) return;
  safeUnlink(fileFor(b.id));
  seenMtime.delete(fileFor(b.id));
  b.leaving = true;
  b.win.destroy();
  bats.delete(b.id);
  scheduleTray();
}

// Drag & resize: the renderer only says "start"/"end"; we follow the cursor
// from here, which is smooth and works the same on every platform.
function startFollow(b, mode) {
  stopFollow(b);
  const start = screen.getCursorScreenPoint();
  const from = b.win.getBounds();
  b.followMode = mode;
  b.follow = setInterval(() => {
    if (!alive(b)) return stopFollow(b);
    const p = screen.getCursorScreenPoint();
    const dx = p.x - start.x;
    const dy = p.y - start.y;
    if (mode === 'resize') {
      b.win.setBounds({ x: from.x, y: from.y, width: clamp(from.width + dx, MIN_W, MAX_W), height: clamp(from.height + dy, MIN_H, MAX_H) });
    } else {
      b.win.setBounds({ x: from.x + dx, y: from.y + dy, width: from.width, height: from.height });
    }
  }, 14);
  b.followGuard = setTimeout(() => stopFollow(b), 60000);
}

function stopFollow(b) {
  if (!b || !b.follow) return;
  clearInterval(b.follow);
  clearTimeout(b.followGuard);
  b.follow = null;
  if (!alive(b)) return;
  if (b.followMode === 'resize' && !b.mini) {
    const { width, height } = b.win.getBounds();
    b.fullSize = { width, height };
    setConfig({ width, height }); // new bats use your favourite size
  } else {
    keepOnScreen(b);
  }
}

// --------------------------------------------------------- state handling --

function findHandoff(state) {
  const now = Date.now();
  for (const b of bats.values()) {
    const h = b.handoff;
    if (h && h.until > now && h.cwd === state.cwd && h.host === (state.host || '') && h.agent === agentOf(state)) return b;
  }
  return null;
}

function handleState(id, state) {
  let b = bats.get(id);
  const file = fileFor(id);

  if (state.ended) {
    if (b && !b.leaving && state.end_reason === 'clear') {
      // /clear starts a new session in the same folder: keep this window and
      // hand it to the new session instead of flying away and popping up again.
      b.handoff = { cwd: state.cwd, host: state.host || '', agent: agentOf(state), until: Date.now() + 8000 };
      b.state = { ...state, ended: false, status: 'idle', detail: 'Fresh start after /clear…', status_since: Date.now() };
      push(b);
      safeUnlink(file);
      seenMtime.delete(file);
      return;
    }
    if (b) flyAway(b);
    else safeUnlink(file);
    return;
  }

  if (!b) {
    if (isFiltered(state)) return;
    const local = !state.remote;
    const silentFor = Date.now() - (state.updated || 0);
    // Left over from before a reboot, or its Claude Code process is gone: drop quietly.
    if (local && (state.updated || 0) < bootTime - 5000) { safeUnlink(file); seenMtime.delete(file); return; }
    if (local && silentFor > 10000 && !processAlive(state.claude_pid, state.claude_pid_start)) { safeUnlink(file); seenMtime.delete(file); return; }
    if (local && editorChatGone(state)) { safeUnlink(file); seenMtime.delete(file); return; }
    if (silentFor > config.staleHours * 3600 * 1000) return;

    const heir = findHandoff(state);
    if (heir) {
      bats.delete(heir.id);
      heir.id = id;
      heir.handoff = null;
      heir.state = null;
      bats.set(id, heir);
      b = heir;
    } else {
      b = createBat(id, state);
    }
  }
  if (b.leaving) return;

  const prev = b.state ? b.state.status : null;
  b.state = state;
  const title = `${names.APP} — ${sessionName(state)}${state.remote ? ` @${state.host}` : ''}`;
  if (alive(b) && b.win.getTitle() !== title) b.win.setTitle(title);

  if (prev !== state.status) {
    b.enteredAt = Date.now();
    b.lastRemind = 0;
    if (prev) {
      if (RESURFACE.has(state.status) && b.hidden && !config.dnd) showBat(b);
      if (ATTENTION.has(state.status) && b.mini && config.autoExpandOnAttention && !config.dnd) setMini(b, false);
    }
    scheduleTray();
  }
  push(b, prev === null);
}

function scan() {
  let files;
  try {
    files = fs.readdirSync(SESS_DIR).filter(f => f.endsWith('.json'));
  } catch (_) {
    files = [];
  }
  const present = new Set();
  const changed = [];
  for (const f of files) {
    const file = path.join(SESS_DIR, f);
    const id = f.slice(0, -5);
    present.add(id);
    let mtime;
    try { mtime = fs.statSync(file).mtimeMs; } catch (_) { continue; }
    if (seenMtime.get(file) === mtime) continue;
    let state;
    try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { continue; } // try again next tick
    seenMtime.set(file, mtime);
    changed.push([id, state]);
  }
  // Endings first, so a /clear hand-off is ready before the new session arrives.
  changed.sort((a, b) => Number(!!b[1].ended) - Number(!!a[1].ended));
  for (const [id, state] of changed) handleState(id, state);

  // state file deleted by someone else -> retire the bat
  for (const b of bats.values()) {
    if (!present.has(b.id) && !b.leaving && !b.handoff) flyAway(b);
  }
}

// Every few seconds: dead processes, reminders, auto-collapse, expired hand-offs.
function housekeeping() {
  const now = Date.now();
  for (const b of [...bats.values()]) {
    if (!alive(b) || b.leaving) continue;
    const s = b.state;

    if (b.handoff && now > b.handoff.until) { flyAway(b); continue; }
    if (!s || b.handoff) continue;

    // Linux: Claude Code process gone without a SessionEnd (killed terminal, crash)
    if (!s.remote && s.claude_pid && now - (s.updated || 0) > 10000 && !processAlive(s.claude_pid, s.claude_pid_start)) {
      flyAway(b);
      continue;
    }
    // Codex chat in an editor, finished and quiet for a while: most likely closed
    if (!s.remote && editorChatGone(s, now)) {
      flyAway(b);
      continue;
    }

    // Still waiting on you? Squeak again every N minutes.
    const every = Number(config.remindEveryMinutes) * 60000;
    if (every > 0 && !config.dnd && ATTENTION.has(s.status) && s.status !== 'error') {
      const last = b.lastRemind || b.enteredAt;
      if (now - last >= every) {
        b.lastRemind = now;
        if (b.hidden) showBat(b);
        push(b, false, true);
      }
    }

    // Finished a while ago? Tuck it away as a mini bat (once per finish).
    const collapse = Number(config.collapseDoneAfterMinutes) * 60000;
    if (collapse > 0 && s.status === 'done' && !b.mini && b.autoCollapsedAt !== b.enteredAt && now - b.enteredAt > collapse) {
      b.autoCollapsedAt = b.enteredAt;
      setMini(b, true);
    }
  }
}

function cleanupOldFiles() {
  try {
    for (const f of fs.readdirSync(SESS_DIR)) {
      const file = path.join(SESS_DIR, f);
      const age = Date.now() - fs.statSync(file).mtimeMs;
      if (age > 3 * 24 * 3600 * 1000 || (/\.(lock|tmp)$/.test(f) && age > 60000)) safeUnlink(file);
    }
  } catch (_) { /* nothing to clean */ }
}

// ------------------------------------------------------ remote receiver --
// Sessions on other machines (DGX box, GPU server…) reach us through
// `ssh -R 47474:127.0.0.1:47474 host`; their hook POSTs state here.

function startRemoteServer() {
  const port = Number(config.remotePort);
  if (!port) return;
  remoteServer = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/ping') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(names.ID); return; }
    if (req.method !== 'POST' || req.url !== '/v1/state') { res.writeHead(404); res.end(); return; }
    // (remote machines still on an older version send the old header)
    const header = [names.TOKEN_HEADER, ...names.LEGACY.map(l => l.tokenHeader)].find(h => req.headers[h]);
    const given = Buffer.from(String((header && req.headers[header]) || ''));
    const want = Buffer.from(String(config.remoteToken));
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) { res.writeHead(401); res.end(); return; }
    let body = '';
    let size = 0;
    req.on('data', (d) => { size += d.length; if (size > 256 * 1024) req.destroy(); else body += d; });
    req.on('end', () => {
      try {
        const { state } = JSON.parse(body);
        if (!state || typeof state.session_id !== 'string') throw new Error('no state');
        const now = Date.now();
        const skew = now - (Number(state.updated) || now); // remote clock may differ a little
        const shift = (t) => (typeof t === 'number' ? t + skew : t);
        const clean = {
          ...state,
          remote: true,
          host: String(state.host || 'remote').slice(0, 60),
          claude_pid: null,
          claude_pid_start: null,
          status_since: shift(state.status_since),
          step_since: shift(state.step_since),
          updated: now,
        };
        const id = `r-${safeName(clean.host, 40)}-${safeName(state.session_id, 80)}`;
        const file = fileFor(id);
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(clean));
        fs.renameSync(tmp, file);
        res.writeHead(204);
        res.end();
      } catch (_) {
        res.writeHead(400);
        res.end();
      }
    });
  });
  remoteServer.on('error', (err) => console.warn(`remote sessions disabled (${err.message})`));
  remoteServer.listen(port, '127.0.0.1');
}

function remoteSetupText() {
  return [
    `# On the remote machine (inside its ${names.ID} folder):`,
    `node install.js --remote http://127.0.0.1:${config.remotePort} --token ${config.remoteToken}`,
    '# From this machine, connect with a reverse tunnel:',
    `ssh -R ${config.remotePort}:127.0.0.1:${config.remotePort} <host>`,
    `# (or add "RemoteForward ${config.remotePort} 127.0.0.1:${config.remotePort}" to that host in ~/.ssh/config)`,
  ].join('\n');
}

// ----------------------------------------------------------------- menus --

function setStartAtLogin(on) {
  try {
    if (on) autostart.enable(BASE);
    else autostart.disable();
  } catch (err) {
    console.warn('start-at-login:', err.message);
  }
  setConfig({ autostart: on });
}

function petMenu() {
  return Object.keys(AGENT_NAMES).map(agent => ({
    label: `${AGENT_NAMES[agent]} pet`,
    submenu: Object.entries(PETS).map(([pet, label]) => ({
      label, type: 'radio', checked: petFor(agent) === pet,
      click: () => setConfig({ pets: { ...config.pets, [agent]: pet } }),
    })),
  }));
}

function themeMenu() {
  const now = systemIsDark() ? 'dark' : 'light';
  const pick = (theme) => ({ type: 'radio', checked: config.theme === theme, click: () => setConfig({ theme }) });
  return {
    label: `Theme: ${config.theme === 'system' ? `match system (${now})` : config.theme}`,
    submenu: [
      { label: `Match system (now ${now})`, ...pick('system') },
      { label: 'Light', ...pick('light') },
      { label: 'Dark', ...pick('dark') },
    ],
  };
}

function opacityMenu() {
  const pct = Math.round(petOpacity() * 100);
  // A value set with Ctrl+scroll gets its own entry, so the right one is ticked.
  const steps = OPACITY_PRESETS.includes(pct) ? OPACITY_PRESETS : [...OPACITY_PRESETS, pct].sort((a, b) => b - a);
  return {
    label: `Opacity: ${pct}%`,
    submenu: [
      ...steps.map(p => ({
        label: p === 100 ? '100% (solid)' : `${p}%`, type: 'radio', checked: p === pct,
        click: () => setConfig({ opacity: p / 100 }),
      })),
      { type: 'separator' },
      { label: 'Fully visible on hover', type: 'checkbox', checked: config.solidOnHover !== false, click: (i) => setConfig({ solidOnHover: i.checked }) },
      { label: 'Fully visible when a pet needs me', type: 'checkbox', checked: config.solidWhenNeeded !== false, click: (i) => setConfig({ solidWhenNeeded: i.checked }) },
      { label: 'Tip: Ctrl + scroll over a pet to fine-tune', enabled: false },
    ],
  };
}

function globalMenuItems() {
  const list = [...bats.values()].filter(b => !b.leaving);
  return [
    ...petMenu(),
    themeMenu(),
    opacityMenu(),
    { type: 'separator' },
    { label: 'Do not disturb', type: 'checkbox', checked: !!config.dnd, click: (i) => setConfig({ dnd: i.checked }) },
    { label: 'Sounds', type: 'checkbox', checked: !!config.sound, enabled: !config.dnd, click: (i) => setConfig({ sound: i.checked }) },
    { label: 'Calm pets (move only when they need you)', type: 'checkbox', checked: !!config.calmPets, click: (i) => setConfig({ calmPets: i.checked }) },
    {
      label: `Remind me every ${config.remindEveryMinutes || 5} min while waiting`, type: 'checkbox', checked: Number(config.remindEveryMinutes) > 0,
      click: (i) => setConfig({ remindEveryMinutes: i.checked ? 5 : 0 }),
    },
    {
      label: 'Always on top', type: 'checkbox', checked: !!config.alwaysOnTop,
      click: (i) => { setConfig({ alwaysOnTop: i.checked }); bats.forEach(applyWindowPrefs); },
    },
    {
      label: 'Pop open when a pet needs me', type: 'checkbox', checked: !!config.autoExpandOnAttention,
      click: (i) => setConfig({ autoExpandOnAttention: i.checked }),
    },
    {
      label: 'Show scripted runs (claude -p, codex exec, agy -p)', type: 'checkbox', checked: !!config.showHeadless,
      click: (i) => { setConfig({ showHeadless: i.checked }); seenMtime.clear(); },
    },
    { label: 'Start at login', type: 'checkbox', checked: autostart.isEnabled(), click: (i) => setStartAtLogin(i.checked) },
    { type: 'separator' },
    { label: 'Collapse all', enabled: list.length > 0, click: () => list.forEach(b => setMini(b, true)) },
    { label: 'Expand all', enabled: list.length > 0, click: () => list.forEach(b => setMini(b, false)) },
    { label: 'Line them up', enabled: list.length > 0, click: lineUp },
    { label: 'Show hidden pets', enabled: list.some(b => b.hidden), click: () => list.forEach(showBat) },
    {
      label: 'Clear finished and idle pets', enabled: list.some(b => ['done', 'idle'].includes(b.state && b.state.status)),
      click: () => list.filter(b => ['done', 'idle'].includes(b.state && b.state.status)).forEach(forget),
    },
    { label: allHidden ? 'Show all pets' : 'Hide all pets', click: () => setAllHidden(!allHidden) },
    { type: 'separator' },
    { label: 'Copy remote-machine setup', enabled: !!remoteServer && remoteServer.listening, click: () => clipboard.writeText(remoteSetupText()) },
    { label: `Quit ${names.APP}`, click: () => app.quit() },
  ];
}

function batMenu(b) {
  const s = b.state || {};
  const where = s.remote ? `${s.host}:${s.cwd}` : s.cwd;
  return Menu.buildFromTemplate([
    { label: `${sessionName(s)} — ${STATUS_TEXT[s.status] || s.status || ''}`, enabled: false },
    { label: `${AGENT_NAMES[agentOf(s)]} session`, enabled: false },
    ...(where ? [{ label: where, enabled: false }] : []),
    { type: 'separator' },
    { label: b.mini ? 'Expand' : 'Collapse to mini pet', click: () => setMini(b, !b.mini) },
    { label: 'Hide until it needs me', click: () => hideBat(b) },
    { label: 'Open project folder', enabled: !!s.cwd && !s.remote, click: () => shell.openPath(s.cwd) },
    {
      label: 'Copy resume command', enabled: !!s.session_id,
      click: () => clipboard.writeText(`cd ${JSON.stringify(s.cwd || '.')} && ${RESUME_CMDS[agentOf(s)]} ${s.session_id}`),
    },
    { label: 'Copy session ID', click: () => clipboard.writeText(s.session_id || b.id) },
    { label: 'Forget this session', click: () => forget(b) },
    { type: 'separator' },
    ...globalMenuItems(),
  ]);
}

function scheduleTray() {
  clearTimeout(trayTimer);
  trayTimer = setTimeout(updateTray, 150);
}

function updateTray() {
  if (!tray) return;
  const list = [...bats.values()].filter(b => !b.leaving && b.state);
  const waiting = list.filter(b => ATTENTION.has(b.state.status)).length;
  const working = list.filter(b => b.state.status === 'working').length;
  tray.setToolTip(`${names.APP} — ${list.length} session(s), ${working} working, ${waiting} waiting on you${config.dnd ? ' (do not disturb)' : ''}`);
  if (process.platform === 'darwin') tray.setTitle(waiting ? String(waiting) : '');
  const sessionItems = list.map(b => {
    const ag = agentOf(b.state);
    const chip = ag !== 'claude' ? ` (${AGENT_NAMES[ag]})` : '';
    return {
      label: `${ATTENTION.has(b.state.status) ? '● ' : ''}${sessionName(b.state)}${chip}${b.state.remote ? ` @${b.state.host}` : ''} — ${STATUS_TEXT[b.state.status] || b.state.status}`,
      click: () => { showBat(b); setMini(b, false); },
    };
  });
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: list.length ? `${list.length} pet${list.length > 1 ? 's' : ''} on duty` : 'No Claude Code, Codex or AGY sessions yet', enabled: false },
    ...sessionItems,
    { type: 'separator' },
    ...globalMenuItems(),
  ]));
}

function createTray() {
  try {
    const file = path.join(ASSETS, process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png');
    const img = nativeImage.createFromPath(file);
    if (img.isEmpty()) return;
    tray = new Tray(img);
    tray.on('click', () => { if (process.platform !== 'linux') tray.popUpContextMenu(); });
    updateTray();
  } catch (err) {
    console.warn('tray unavailable:', err.message); // e.g. GNOME without AppIndicator support
    tray = null;
  }
}

// ------------------------------------------------------------------- ipc --

function batFrom(event) {
  return byContents.get(event.sender.id);
}

ipcMain.on('bat:ready', (e) => {
  const b = batFrom(e);
  if (!b) return;
  b.ready = true;
  push(b, true);
});
ipcMain.on('bat:follow-start', (e, mode) => { const b = batFrom(e); if (alive(b)) startFollow(b, mode === 'resize' ? 'resize' : 'move'); });
ipcMain.on('bat:follow-end', (e) => stopFollow(batFrom(e)));
ipcMain.on('bat:toggle-mini', (e) => { const b = batFrom(e); if (b) setMini(b, !b.mini); });
ipcMain.on('bat:hide', (e) => { const b = batFrom(e); if (b) hideBat(b); });
// Ctrl + scroll over a pet: ±5% opacity for every pet
ipcMain.on('bat:opacity-step', (_e, dir) => {
  const step = dir > 0 ? 0.05 : dir < 0 ? -0.05 : 0;
  if (!step) return;
  const next = Math.round(clamp(petOpacity() + step, MIN_OPACITY, 1) * 100) / 100;
  if (next !== petOpacity()) setConfig({ opacity: next });
});
ipcMain.on('bat:context-menu', (e) => {
  const b = batFrom(e);
  if (alive(b)) batMenu(b).popup({ window: b.win });
});

// ------------------------------------------------------------- lifecycle --

app.on('second-instance', () => setAllHidden(false));
app.on('window-all-closed', () => { /* keep running: bats come and go */ });
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (themeWatch) themeWatch.stop();
});

app.whenReady().then(() => {
  if (process.platform === 'darwin' && app.dock) app.dock.hide();
  // The pets have no text fields, but Electron would still download a
  // spell-check dictionary from Google on first start (Linux and Windows).
  // Switch the spell checker off for the whole session so nothing goes out.
  try { session.defaultSession.setSpellCheckerEnabled(false); } catch (_) { /* older Electron */ }
  try { session.defaultSession.setSpellCheckerLanguages([]); } catch (_) { /* macOS: not applicable */ }
  fs.mkdirSync(SESS_DIR, { recursive: true });
  loadConfig();
  themeWatch = systemTheme.watch({
    nativeTheme,
    onChange: () => {
      if (config.theme !== 'system') return scheduleTray(); // keeps "(now dark)" in the menu right
      for (const b of bats.values()) push(b);
      scheduleTray();
    },
  });
  cleanupOldFiles();
  startRemoteServer();
  // Linux compositors sometimes need a beat before transparent windows work.
  setTimeout(() => {
    createTray();
    if (config.shortcut) {
      try { globalShortcut.register(config.shortcut, () => setAllHidden(!allHidden)); } catch (_) { /* taken */ }
    }
    scan();
    setInterval(scan, 300);
    setInterval(housekeeping, 4000);
    screen.on('display-removed', () => bats.forEach(keepOnScreen));
    screen.on('display-metrics-changed', () => bats.forEach(keepOnScreen));
    console.log(`${names.APP} is watching ${SESS_DIR}${remoteServer ? ` and 127.0.0.1:${config.remotePort}` : ''}`);
  }, process.platform === 'linux' ? 300 : 0);
});
