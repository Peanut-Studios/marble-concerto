// Wiring: the loop, input, saving, and window.__pw for the smoke test.
// Rules live in logic.js, the board in scene.js, sound in audio.js, the panels in ui.js.
import { INSTRUMENT_ORDER, INSTRUMENTS } from './data.js';
import { Game, fmt } from './logic.js';
import { Scene } from './scene.js';
import { Sound } from './audio.js';
import { UI } from './ui.js';

const $ = (id) => document.getElementById(id);
const SAVE_KEY = 'marble-concerto.save';
const AUDIO_KEY = 'marble-concerto.audio';
const params = new URLSearchParams(location.search);
const speed = Math.max(0.1, Number(params.get('speed')) || 1);
const seed = params.has('seed') ? Number(params.get('seed')) : 1 + Math.floor(Math.random() * 1e9);

const state = { phase: 'title', modal: null, speed, ui: { tool: null, selected: null, hover: null }, away: null };

// ---------- save and load ----------
function readSave() {
  if (params.get('fresh') === '1') return null;
  try { return JSON.parse(localStorage.getItem(SAVE_KEY) || 'null'); } catch { return null; }
}
function writeSave() {
  if (state.phase !== 'play') return;
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(game.save())); } catch { /* storage full or blocked */ }
}
const saved = readSave();
let game = (saved && Game.load(saved)) || new Game(seed);
if (saved && game.movement === (saved.movement || 0) && saved.savedAt) {
  const secs = Math.max(0, (Date.now() - saved.savedAt) / 1000);
  const gain = game.applyOffline(secs);
  if (gain > 0) state.away = { gain, secs };
}
game.drain(); // nothing from loading needs a toast

// ---------- modules ----------
const scene = new Scene($('scene'), $('floaters'));
scene.ui = state.ui;
const sound = new Sound();
try {
  const a = JSON.parse(localStorage.getItem(AUDIO_KEY) || 'null');
  if (a) { sound.setVolume(a.volume ?? 0.7); sound.setMuted(!!a.muted); }
} catch { /* defaults */ }
const ui = new UI({ game: () => game, state, scene });

function syncAudioUi() {
  const v = Math.round((sound.volume ?? 0.7) * 100);
  $('volume').value = v; $('volume').style.setProperty('--v', `${v}%`);
  $('muteBtn').classList.toggle('muted', !!sound.muted || v === 0);
}
function saveAudio() { try { localStorage.setItem(AUDIO_KEY, JSON.stringify({ volume: sound.volume, muted: sound.muted })); } catch { /* ignore */ } }

// ---------- actions (shared by clicks, keys and __pw.act) ----------
function selectTool(kind) {
  if (kind && !game.unlocked(kind)) { ui.toast(`The <b>${INSTRUMENTS[kind].name}</b> unlocks in a later movement`, 'bad', 'locked', 1.5); return; }
  state.ui.tool = state.ui.tool === kind ? null : kind;
  if (state.ui.tool) state.ui.selected = null;
  ui.refresh();
}
function clickSlot(i) {
  const s = game.slots[i]; if (!s) return;
  if (s.inst) { state.ui.selected = i; state.ui.tool = null; }
  else if (state.ui.tool) {
    if (!game.place(i, state.ui.tool)) ui.toast(`Not enough Notes for a <b>${INSTRUMENTS[state.ui.tool].name}</b>`, 'bad', 'poor', 1.5);
  } else tapAt(s.x);
  ui.refresh();
}
function tapAt(x) {
  if (!game.tap(x)) ui.toast('All your tap marbles are rolling: wait for one to land', '', 'taps', 4);
}
function retune(delta) {
  const i = state.ui.selected; if (i == null) return;
  game.retune(i, delta); ui.refresh();
}
function encoreConfirm() {
  if (!game.canEncore()) return;
  const gained = game.encore();
  state.ui.tool = null; state.ui.selected = null;
  ui.showEncoreDone(gained);
  writeSave();
}
function act(a) {
  if (!a) return false;
  switch (a.type) {
    case 'tap': return game.tap(a.x);
    case 'place': return game.place(a.slot, a.kind);
    case 'retune': return game.retune(a.slot, a.delta);
    case 'upgrade': return game.buyUpgrade(a.key);
    case 'encore': return game.encore();
    case 'perk': return game.buyPerk(a.key);
    case 'autotune': return game.setAutoTune(a.on);
    case 'sell': return game.sell(a.slot);
    default: return false;
  }
}

function start() {
  sound.unlock();
  state.phase = 'play';
  ui.closeModal();
  if (state.away) { ui.showAway(state.away.gain, state.away.secs); state.away = null; } else ui.banner(game.def.name, game.def.venue);
  ui.refresh();
}

