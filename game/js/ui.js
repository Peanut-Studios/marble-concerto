// The page around the board: palette, tuner, now playing, upgrades, Encore, modals, tooltips, toasts.
// Builds its DOM once and refreshes only text and classes that changed (main.js calls refresh() at ~9 Hz).
import { INSTRUMENTS, INSTRUMENT_ORDER, UPGRADES, PERKS, MOVEMENTS, SCALES, NOTE_NAMES, DEGREES, BEATS_PER_BAR, SCORE } from './data.js';
import { fmt, movementDef, movementGoal, chordTones } from './logic.js';

const $ = (id) => document.getElementById(id);
const INK = '#26160a';
const NOTE = '<svg class="ico"><use href="#iNote"/></svg>';
const STAR = '<svg class="ico"><use href="#iStar"/></svg>';

// ---------- drawn instrument icons (viewBox 48x48, paint from the shared <defs> in index.html) ----------
export const ICONS = {
  bell: `<svg viewBox="0 0 48 48"><path d="M24 4.5a3 3 0 0 1 3 3V10h-6V7.5a3 3 0 0 1 3-3z" fill="url(#gBrass)" stroke="${INK}"/>
    <path d="M24 9.5c-8 0-10.5 7-10.5 15 0 5-2 8.5-5 10.6V38h31v-2.9c-3-2.1-5-5.6-5-10.6 0-8-2.5-15-10.5-15z" fill="url(#gBrass)" stroke="${INK}" stroke-width="1.2"/>
    <path d="M17.6 21c.4-4.6 2.4-7.4 5.2-8.2" stroke="#fff6d8" stroke-width="1.6" fill="none" opacity=".75" stroke-linecap="round"/>
    <path d="M8.5 35.2h31" stroke="${INK}" stroke-width=".8" opacity=".5"/>
    <circle cx="24" cy="41.6" r="3.2" fill="url(#gBrass)" stroke="${INK}"/></svg>`,
  marimba: `<svg viewBox="0 0 48 48"><g transform="rotate(-14 24 24)" stroke="${INK}" stroke-width="1.1">
    <rect x="5" y="10" width="38" height="7.5" rx="3.7" fill="url(#gWood)"/><rect x="8.5" y="20.5" width="31" height="7.5" rx="3.7" fill="url(#gWood)"/><rect x="12" y="31" width="24" height="7.5" rx="3.7" fill="url(#gWood)"/>
    <g fill="url(#gBrass)" stroke-width=".6"><circle cx="10" cy="13.7" r="1.5"/><circle cx="38" cy="13.7" r="1.5"/><circle cx="13" cy="24.2" r="1.5"/><circle cx="35" cy="24.2" r="1.5"/><circle cx="16" cy="34.7" r="1.5"/><circle cx="32" cy="34.7" r="1.5"/></g></g>
    <path d="M31 45 L43 31" stroke="var(--brass-dk)" stroke-width="2" stroke-linecap="round"/><circle cx="43.4" cy="30.4" r="3.6" fill="url(#gIvory)" stroke="${INK}"/></svg>`,
  harp: `<svg viewBox="0 0 48 48"><g stroke="var(--ivory)" stroke-width=".8" opacity=".9">
    <path d="M15 8.2V41M19 8.6V37.3M23 9.6V32.6M27 10.6V28M31 11.5V23.3M35 12.4V18.8"/></g>
    <path d="M12.5 42.5 L16.5 43.5 L40.5 16 L37 13 Z" fill="url(#gWood)" stroke="${INK}" stroke-width="1.1"/>
    <path d="M10.5 9 C18 3.5 26 15 38.5 12" fill="none" stroke="url(#gBrass)" stroke-width="4" stroke-linecap="round"/>
    <path d="M10.5 9 C18 3.5 26 15 38.5 12" fill="none" stroke="${INK}" stroke-width=".6" opacity=".6"/>
    <rect x="8.5" y="8" width="4.2" height="36" rx="1.4" fill="url(#gBrassH)" stroke="${INK}" stroke-width="1"/>
    <rect x="6.5" y="42" width="12" height="3" rx="1" fill="url(#gBrass)" stroke="${INK}" stroke-width=".8"/>
    <circle cx="10.6" cy="7.6" r="2.6" fill="url(#gBrass)" stroke="${INK}" stroke-width=".8"/></svg>`,
  drum: `<svg viewBox="0 0 48 48"><path d="M14 36 L10 45.5 M34 36 L38 45.5 M24 39 V45.5" stroke="var(--brass-dk)" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M7 21 C7 34 15 40.5 24 40.5 C33 40.5 41 34 41 21 Z" fill="url(#gGong)" stroke="${INK}" stroke-width="1.2"/>
    <path d="M11 23v5M18 24.5v6M30 24.5v6M37 23v5" stroke="${INK}" stroke-width="1.1" opacity=".55"/>
    <ellipse cx="24" cy="21" rx="17" ry="5" fill="url(#gIvory)" stroke="${INK}" stroke-width="1.2"/>
    <path d="M8.5 3.5 L21 16 M39.5 3.5 L27 16" stroke="var(--brass-dk)" stroke-width="1.8" stroke-linecap="round"/>
    <circle cx="8" cy="3.8" r="3" fill="url(#gIvory)" stroke="${INK}" stroke-width=".8"/><circle cx="40" cy="3.8" r="3" fill="url(#gIvory)" stroke="${INK}" stroke-width=".8"/></svg>`,
  gong: `<svg viewBox="0 0 48 48"><path d="M8 45V9M40 45V9" stroke="url(#gWood)" stroke-width="3.4"/><path d="M8 45V9M40 45V9" stroke="${INK}" stroke-width=".6" opacity=".6"/>
    <path d="M4.5 8.5H43.5" stroke="url(#gWood)" stroke-width="4" stroke-linecap="round"/>
    <rect x="3" y="5.5" width="4" height="6" fill="url(#gBrass)" stroke="${INK}" stroke-width=".7"/><rect x="41" y="5.5" width="4" height="6" fill="url(#gBrass)" stroke="${INK}" stroke-width=".7"/>
    <path d="M17.5 10.5 L19.5 16 M30.5 10.5 L28.5 16" stroke="var(--brass)" stroke-width="1"/>
    <circle cx="24" cy="28" r="13.5" fill="url(#gGong)" stroke="${INK}" stroke-width="1.2"/>
    <circle cx="24" cy="28" r="9.6" fill="none" stroke="var(--brass-dk)" stroke-width=".9" opacity=".8"/>
    <circle cx="24" cy="28" r="4" fill="url(#gBrass)" stroke="${INK}" stroke-width=".8"/>
    <path d="M15.5 22.5 a11 11 0 0 1 6 -5" stroke="#fff6d8" stroke-width="1.4" fill="none" opacity=".7" stroke-linecap="round"/></svg>`,
};
const FORK = `<svg viewBox="0 0 48 48" class="big-ico"><path d="M17 4 V22 a7 7 0 0 0 14 0 V4" fill="none" stroke="url(#gBrassH)" stroke-width="4.5" stroke-linecap="round"/>
  <path d="M24 29 V42" stroke="url(#gBrassH)" stroke-width="4.5" stroke-linecap="round"/><circle cx="24" cy="43.5" r="3" fill="url(#gBrass)"/>
  <path d="M37 10 q4 4 0 8 M41 7 q7 7 0 14" stroke="var(--brass)" stroke-width="1.4" fill="none" opacity=".6" stroke-linecap="round"/></svg>`;
