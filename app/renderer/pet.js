/* Nuzzles — renderer. Licensed under the Apache License, Version 2.0 */
'use strict';

const $ = (id) => document.getElementById(id);
const body = document.body;
const card = $('card');
const api = window.bat; // exposed by preload.js

const LABELS = {
  working: ['Flapping away…', 'Working on it…', 'Busy as a bat…'],
  question: ['Has a question!', 'Question for you!'],
  plan: ['Plan to review!', 'Approve my plan?'],
  permission: ['Needs permission', 'May I…?'],
  done: ['All done!', 'Finished!', 'Task complete!'],
  idle: ['Hanging around', 'Snoozing…', 'Zzz… ready'],
  error: ['Ran into trouble'],
  limit: ['Rate-limited', 'Usage limit nap'],
  compacting: ['Tidying memory…'],
  ended: ['Flying home…'],
};
// Pet-flavoured lines; anything not listed falls back to LABELS above.
const PET_LABELS = {
  owl: {
    working: ['Working on it…', 'Hooting along…', 'Wide awake & busy…'],
    idle: ['Perched & ready', 'Snoozing…', 'Zzz… ready'],
  },
  cat: {
    working: ['Working on it…', 'Paws on the keys…', 'Busy kitty…'],
    idle: ['Catnapping…', 'Curled up, ready', 'Zzz… ready'],
    ended: ['Padding home…'],
  },
  ghost: {
    working: ['Working on it…', 'Haunting the code…', 'Floating busily…'],
    idle: ['Drifting quietly', 'Snoozing…', 'Zzz… ready'],
    ended: ['Fading away…'],
  },
  puppy: {
    working: ['Working on it…', 'Fetching answers…', 'Busy pup…'],
    done: ['All done!', 'Fetched it!', 'Good pup — done!'],
    idle: ['Napping…', 'Curled up, ready', 'Zzz… ready'],
    ended: ['Trotting home…'],
  },
};
const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex', agy: 'AGY' };
const PETS = ['bat', 'owl', 'cat', 'ghost', 'puppy'];
const ERROR_LABELS = { auth: 'Login needed', billing: 'Billing issue', busy: 'Servers busy', output: 'Output too long' };
const BADGE = { working: '…', question: '?', plan: '≡', permission: '!', done: '✓', idle: 'z', error: '×', limit: '‖', compacting: '~', ended: '·' };
const ATTENTION = new Set(['question', 'plan', 'permission', 'error']);
const MODES = { plan: 'plan mode', acceptEdits: 'auto-edit', bypassPermissions: 'yolo', auto: 'auto', dontAsk: 'no-ask' };

// Every session gets a stable shade, so two sessions in the same folder are
// easy to tell apart at a glance.
const TINTS = [0, -26, 22, -44, 40, -12, 12, 56];

// ------------------------------------------------------------ frame pacing --
// CSS animations would otherwise redraw at the display's full refresh rate
// (60+ fps) for every pet, all the time. Instead we pause them and step them
// ourselves: 24 fps while working or waiting on you, 12 fps for the slow
// sleepy moves, and not at all while the pet is hidden. "Calm pets" keeps a
// pet still (in its rest pose) unless it needs you.
const SLOW = new Set(['idle', 'done', 'limit']);
let pacer = null;
let paceFps = 0;
function stepAnimations() {
  const now = performance.now();
  for (const a of document.getAnimations()) {
    if (a.__start === undefined) { a.__start = now - (a.currentTime || 0); a.pause(); }
    a.currentTime = now - a.__start;
  }
}
function freeze(rest) {
  clearInterval(pacer); pacer = null; paceFps = 0;
  const now = performance.now();
  for (const a of document.getAnimations()) {
    if (a.__start === undefined) { a.__start = now - (a.currentTime || 0); a.pause(); }
    // rest pose: looping moves go back to their first frame
    if (rest && a.effect && a.effect.getComputedTiming().iterations === Infinity) a.currentTime = 0;
  }
}
function pace(fps) {
  if (fps === paceFps && pacer) return;
  clearInterval(pacer);
  paceFps = fps;
  pacer = setInterval(stepAnimations, Math.round(1000 / fps));
}
let calmTimer = null;
let visible = true;
function updatePace() {
  clearTimeout(calmTimer);
  if (!visible || document.hidden) return freeze(false);
  const status = (state && state.status) || 'idle';
  const max = Math.max(5, Math.min(60, Number(config.fps) || 24));
  const fps = SLOW.has(status) && !body.classList.contains('nudge') ? Math.min(12, max) : max;
  pace(fps);
  if (config.calmPets && !ATTENTION.has(status) && status !== 'ended') {
    // let the change play out (nudge, wings settling), then hold still
    calmTimer = setTimeout(() => freeze(true), 1600);
  }
}
document.addEventListener('visibilitychange', updatePace);