// ---------- input ----------
document.addEventListener('click', (ev) => {
  const t = ev.target.closest('[data-act],[data-inst],[data-slot],[data-up],[data-perk],[data-degree]');
  if (!t) return;
  const d = t.dataset;
  if (d.inst) return selectTool(d.inst);
  if (d.slot !== undefined) return clickSlot(Number(d.slot));
  if (d.up) { game.buyUpgrade(d.up); return ui.refresh(); }
  if (d.perk) { if (game.buyPerk(d.perk)) { ui.refresh(); ui.markBought(d.perk); writeSave(); } return; }
  if (d.degree !== undefined) { if (state.ui.selected != null) game.setDegree(state.ui.selected, Number(d.degree)); return ui.refresh(); }
  switch (d.act) {
    case 'start': return start();
    case 'reset':
      if (t.dataset.armed) { localStorage.removeItem(SAVE_KEY); location.reload(); }
      else { t.dataset.armed = '1'; t.textContent = 'Erase the save and start over? Click again'; }
      return;
    case 'tap': {
      if (state.phase !== 'play') return;
      const r = $('scene').getBoundingClientRect();
      const w = scene.toWorld(ev.clientX - r.left, ev.clientY - r.top);
      if (w.x >= 0 && w.x <= 360 && w.y >= 0 && w.y <= 560) tapAt(w.x);
      return;
    }
    case 'tune-up': return retune(1);
    case 'tune-down': return retune(-1);
    case 'sell': { const i = state.ui.selected; if (i != null && game.sell(i)) { state.ui.selected = null; ui.refresh(); } return; }
    case 'encore': return game.canEncore() && ui.showEncore();
    case 'encore-confirm': return encoreConfirm();
    case 'perks': return ui.showPerks();
    case 'close': ui.closeModal(); return ui.refresh();
    case 'mute': sound.unlock(); sound.setMuted(!sound.muted); syncAudioUi(); return saveAudio();
    case 'autotune': game.setAutoTune(!game.autoTune); return ui.refresh();
    default:
  }
});
$('volume').addEventListener('input', (ev) => {
  sound.unlock();
  sound.setVolume(Number(ev.target.value) / 100);
  if (sound.muted && ev.target.value > 0) sound.setMuted(false);
  syncAudioUi(); saveAudio();
});
$('slotLayer').addEventListener('mouseover', (ev) => { const b = ev.target.closest('[data-slot]'); state.ui.hover = b ? Number(b.dataset.slot) : null; });
$('slotLayer').addEventListener('mouseout', (ev) => { if (!ev.relatedTarget?.closest?.('[data-slot]')) state.ui.hover = null; });
document.addEventListener('keydown', (ev) => {
  if (ev.target.tagName === 'INPUT' || ev.metaKey || ev.ctrlKey || ev.altKey) return;
  if (state.modal === 'title') { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); start(); } return; }
  const n = Number(ev.key);
  if (n >= 1 && n <= INSTRUMENT_ORDER.length) return selectTool(INSTRUMENT_ORDER[n - 1]);
  if (ev.key === 'Escape') { if (state.modal) ui.closeModal(); else { state.ui.tool = null; state.ui.selected = null; } return ui.refresh(); }
  if (ev.key === 'm' || ev.key === 'M') { sound.unlock(); sound.setMuted(!sound.muted); syncAudioUi(); return saveAudio(); }
  if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') { if (state.ui.selected != null) { ev.preventDefault(); retune(ev.key === 'ArrowUp' ? 1 : -1); } }
});

// ---------- layout ----------
function fit() {
  const r = $('stageWrap').getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return;
  scene.resize(r.width, r.height, Math.min(window.devicePixelRatio || 1, 3));
  ui.layoutSlots();
}
new ResizeObserver(fit).observe($('stageWrap'));
window.addEventListener('resize', fit);

// ---------- loop ----------
function advance(sec) {
  while (sec > 1e-6) { const c = Math.min(sec, 0.25); game.step(c); sec -= c; }
}
// After the tab was hidden (rAF stops), replay up to a minute quickly without events; the rest counts as offline.
function catchUp(realSec) {
  const sim = realSec * speed; const live = Math.min(sim, 60);
  const wasGoal = game.goalReached;
  game.recording = false; advance(live); game.recording = true;
  const gain = sim > live ? game.applyOffline(sim - live) : 0;
  game.drain();
  if (!wasGoal && game.goalReached) ui.toast('<b>Goal reached!</b> The Encore is open', 'gold', 'goal', 0);
  if (gain > 0) ui.toast(`While you were away the machine played on: <b>+${fmt(gain)}</b> Notes`, 'gold');
}

let last = performance.now(); let lastUi = 0; let lastSave = performance.now();
function frame(now) {
  let dt = (now - last) / 1000; last = now;
  if (dt > 0.5) { if (state.phase === 'play') catchUp(dt); dt = 0; }
  if (state.phase === 'play') advance(dt * speed);
  const ev = game.drain();
  scene.handle(ev); sound.handle(ev, game); ui.handle(ev);
  scene.update(dt * Math.min(speed, 3));
  scene.draw(game);
  if (now - lastUi > 110) { lastUi = now; ui.refresh(); }
  if (now - lastSave > 10000) { lastSave = now; writeSave(); }
  requestAnimationFrame(frame);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) writeSave(); });
window.addEventListener('pagehide', writeSave);

// ---------- boot ----------
await document.fonts.ready;
syncAudioUi();
fit();
ui.refresh();
ui.showTitle(saved && Game.load(saved) ? saved : null);
requestAnimationFrame(frame);

// Hooks for the browser smoke test (tests/smoke.mjs). Keep these.
window.__pw = { state, game: () => game, act, scene, sound, ui, save: writeSave };
document.body.dataset.ready = '1';