const LOGO = `<svg class="logo" viewBox="0 0 120 82" aria-hidden="true">
  <g stroke="var(--brass)" stroke-width="1.1" opacity=".85">${Array.from({ length: 13 }, (_, i) => { const a = Math.PI - (i * Math.PI) / 12; return `<path d="M${60 + Math.cos(a) * 20} ${66 - Math.sin(a) * 20} L${(60 + Math.cos(a) * 56).toFixed(1)} ${(66 - Math.sin(a) * 56).toFixed(1)}"/>`; }).join('')}</g>
  <path d="M6 66 A54 54 0 0 1 114 66" fill="none" stroke="var(--brass)" stroke-width="1.6"/><path d="M14 66 A46 46 0 0 1 106 66" fill="none" stroke="var(--brass)" stroke-width=".7" opacity=".6"/>
  <path d="M2 66 H118 M10 70 H110 M22 74 H98" stroke="var(--brass)" stroke-width="1.2"/>
  <circle cx="60" cy="52" r="14" fill="url(#gMarble)" stroke="var(--brass-dk)" stroke-width=".8"/>
  <path d="M51 46 a10 10 0 0 1 8 -6" stroke="#fff" stroke-width="2" fill="none" opacity=".8" stroke-linecap="round"/></svg>`;

// ---------- music helpers ----------
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
export function chordInfo(m, idx) {
  const mv = movementDef(m); const sc = SCALES[mv.scale];
  const root = mv.chords[idx % mv.chords.length];
  const semi = (d) => sc[d % 7] + 12 * Math.floor(d / 7);
  const third = semi(root + 2) - semi(root); const fifth = semi(root + 4) - semi(root);
  const quality = third === 4 ? 'maj' : fifth === 6 ? 'dim' : 'min';
  const numeral = quality === 'maj' ? ROMAN[root % 7] : ROMAN[root % 7].toLowerCase() + (quality === 'dim' ? '°' : '');
  const name = NOTE_NAMES[(mv.key + sc[root % 7]) % 12] + (quality === 'maj' ? '' : quality === 'dim' ? '°' : 'm');
  return { numeral, name };
}
export function noteName(midi) { return { n: NOTE_NAMES[midi % 12], o: Math.floor(midi / 12) - 1 }; }
export function fmtTime(sec) {
  const s = Math.floor(sec); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
}
const unlockOf = (m) => INSTRUMENT_ORDER.find((k) => INSTRUMENTS[k].unlock === m);
const upgradeHidden = (g, key) => UPGRADES[key].kind === 'polish' && !g.unlocked(UPGRADES[key].inst);
const upgradeMaxed = (g, key) => g.upgrades[key] >= UPGRADES[key].max;