let state = null;
let config = { sound: true, batColors: true, fps: 24, calmPets: false, theme: 'dark', opacity: 1, solidOnHover: true, solidWhenNeeded: true };
let prevStatus = null;
let prevPet = null;
let label = '';

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h;
}

// ------------------------------------------------------------- rendering --

function fmt(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, '0')}m`;
}

function tick() {
  if (!state || !visible) return;
  const now = Date.now();
  const since = now - (state.status_since || now);
  let text;
  switch (state.status) {
    case 'working': text = `working for ${fmt(since)}`; break;
    case 'compacting': text = `compacting for ${fmt(since)}`; break;
    case 'done': text = `finished ${fmt(since)} ago`; break;
    case 'idle': text = `idle for ${fmt(since)}`; break;
    case 'error': text = `stopped ${fmt(since)} ago`; break;
    case 'limit': text = `paused for ${fmt(since)}`; break;
    case 'ended': text = ''; break;
    default: text = `waiting on you for ${fmt(since)}`;
  }
  $('elapsed').textContent = text;

  // moods layered on top of the status
  const working = state.status === 'working';
  const stepFor = state.step_since ? now - state.step_since : 0;
  const longStep = working && stepFor > 90 * 1000;
  const struggling = working && (state.fail_streak || 0) >= 3;
  const quiet = now - (state.updated || now);
  body.classList.toggle('longstep', longStep);
  body.classList.toggle('struggling', struggling);

  const extra = [];
  if (struggling) extra.push(`${state.fail_streak} failures in a row`);
  if (longStep) extra.push(`this step: ${fmt(stepFor)}`);
  else if (working && quiet > 3 * 60 * 1000) extra.push(`quiet for ${fmt(quiet)}`);
  if (state.subagents > 0 && state.status !== 'ended') extra.push(`${state.subagents} helper${state.subagents > 1 ? 's' : ''} out`);
  $('extra').textContent = extra.join(' · ');
}

// Theme and opacity come from the menu (or your desktop's light/dark setting).
function applyLook() {
  body.classList.toggle('theme-light', config.theme === 'light');
  body.classList.toggle('solid-hover', config.solidOnHover !== false);
  body.classList.toggle('solid-attn', config.solidWhenNeeded !== false);
  const o = Number(config.opacity);
  body.style.setProperty('--pet-opacity', String(Number.isFinite(o) ? Math.max(0.2, Math.min(1, o)) : 1));
}

function render(payload) {
  if (payload.config) { config = payload.config; applyLook(); }
  if (payload.visible !== undefined) visible = payload.visible;
  body.classList.toggle('mini', !!payload.mini);
  if (!payload.state) return;

  state = payload.state;
  const status = state.status || 'idle';
  const pet = PETS.includes(payload.pet) ? payload.pet : 'bat';
  if (pet !== prevPet) {
    for (const p of PETS) body.classList.toggle(`pet-${p}`, p === pet);
  }

  if (status !== prevStatus || pet !== prevPet) {
    for (const c of [...body.classList]) if (c.startsWith('s-')) body.classList.remove(c);
    body.classList.add(`s-${status}`);
    body.classList.toggle('attn', ATTENTION.has(status));
    const options = (PET_LABELS[pet] && PET_LABELS[pet][status]) || LABELS[status] || [status];
    label = options[Math.floor(Math.random() * options.length)];
    if (prevStatus !== null && status !== prevStatus && !payload.initial) {
      nudge();
      chirp(status);
    }
    prevStatus = status;
    prevPet = pet;
  }
  if (payload.remind) { nudge(); chirp(status); }
  if (status === 'error') label = ERROR_LABELS[state.error_kind] || LABELS.error[0];

  const sid = String(state.session_id || '');
  const h = hashStr(payload.seed || sid); // a bat keeps its colour across /clear
  const colored = config.batColors !== false;
  body.style.setProperty('--tint', colored ? `${TINTS[h % TINTS.length]}deg` : '0deg');

  const helpers = Math.min(3, state.subagents || 0);
  body.classList.toggle('has-helpers', helpers > 0);
  for (const n of [1, 2, 3]) body.classList.toggle(`helpers-${n}`, helpers === n);

  $('label').textContent = label;
  $('detail').textContent = state.detail || '';
  // Header: the folder ("zsh"), then the session's own name (your /rename,
  // Claude Code's title, or your first message). A fresh session that has no
  // name yet just shows its folder.
  const agentKey = AGENT_NAMES[state.agent] ? state.agent : 'claude';
  const agentName = AGENT_NAMES[agentKey];
  const folder = state.project || agentKey;
  const name = state.title || folder;
  $('folder').textContent = folder;
  $('folder').title = state.cwd || '';
  $('name').hidden = !state.title;
  $('name').textContent = state.title || '';
  $('name').title = state.title || '';
  body.classList.toggle('named', !!state.title);
  $('agent').hidden = agentKey === 'claude';
  $('agent').textContent = agentName;
  $('agent').dataset.agent = agentKey;
  const mode = MODES[state.permission_mode];
  $('mode').hidden = !mode;
  $('mode').textContent = mode || '';
  $('branch').hidden = !state.branch;
  $('branch').textContent = state.branch || '';
  $('branch').title = state.branch || '';
  $('host').hidden = !state.remote;
  $('host').textContent = state.host || '';
  // skip the prompt when it's just the session name again
  const lastSaid = state.prompt && state.prompt !== state.title ? state.prompt : '';
  $('prompt').textContent = lastSaid ? `“${lastSaid}”` : '';
  $('foot').hidden = $('branch').hidden && !lastSaid;
  $('badge').textContent = BADGE[status] || '';
  card.title = [state.title ? `${folder} · ${state.title}` : folder, state.detail, state.remote ? `${state.host}:${state.cwd}` : state.cwd, `${agentName} session ${sid}`].filter(Boolean).join('\n');
  document.title = `${name} — ${label}`;
  tick();
  updatePace();
}

function nudge() {
  body.classList.remove('nudge');
  void body.offsetWidth; // restart the animation
  body.classList.add('nudge');
  setTimeout(() => body.classList.remove('nudge'), 650);
}

// ------------------------------------------------------------ bat squeaks --

let audio = null;
function chirp(status) {
  if (!config.sound) return;
  let notes;
  if (ATTENTION.has(status) && status !== 'error') notes = [[2600, 0], [3300, 0.1], [2600, 0.2]]; // squeak-squeak
  else if (status === 'done') notes = [[1320, 0], [1760, 0.12], [2350, 0.24]];                     // happy arpeggio
  else if (status === 'error') notes = [[900, 0], [640, 0.14]];                                     // sad boop
  else return;
  try {
    audio = audio || new AudioContext();
    const t0 = audio.currentTime + 0.02;
    for (const [f, dt] of notes) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t0 + dt);
      osc.frequency.exponentialRampToValueAtTime(f * 1.22, t0 + dt + 0.07);
      gain.gain.setValueAtTime(0.0001, t0 + dt);
      gain.gain.exponentialRampToValueAtTime(0.16, t0 + dt + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.1);
      osc.connect(gain).connect(audio.destination);
      osc.start(t0 + dt);
      osc.stop(t0 + dt + 0.12);
    }
  } catch (_) { /* no audio device — stay quiet */ }
}

// ------------------------------------------------- drag / click / resize --

let press = null;

card.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || e.target.closest('button, #grip')) return;
  press = { x: e.screenX, y: e.screenY, t: Date.now() };
  card.setPointerCapture(e.pointerId);
  api.dragStart();
});

card.addEventListener('pointerup', (e) => {
  if (!press) return;
  api.dragEnd();
  const moved = Math.hypot(e.screenX - press.x, e.screenY - press.y);
  const quick = Date.now() - press.t < 450;
  press = null;
  if (moved < 5 && quick) onClick();
});

card.addEventListener('lostpointercapture', () => {
  if (press) { press = null; api.dragEnd(); }
});

function onClick() {
  if (body.classList.contains('mini')) { api.toggleMini(); return; }
  body.classList.remove('hop');
  void body.offsetWidth;
  body.classList.add('hop');
  setTimeout(() => body.classList.remove('hop'), 600);
}

const grip = $('grip');
grip.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.stopPropagation();
  grip.setPointerCapture(e.pointerId);
  api.resizeStart();
});
grip.addEventListener('pointerup', () => api.resizeEnd());
grip.addEventListener('lostpointercapture', () => api.resizeEnd());

$('btn-mini').addEventListener('click', () => api.toggleMini());
$('btn-hide').addEventListener('click', () => api.hide());
window.addEventListener('contextmenu', (e) => { e.preventDefault(); api.contextMenu(); });

// Ctrl + scroll over a pet: fine-tune how see-through all pets are. While
// you're adjusting, hover doesn't force the pet solid, so you see the result.
let lastStep = 0;
let toastTimer = null;
window.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  const now = Date.now();
  if (!e.deltaY || now - lastStep < 70) return; // trackpads send a flood of tiny events
  lastStep = now;
  const dir = e.deltaY < 0 ? 1 : -1;
  const cur = Number(config.opacity) || 1;
  const next = Math.round(Math.max(0.2, Math.min(1, cur + dir * 0.05)) * 100) / 100;
  api.opacityStep(dir);
  body.classList.add('adjusting');
  const toast = $('toast');
  toast.textContent = `${Math.round(next * 100)}%`;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; body.classList.remove('adjusting'); }, 1100);
}, { passive: false });
window.addEventListener('blur', () => { if (press) { press = null; api.dragEnd(); } });

api.onUpdate(render);
setInterval(tick, 1000);
api.ready();