function setText(el, v) { if (el._v !== v) { el._v = v; el.textContent = v; } }
function setHTML(el, v) { if (el._h !== v) { el._h = v; el.innerHTML = v; } }
function setClass(el, cls, on) { if (el.classList.contains(cls) !== !!on) el.classList.toggle(cls, !!on); }
function setTip(el, v) { if (el.dataset.tip !== v) el.dataset.tip = v; }
function bump(el) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }

export class UI {
  // ctx: { game: () => Game, state, scene }
  constructor(ctx) {
    this.ctx = ctx;
    this.cache = {};
    this.lastToast = {};
    this.streak = 0; this.chordThisBeat = false;
    this.themeOf = -1;
    this.buildPalette();
    this.buildSlots();
    this.setupTooltips();
  }
  get g() { return this.ctx.game(); }
  get st() { return this.ctx.state; }

  // ---------- build once ----------
  buildPalette() {
    $('palette').innerHTML = INSTRUMENT_ORDER.map((k, i) => `<button class="inst" data-inst="${k}">
      <span class="medal">${ICONS[k]}</span>
      <span class="info"><span class="nm">${INSTRUMENTS[k].name} <span class="own" data-own></span></span><span class="sub" data-sub></span></span>
      <span class="price" data-price></span><kbd>${i + 1}</kbd></button>`).join('');
    this.instEls = Object.fromEntries(INSTRUMENT_ORDER.map((k) => {
      const el = document.querySelector(`[data-inst="${k}"]`);
      return [k, { el, own: el.querySelector('[data-own]'), sub: el.querySelector('[data-sub]'), price: el.querySelector('[data-price]') }];
    }));
  }
  buildSlots() {
    const n = this.g.slots.length;
    $('slotLayer').innerHTML = Array.from({ length: n }, (_, i) => `<button class="slot" data-slot="${i}" aria-label="slot ${i}"></button>`).join('');
    this.slotEls = [...document.querySelectorAll('[data-slot]')];
  }
  layoutSlots() {
    const { scale, ox, oy } = this.ctx.scene.view;
    const size = Math.max(24, 42 * scale);
    this.g.slots.forEach((s, i) => {
      const b = this.slotEls[i]; if (!b) return;
      b.style.left = `${ox + s.x * scale}px`; b.style.top = `${oy + s.y * scale}px`;
      b.style.width = b.style.height = `${size}px`;
    });
  }
  buildChords() {
    const g = this.g;
    $('chords').innerHTML = g.def.chords.map((_, i) => { const c = chordInfo(g.movement, i); return `<div class="chord" data-chord="${i}"><b>${c.numeral}</b><small>${c.name}</small><i class="prog"></i></div>`; }).join('');
    this.chordEls = [...document.querySelectorAll('[data-chord]')];
    const mv = g.def;
    setText($('npKey'), `${NOTE_NAMES[mv.key % 12]} ${mv.scale}`);
    setText($('npBpm'), `${mv.bpm} bpm`);
    this.showBeat(g.beat, g.chordIdx);
  }

  applyTheme() {
    const g = this.g; const t = g.def.theme; const r = document.documentElement.style;
    const map = { '--bg0': t.bg[0], '--bg1': t.bg[1], '--bg2': t.bg[2], '--wood': t.wood, '--wood-dk': t.wood2, '--brass': t.brass, '--brass-dk': t.brass2, '--ivory': t.ivory, '--accent': t.accent, '--glow': t.glow };
    for (const [k, v] of Object.entries(map)) if (v) r.setProperty(k, v);
    setText($('mvName'), g.movement > 3 ? `${g.def.name} · Encore ${g.movement - 3}` : g.def.name);
    setText($('mvVenue'), g.def.venue);
    this.buildChords();
    this.themeOf = g.movement;
    this.cache.tuner = null; this.cache.ups = null;
  }

  showBeat(beat, chordIdx) {
    const inBar = beat % BEATS_PER_BAR;
    const dots = $('beats').children;
    for (let i = 0; i < dots.length; i++) { setClass(dots[i], 'on', i <= inBar); setClass(dots[i], 'down', i === 0); }
    (this.chordEls || []).forEach((el, i) => {
      setClass(el, 'now', i === chordIdx);
      el.lastChild.style.width = i === chordIdx ? `${((inBar + 1) / BEATS_PER_BAR) * 100}%` : '0';
    });
  }

  // ---------- refresh (called ~9 times a second) ----------
  refresh() {
    const g = this.g; const st = this.st; const c = this.cache;
    if (this.themeOf !== g.movement) this.applyTheme();
    setText($('notes'), fmt(g.notes));
    setText($('rate'), `${fmt(g.rate)} / s`);
    setText($('applause'), fmt(g.applause));
    if (c.applause !== undefined && g.applause > c.applause) bump($('applause'));
    c.applause = g.applause;
    // goal bars
    const p = Math.min(1, g.movementNotes / g.goal);
    const pct = `${(p * 100).toFixed(1)}%`;
    $('goalFill').style.width = pct; $('encFill').style.width = pct;
    setText($('goalText'), g.goalReached ? `Encore ready · ${fmt(g.movementNotes)}` : `${fmt(g.movementNotes)} / ${fmt(g.goal)}`);
    setText($('encText'), g.goalReached ? 'Goal reached' : `${Math.floor(p * 100)}%`);
    setClass($('goalFill').parentNode, 'full', g.goalReached); setClass($('encFill').parentNode, 'full', g.goalReached);
    const canEnc = g.canEncore();
    $('encoreBtn').disabled = !canEnc;
    setClass($('encoreCard'), 'ready', canEnc);
    setHTML($('encNote'), canEnc
      ? `Take a bow now for <em>+${fmt(g.applauseFor())}</em> Applause. More Notes this movement, more Applause.`
      : `Earn <em>${fmt(g.goal - g.movementNotes)}</em> more Notes in this movement to open the Encore.`);
    // resonance + autotune
    setText($('reso'), g.resonance > 0 ? `Gong resonance · every hit x${SCORE.resonance} · ${g.resonance} beats` : '');
    const at = $('autotune'); at.hidden = !(g.perks.autotune > 0); setClass(at, 'on', g.autoTune);
    this.refreshPalette();
    this.refreshUpgrades();
    this.refreshTuner();
    this.refreshHint();
    $('tapLayer').classList.toggle('tooling', !!st.ui.tool);
    if (st.modal === 'encore' || st.modal === 'perks' || st.modal === 'done') this.refreshPerks();
    if (st.modal === 'encore') { const el = $('encGain'); if (el) setText(el, `+${fmt(g.applauseFor())}`); }
  }

  refreshPalette() {
    const g = this.g; const tool = this.st.ui.tool;
    for (const k of INSTRUMENT_ORDER) {
      const e = this.instEls[k]; const inst = INSTRUMENTS[k];
      const open = g.unlocked(k); const cost = g.instCost(k); const n = g.countOf(k);
      const val = g.instValue ? g.instValue(k) : inst.value;
      setClass(e.el, 'locked', !open); setClass(e.el, 'on', tool === k);
      setClass(e.el, 'poor', open && g.notes < cost); setClass(e.el, 'can', open && g.notes >= cost);
      if (e.n !== undefined && n > e.n) bump(e.own);
      e.n = n;
      setText(e.own, open && n ? `×${n}` : '');
      if (open) {
        setHTML(e.sub, `<em>${fmt(val)}</em> per hit${inst.pitched ? '' : ' · percussion'}`);
        setHTML(e.price, `${NOTE}${fmt(cost)}`);
        setTip(e.el, `<h4>${inst.name}</h4>${inst.tip}<span class="t-dim">Pays ${fmt(val)} per hit${inst.pitched ? `, x${g.harmonyMult()} in the chord` : ''}. Next one costs ${fmt(cost)} Notes.</span>`);
      } else {
        const mv = MOVEMENTS[inst.unlock];
        setHTML(e.sub, `Unlocks in ${mv.name}`);
        setHTML(e.price, '<svg class="ico"><use href="#iLock"/></svg>');
        setTip(e.el, `<h4>${inst.name}</h4>${inst.tip}<span class="t-dim">Unlocks in ${mv.name}, ${mv.venue}.</span>`);
      }
    }
  }

  refreshUpgrades() {
    const g = this.g; const box = $('upgrades');
    const keys = Object.keys(UPGRADES).filter((k) => !upgradeHidden(g, k));
    const sig = `${g.movement}|${keys.join(',')}`;
    if (this.cache.ups !== sig) {
      const fresh = this.cache.ups ? keys.filter((k) => !this.upEls?.[k]) : [];
      box.innerHTML = keys.map((k) => `<button class="up${fresh.includes(k) ? ' fresh' : ''}" data-up="${k}"><span class="nm">${UPGRADES[k].name}</span><span class="lv"></span><span class="cost"></span></button>`).join('');
      this.upEls = Object.fromEntries(keys.map((k) => { const el = box.querySelector(`[data-up="${k}"]`); return [k, { el, lv: el.querySelector('.lv'), cost: el.querySelector('.cost') }]; }));
      this.cache.ups = sig;
    }
    for (const k of keys) {
      const u = UPGRADES[k]; const e = this.upEls[k]; const lv = g.upgrades[k];
      const max = upgradeMaxed(g, k); const cost = g.upgradeCost(k); const can = !max && g.notes >= cost;
      e.el.disabled = !can; setClass(e.el, 'can', can); setClass(e.el, 'max', max);
      if (e.lvl !== undefined && lv > e.lvl) bump(e.lv);
      e.lvl = lv;
      setHTML(e.lv, u.max <= 8 ? `<span class="pipbar">${Array.from({ length: u.max }, (_, i) => `<i class="${i < lv ? 'f' : ''}"></i>`).join('')}</span>` : `Lv ${lv} / ${u.max}`);
      setHTML(e.cost, max ? 'MAX' : `${NOTE}${fmt(cost)}`);
      setTip(e.el, `<h4>${u.name}</h4>${u.tip}<span class="t-dim">${max ? 'Fully upgraded.' : `Level ${lv} → ${lv + 1} for ${fmt(cost)} Notes.`} Resets at the Encore.</span>`);
    }
  }

  refreshTuner() {
    const g = this.g; const ui = this.st.ui; const el = $('tuner');
    let s = ui.selected != null ? g.slots[ui.selected] : null;
    if (s && !s.inst) { ui.selected = null; s = null; }
    const sig = s ? `s${s.i}|${s.inst}|${s.degree}|${g.chordIdx}|${g.movement}|${g.sellValue(s.i)}` : `t${ui.tool}|${ui.tool ? g.notes >= g.instCost(ui.tool) : ''}|${g.movement}`;
    if (this.cache.tuner === sig) return;
    this.cache.tuner = sig;
    if (!s) {
      const tool = ui.tool && INSTRUMENTS[ui.tool];
      el.innerHTML = `<div class="ph"><span>Tuner</span></div><div class="tuner-empty"><div>${tool ? `<span class="medal" style="display:inline-grid;width:58px;height:58px;margin-bottom:8px">${ICONS[ui.tool]}</span>` : FORK}
        ${tool ? `<div>Placing a <em>${tool.name}</em>.<br>Click an empty brass pin on the board.<br><span style="color:var(--dimmer)">Esc to put it down.</span></div>`
    : `<div>Click an instrument on the board to tune it.<br>Notes in the lit chord pay <em>x${g.harmonyMult()}</em>.<br>Sound all three for a <em>Full Chord</em>.</div>`}</div></div>`;
      return;
    }
    const inst = INSTRUMENTS[s.inst];
    const head = `<div class="ph"><span>Tuner</span></div>`;
    if (!inst.pitched) {
      el.innerHTML = `${head}<div class="tu-head"><span class="medal inst-medal">${ICONS[s.inst]}</span><div><div class="tu-name">${inst.name}</div><div class="tu-state in">Percussion · always in harmony</div></div></div>
        <div class="perc">${inst.tip}</div>
        <div class="tu-row"><button class="btn sell" data-act="sell" data-tip="Sell it back for half its price.">Sell <span class="num">+${fmt(g.sellValue(s.i))}</span></button></div>
        <div class="tu-hint">Esc to deselect</div>`;
      return;
    }
    const tones = g.chord; const m = g.movement; const prog = g.def.chords.map((_, i) => chordTones(m, i));
    const midi = g.midi(s.degree); const nn = noteName(midi); const inChord = tones.includes(s.degree % 7);
    const keys = Array.from({ length: DEGREES }, (_, d) => {
      const pc = d % 7; const k = noteName(g.midi(d));
      const pips = prog.map((t, i) => `<i class="${t.includes(pc) ? `t${i === g.chordIdx ? ' now' : ''}` : ''}"></i>`).join('');
      const inChords = prog.map((t, i) => (t.includes(pc) ? chordInfo(m, i).numeral : null)).filter(Boolean);
      return `<button class="key${tones.includes(pc) ? ' tone' : ''}${d === s.degree ? ' sel' : ''}${d === 7 ? ' octave' : ''}" data-degree="${d}"
        data-tip="<h4>${k.n}${k.o}</h4>${inChords.length ? `In chord${inChords.length > 1 ? 's' : ''} <em>${inChords.join(' · ')}</em>` : 'Not in this progression'}"><span class="pips">${pips}</span>${k.n}</button>`;
    }).join('');
    el.innerHTML = `${head}<div class="tu-head"><span class="medal inst-medal">${ICONS[s.inst]}</span><div><div class="tu-name">${inst.name}</div>
      <div class="tu-state ${inChord ? 'in' : 'out'}">${inChord ? `In the chord · x${g.harmonyMult()}` : 'Off the chord · x1'}</div></div>
      <div class="tu-note">${nn.n}<sub>${nn.o}</sub></div></div>
      <div class="keys">${keys}</div>
      <div class="legend"><span><i class="lg-tone"></i>this chord</span><span><i class="lg-now"></i>now</span><span><i class="lg-prog"></i>other chords</span></div>
      <div class="tu-row"><button class="btn" data-act="tune-down" data-tip="One scale step down (↓)">▼ Lower</button><button class="btn" data-act="tune-up" data-tip="One scale step up (↑)">▲ Higher</button>
      <button class="btn ghost sell" data-act="sell" data-tip="Sell it back for half its price. Arrows ↑ ↓ retune, Esc deselects.">Sell <span class="num">+${fmt(g.sellValue(s.i))}</span></button></div>`;
  }

  refreshHint() {
    const g = this.g; const st = this.st; const ui = st.ui; let h = '';
    if (st.phase === 'play') {
      if (ui.tool) {
        const cost = g.instCost(ui.tool); const nm = INSTRUMENTS[ui.tool].name;
        h = g.notes >= cost ? `Click an empty pin to place a <em>${nm}</em> for ${fmt(cost)} Notes` : `A ${nm} costs <em>${fmt(cost)}</em> Notes`;
      } else if (g.movement === 0 && g.stats.taps < 6) h = 'Click the board to drop a marble';
    }
    setHTML($('stageHint'), h);
  }

  // ---------- events ----------
  handle(events) {
    const g = this.g;
    for (const e of events) {
      switch (e.type) {
        case 'beat':
          if (!this.chordThisBeat) this.streak = 0;
          this.chordThisBeat = false;
          this.showBeat(e.beat, e.chordIdx);
          if (e.downbeat) this.cache.tuner = null;
          break;
        case 'chord':
          this.streak += 1; this.chordThisBeat = true;
          if (g.stats.chords === 1) this.toast(`<b>Full Chord!</b> all three tones in one beat: the beat pays x${g.chordMult()}`, 'gold', 'chord', 0);
          else if (this.streak >= 4 && (this.streak & (this.streak - 1)) === 0) this.toast(`<b>${this.streak} Full Chords</b> in a row · +${fmt(e.total)}`, 'gold', 'chord', 12);
          if (e.value > g.rate * 2) bump($('notes'));
          break;
        case 'goal': this.toast(`<b>Goal reached!</b> The Encore is open`, 'gold', 'goal', 0); break;
        case 'drop': if (e.gold) this.toast(`${STAR}<b>A golden marble!</b> every hit pays x5`, 'gold', 'golden', 25); break;
        case 'autotune': this.cache.tuner = null; break;
        case 'retune': case 'place': case 'sell': this.cache.tuner = null; break;
        case 'encore': this.onEncore(e); break;
        default: break;
      }
    }
  }
  onEncore(e) {
    const mv = movementDef(e.movement);
    this.applyTheme();
    this.banner(mv.name, mv.venue);
    const k = unlockOf(e.movement);
    if (k) this.toast(`${ICONS[k]}<b>New instrument: ${INSTRUMENTS[k].name}</b> ${INSTRUMENTS[k].tip.split('.')[0]}.`, 'gold', 'unlock', 0);
    this.st.ui.tool = null; this.st.ui.selected = null;
    if (e.finale) this.showOvation();
  }

  // ---------- toasts, banner ----------
  toast(html, cls = '', key = null, throttle = 0) {
    const now = performance.now() / 1000;
    if (key && throttle && this.lastToast[key] && now - this.lastToast[key] < throttle) return;
    if (key) this.lastToast[key] = now;
    const box = $('toasts');
    while (box.children.length >= 3) box.firstChild.remove();
    const t = document.createElement('div');
    t.className = `toast ${cls}`; t.innerHTML = html;
    box.appendChild(t);
    setTimeout(() => t.remove(), 3400);
  }
  banner(title, sub = '') {
    const el = $('banner');
    el.innerHTML = `${title}${sub ? `<small>${sub}</small>` : ''}`;
    el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  }

  // ---------- tooltips: any [data-tip] (HTML allowed); slot buttons describe their instrument ----------
  setupTooltips() {
    const tip = $('tip');
    const place = (ev) => {
      tip.style.left = `${Math.max(8, Math.min(window.innerWidth - tip.offsetWidth - 8, ev.clientX + 14))}px`;
      const below = ev.clientY + 18;
      tip.style.top = `${below + tip.offsetHeight > window.innerHeight - 8 ? ev.clientY - tip.offsetHeight - 12 : below}px`;
    };
    document.addEventListener('mousemove', (ev) => {
      const el = ev.target.closest?.('[data-tip],[data-slot]');
      const html = !el ? '' : el.dataset.slot !== undefined ? this.slotTip(Number(el.dataset.slot)) : el.dataset.tip;
      if (!html) { tip.classList.remove('on'); this.tipEl = null; return; }
      if (this.tipEl !== el || tip._h !== html) { tip.innerHTML = html; tip._h = html; this.tipEl = el; }
      tip.classList.add('on');
      place(ev);
    });
    document.addEventListener('mouseleave', () => tip.classList.remove('on'));
    document.addEventListener('mousedown', () => tip.classList.remove('on'));
  }
  slotTip(i) {
    const g = this.g; const s = g.slots[i]; if (!s) return '';
    if (!s.inst) return this.st.ui.tool ? '' : '';
    const inst = INSTRUMENTS[s.inst];
    if (!inst.pitched) return `<h4>${inst.name}</h4>Percussion: always in harmony.<span class="t-dim">Click to select.</span>`;
    const nn = noteName(g.midi(s.degree)); const inC = g.chord.includes(s.degree % 7);
    return `<h4>${inst.name} · ${nn.n}${nn.o}</h4>${inC ? '<em>In the chord</em>' : 'Out of the chord'}<span class="t-dim">Click to tune.</span>`;
  }

  // ---------- modals ----------
  modal(kind, html, cls = '') {
    this.st.modal = kind;
    const card = $('modalCard');
    card.className = `modal-card ${cls}`;
    card.innerHTML = html;
    $('modal').classList.add('on');
    $('tip').classList.remove('on');
  }
  closeModal() { this.st.modal = null; $('modal').classList.remove('on'); }

  showTitle(save) {
    const cont = save ? `<div class="save-line">${movementDef(save.movement || 0).name} · ${movementDef(save.movement || 0).venue} · ${fmt(save.lifetimeNotes || 0)} lifetime Notes</div>` : '';
    this.modal('title', `${LOGO}<div class="kicker">an idle machine in four movements</div><h1>Marble Concerto</h1>
      <div class="title-inst">${INSTRUMENT_ORDER.map((k) => ICONS[k]).join('')}</div>
      <p>Marbles tumble through a pegboard of bells, marimbas, harps, drums and gongs. Every hit is a note and every note pays. Tune the board to the chords and the machine earns more <em>and</em> sounds better.</p>
      <div class="rule">◆</div>
      <ul class="how">
        <li><b><span>1</span></b><span>Pick an instrument on the left and click an empty pin to place it. Click the board to drop extra marbles.</span></li>
        <li><b><span>2</span></b><span>Click a placed instrument to tune it. Notes in the <em>lit chord</em> pay double; all three tones in one beat is a <em>Full Chord</em>.</span></li>
        <li><b><span>3</span></b><span>Reach the movement's goal and take an <em>Encore</em>: Applause buys perks that last forever.</span></li>
      </ul>
      <div class="modal-btns"><button class="btn brass big shine" data-act="start">${save ? 'Continue' : 'Play'}</button></div>
      ${cont}${save ? '<button class="linkbtn" data-act="reset">Start a new concert</button>' : ''}
      <div class="save-line">Sound on: the machine is the music. Keys 1-5 pick instruments, M mutes.</div>`, 'title-card');
  }

  showAway(gain, seconds) {
    this.modal('away', `<div class="kicker">the intermission is over</div><h1>Welcome Back</h1>
      <p>While you were away for ${fmtTime(seconds)}, the machine played on:</p>
      <div class="bigstat">${NOTE}+${fmt(gain)}</div><p>Notes</p>
      <div class="modal-btns"><button class="btn brass big" data-act="close">Splendid</button></div>`);
  }

  perkGrid() {
    const g = this.g;
    return Object.keys(PERKS).map((k) => {
      const p = PERKS[k]; const lv = g.perks[k]; const max = lv >= p.max; const can = !max && g.canPerk(k);
      return `<button class="perk${can ? ' can' : ''}${max ? ' max' : ''}" data-perk="${k}" ${can ? '' : 'disabled'} data-tip="<h4>${p.name}</h4>${p.tip}<span class='t-dim'>Level ${lv} of ${p.max}. Kept forever.</span>">
        <span class="nm">${p.name}<small>${lv}/${p.max}</small></span><span class="ds">${p.tip}</span>
        <span class="pc">${max ? 'MAX' : `${STAR}${fmt(g.perkCost(k))}`}</span></button>`;
    }).join('');
  }
  refreshPerks() {
    const box = $('perkGrid'); if (!box) return;
    const g = this.g;
    const sig = `${g.applause}|${Object.values(g.perks).join(',')}`;
    if (box._sig === sig) return;
    box._sig = sig; box.innerHTML = this.perkGrid();
    const w = $('wallet'); if (w) w.innerHTML = `${STAR}${fmt(g.applause)} to spend`;
  }
  markBought(key) { const el = document.querySelector(`[data-perk="${key}"]`); if (el) { el.classList.remove('bought'); void el.offsetWidth; el.classList.add('bought'); } }

  showEncore() {
    const g = this.g; const next = g.movement + 1; const cur = g.def; const nx = movementDef(next); const k = unlockOf(next);
    const endless = next >= MOVEMENTS.length;
    this.modal('encore', `<div class="kicker">${cur.name} · ${cur.venue}</div><h1>Encore</h1>
      <p>The hall is on its feet. Take a bow: the board resets for the next movement, and Applause buys perks <em>kept forever</em>.</p>
      <div class="enc-top"><div class="gain"><div class="bigstat">${STAR}<span id="encGain">+${fmt(g.applauseFor())}</span></div><small>Applause</small></div>
        <div class="next-mv"><div class="mvbox"><b>${cur.name}</b><small>${cur.venue}</small></div><div class="arrow">➜</div>
        <div class="mvbox to"><b>${endless ? `${nx.name} again` : nx.name}</b><small>${nx.venue}<br>goal ${fmt(movementGoal(next))} Notes</small></div></div>
        ${k ? `<div class="unlock">${ICONS[k]}<span>Unlocks the</span><em>${INSTRUMENTS[k].name}</em></div>` : ''}</div>
      <div class="perk-head"><h2>Perks</h2><div class="wallet" id="wallet">${STAR}${fmt(g.applause)} to spend</div></div>
      <div class="perks" id="perkGrid">${this.perkGrid()}</div>
      <div class="modal-btns"><button class="btn" data-act="close">Not yet</button><button class="btn brass big shine" data-act="encore-confirm">Take a bow</button></div>`, 'encore-modal');
  }
  showEncoreDone(gained) {
    const g = this.g;
    this.modal('done', `<div class="kicker">next: ${g.def.name} · ${g.def.venue}</div><h1>Bravo!</h1>
      <div class="enc-top"><div class="gain"><div class="bigstat">${STAR}+${fmt(gained)}</div><small>Applause earned</small></div></div>
      <p>Spend it on perks before the curtain rises. They are kept forever.</p>
      <div class="perk-head"><h2>Perks</h2><div class="wallet" id="wallet">${STAR}${fmt(g.applause)} to spend</div></div>
      <div class="perks" id="perkGrid">${this.perkGrid()}</div>
      <div class="modal-btns"><button class="btn brass big shine" data-act="close">Raise the curtain</button></div>`, 'encore-modal');
  }
  showPerks() {
    const g = this.g;
    this.modal('perks', `<div class="kicker">kept forever</div><h1>Perks</h1>
      <p>Applause from each Encore buys perks that carry over to every movement.</p>
      <div class="perk-head"><div class="wallet" id="wallet">${STAR}${fmt(g.applause)} to spend</div></div>
      <div class="perks" id="perkGrid">${this.perkGrid()}</div>
      <div class="modal-btns"><button class="btn brass" data-act="close">Back to the music</button></div>`, 'encore-modal');
  }
  showOvation() {
    const g = this.g;
    const confetti = Array.from({ length: 26 }, (_, i) => `<i style="left:${(i * 37) % 100}%;animation-duration:${4 + (i % 5)}s;animation-delay:${-(i * 0.7) % 5}s;${i % 3 ? '' : 'background:var(--accent);'}${i % 4 ? '' : 'background:var(--ivory);'}"></i>`).join('');
    this.modal('ovation', `<div class="confetti">${confetti}</div>${LOGO}<div class="kicker">the Finale is over</div><h1>Standing Ovation</h1>
      <p>The Celestial Opera rises as one. The machine played all four movements, and it will keep playing: each new Encore replays the Finale with a grander goal.</p>
      <div class="stats-grid"><div>Total play time<b>${fmtTime(g.finishTime || g.playTime)}</b></div><div>Lifetime Notes<b>${fmt(g.lifetimeNotes)}</b></div><div>Total Applause<b>${fmt(g.totalApplause)}</b></div>
        <div>Encores<b>${g.stats.encores}</b></div><div>Full Chords<b>${fmt(g.stats.chords)}</b></div><div>Notes played<b>${fmt(g.stats.hits)}</b></div></div>
      <div class="modal-btns"><button class="btn" data-act="perks">Spend Applause</button><button class="btn brass big shine" data-act="close">Keep playing</button></div>`, 'ovation');
  }
}
