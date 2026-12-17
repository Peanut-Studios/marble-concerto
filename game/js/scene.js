// Marble Concerto: the board renderer. Art deco concert hall, a full-resolution canvas (smoothing on).
// Static layers (backdrop, board panel, frame, trough, lift glass) are pre-rendered per theme and size;
// instruments, marbles and glows are cached sprites; only effects are drawn live each frame.
// API (docs/ARCHITECTURE.md): new Scene(canvas, floatersEl), resize(cssW, cssH, dpr), view, toWorld,
// handle(events), update(dt), draw(game), ui {tool, selected, hover}.
import { WORLD, BOARD, PHYS, INSTRUMENTS, NOTE_NAMES } from './data.js';
import { fmt } from './logic.js';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const ease = (t) => 1 - (1 - t) ** 3;
const easeBack = (t) => { const c = 1.9; return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2; };

// ---------- layout (world units; the board panel is 0..360 x 0..560) ----------
const COL_L = { x0: -27, x1: -5 }; // beat lamps
const COL_R = { x0: 365, x1: 387 }; // the lift
const FRAME = { x0: -35, y0: -14, x1: 395, y1: 574 };
const FIT = { x0: -40, y0: -30, x1: 400, y1: 580 }; // what resize() fits in the canvas
const LIFT_X = (COL_R.x0 + COL_R.x1) / 2;
const LIFT_TOP = 16; const LIFT_BOT = 552;
const RAIL_Y = 4;
const RIM_Y = 19;
const TROUGH = { top: 524, lip: 538, keys: 547, bot: 560 };
const LAMPS = [232, 264, 296, 328];
const KEY_N = 24; const KEY_X0 = 6; const KEY_W = (354 - 6) / KEY_N;

const FONT_TEXT = "'Josefin Sans', 'Futura', 'Century Gothic', 'Trebuchet MS', sans-serif";
const FONT_DECO = "'Limelight', 'Josefin Sans', Georgia, serif";

// ---------- color helpers ----------
const rgbCache = new Map();
function hexRgb(h) {
  let v = rgbCache.get(h);
  if (!v) { const n = parseInt(h.slice(1), 16); v = [(n >> 16) & 255, (n >> 8) & 255, n & 255]; rgbCache.set(h, v); }
  return v;
}
function rgbHex(c) { return `#${((1 << 24) + (Math.round(c[0]) << 16) + (Math.round(c[1]) << 8) + Math.round(c[2])).toString(16).slice(1)}`; }
function mix(a, b, t) { const A = hexRgb(a); const B = hexRgb(b); return rgbHex([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t]); }
function shade(h, f) { return f >= 0 ? mix(h, '#ffffff', f) : mix(h, '#000000', -f); }
function rgba(h, a) { const c = hexRgb(h); return `rgba(${c[0]},${c[1]},${c[2]},${a})`; }

const BASE_KEYS = ['bg0', 'bg1', 'bg2', 'wood', 'wood2', 'brass', 'brass2', 'ivory', 'accent', 'glow'];
function prepTheme(t, id) {
  const th = { id, bg0: t.bg[0], bg1: t.bg[1], bg2: t.bg[2], wood: t.wood, wood2: t.wood2, brass: t.brass, brass2: t.brass2, ivory: t.ivory, accent: t.accent, glow: t.glow };
  return derive(th);
}
function derive(th) {
  th.brassHi = mix(th.brass, '#fffaf0', 0.6);
  th.brassLo = th.brass2;
  th.brassDeep = shade(th.brass2, -0.5);
  th.ink = shade(th.wood2, -0.7);
  th.copper = mix('#b8652f', th.brass, 0.2);
  th.rose = mix('#97402a', th.wood, 0.15);
  th.bronze = mix('#b07a32', th.brass, 0.35);
  th.gold = '#ffd25a';
  return th;
}
function lerpTheme(a, b, t) {
  const o = { id: b.id };
  for (const k of BASE_KEYS) o[k] = mix(a[k], b[k], t);
  return derive(o);
}

function metal(c, x0, y0, x1, y1, hi, mid, lo, deep) {
  const g = c.createLinearGradient(x0, y0, x1, y1);
  g.addColorStop(0, lo); g.addColorStop(0.22, mid); g.addColorStop(0.4, hi);
  g.addColorStop(0.55, mid); g.addColorStop(0.82, lo); g.addColorStop(1, deep);
  return g;
}
const brassGrad = (c, th, x0, y0, x1, y1) => metal(c, x0, y0, x1, y1, th.brassHi, th.brass, th.brassLo, th.brassDeep);

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function canvas(w, h) { const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.ceil(w)); cv.height = Math.max(1, Math.ceil(h)); return cv; }

// A sprite: drawn centred at the origin in world units at k device px per unit.
function sprite(k, w, h, draw, shadow = null, ax = 0, ay = 0) {
  const cw = Math.ceil(w * k); const ch = Math.ceil(h * k);
  const cv = canvas(cw, ch); const c = cv.getContext('2d');
  c.setTransform(k, 0, 0, k, cw / 2 + ax * k, ch / 2 + ay * k);
  draw(c);
  if (shadow) {
    const out = canvas(cw, ch); const o = out.getContext('2d');
    o.shadowColor = shadow.color || 'rgba(0,0,0,0.5)'; o.shadowBlur = (shadow.blur ?? 2) * k;
    o.shadowOffsetX = (shadow.dx ?? 1) * k; o.shadowOffsetY = (shadow.dy ?? 1.8) * k;
    o.drawImage(cv, 0, 0);
    return { cv: out, w: cw / k, h: ch / k, ax, ay };
  }
  return { cv, w: cw / k, h: ch / k, ax, ay };
}
function dimmed(s, amount = 0.45, tint = '#000000') {
  const cv = canvas(s.cv.width, s.cv.height); const c = cv.getContext('2d');
  c.drawImage(s.cv, 0, 0);
  c.globalCompositeOperation = 'source-atop';
  c.fillStyle = rgba(tint, amount); c.fillRect(0, 0, cv.width, cv.height);
  return { ...s, cv };
}
function blit(c, s, x, y) { c.drawImage(s.cv, x - s.w / 2 - s.ax, y - s.h / 2 - s.ay, s.w, s.h); }
function blitSized(c, s, x, y, size) { c.drawImage(s.cv, x - size / 2, y - size / 2, size, size); }

function glowSprite(color, core = 0.0, n = 64) { const cv = canvas(n, n); const c = cv.getContext('2d');
  const g = c.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
  if (core > 0) g.addColorStop(0, rgba('#ffffff', core));
  g.addColorStop(core > 0 ? 0.12 : 0, rgba(color, 0.9));
  g.addColorStop(0.35, rgba(color, 0.4));
  g.addColorStop(1, rgba(color, 0));
  c.fillStyle = g; c.fillRect(0, 0, n, n);
  return { cv };
}

function steppedRect(c, x0, y0, x1, y1, s) {
  c.beginPath();
  c.moveTo(x0 + s * 2, y0); c.lineTo(x1 - s * 2, y0); c.lineTo(x1 - s * 2, y0 + s); c.lineTo(x1 - s, y0 + s); c.lineTo(x1 - s, y0 + s * 2); c.lineTo(x1, y0 + s * 2);
  c.lineTo(x1, y1 - s * 2); c.lineTo(x1 - s, y1 - s * 2); c.lineTo(x1 - s, y1 - s); c.lineTo(x1 - s * 2, y1 - s); c.lineTo(x1 - s * 2, y1);
  c.lineTo(x0 + s * 2, y1); c.lineTo(x0 + s * 2, y1 - s); c.lineTo(x0 + s, y1 - s); c.lineTo(x0 + s, y1 - s * 2); c.lineTo(x0, y1 - s * 2);
  c.lineTo(x0, y0 + s * 2); c.lineTo(x0 + s, y0 + s * 2); c.lineTo(x0 + s, y0 + s); c.lineTo(x0 + s * 2, y0 + s); c.closePath();
}
function roundRect(c, x, y, w, h, r) {
  c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
}

// ---------- instrument art (world units, centred on the slot) ----------
function drawBell(c, th) {
  const ink = th.ink;
  // handle: turned ivory knob on a brass stem
  c.fillStyle = brassGrad(c, th, -1.3, 0, 1.3, 0);
  c.fillRect(-1.1, -10.2, 2.2, 3.6);
  const kg = c.createRadialGradient(-0.8, -12.4, 0.2, 0, -11.6, 2.8);
  kg.addColorStop(0, '#ffffff'); kg.addColorStop(0.4, th.ivory); kg.addColorStop(1, shade(th.ivory, -0.45));
  c.fillStyle = kg; c.beginPath(); c.ellipse(0, -11.6, 2.4, 2.1, 0, 0, TAU); c.fill();
  c.strokeStyle = rgba(ink, 0.7); c.lineWidth = 0.45; c.stroke();
  // clapper
  c.fillStyle = th.brassLo; c.beginPath(); c.arc(0, 7.4, 1.6, 0, TAU); c.fill(); c.stroke();
  // body
  const body = new Path2D();
  body.moveTo(-3.3, -6.6);
  body.bezierCurveTo(-3.6, -8.2, 3.6, -8.2, 3.3, -6.6);
  body.bezierCurveTo(3.6, -1.5, 4.4, 2.4, 8.6, 5.6);
  body.quadraticCurveTo(9.2, 7.0, 7.4, 7.2);
  body.quadraticCurveTo(0, 8.3, -7.4, 7.2);
  body.quadraticCurveTo(-9.2, 7.0, -8.6, 5.6);
  body.bezierCurveTo(-4.4, 2.4, -3.6, -1.5, -3.3, -6.6);
  body.closePath();
  c.fillStyle = metal(c, -8.8, 0, 8.8, 0, th.brassHi, th.brass, th.brassLo, th.brassDeep);
  c.fill(body);
  // shading toward the lip
  const vg = c.createLinearGradient(0, -8, 0, 8);
  vg.addColorStop(0, 'rgba(255,255,255,0.18)'); vg.addColorStop(0.55, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.25)');
  c.fillStyle = vg; c.fill(body);
  // lip band
  c.strokeStyle = th.brassHi; c.lineWidth = 0.8;
  c.beginPath(); c.moveTo(-8.2, 5.9); c.quadraticCurveTo(0, 7.4, 8.2, 5.9); c.stroke();
  c.strokeStyle = rgba(th.brassDeep, 0.8); c.lineWidth = 0.5;
  c.beginPath(); c.moveTo(-5.6, 3.6); c.quadraticCurveTo(0, 4.8, 5.6, 3.6); c.stroke();
  // specular streak
  c.fillStyle = 'rgba(255,255,255,0.55)';
  c.beginPath(); c.moveTo(-2.2, -6.2); c.quadraticCurveTo(-2.4, 0, -5.6, 4.8); c.quadraticCurveTo(-4.4, 5.1, -3.9, 4.3); c.quadraticCurveTo(-1.4, 0, -1.4, -6.4); c.closePath(); c.fill();
  c.strokeStyle = rgba(ink, 0.85); c.lineWidth = 0.6; c.stroke(body);
}

function drawMarimba(c, th, sign) {
  const inst = INSTRUMENTS.marimba; const L = inst.half; const r = inst.r;
  c.rotate(inst.tilt * sign);
  // posts under the bar ends
  c.fillStyle = th.brassLo;
  for (const x of [-L * 0.6, L * 0.6]) { c.fillRect(x - 0.7, 1.5, 1.4, r + 2.2); }
  // bar
  const bar = new Path2D();
  bar.moveTo(-L, -r); bar.lineTo(L, -r); bar.arc(L, 0, r, -Math.PI / 2, Math.PI / 2); bar.lineTo(-L, r); bar.arc(-L, 0, r, Math.PI / 2, Math.PI * 1.5); bar.closePath();
  const g = c.createLinearGradient(0, -r, 0, r);
  g.addColorStop(0, shade(th.rose, 0.45)); g.addColorStop(0.25, shade(th.rose, 0.12)); g.addColorStop(0.6, th.rose); g.addColorStop(1, shade(th.rose, -0.5));
  c.fillStyle = g; c.fill(bar);
  // grain
  c.save(); c.clip(bar);
  c.strokeStyle = rgba(shade(th.rose, -0.6), 0.35); c.lineWidth = 0.3;
  for (let i = -3; i <= 3; i++) { c.beginPath(); c.moveTo(-L - r, i * 1.1); c.bezierCurveTo(-6, i * 1.1 + 0.6, 6, i * 1.1 - 0.6, L + r, i * 1.1 + 0.2); c.stroke(); }
  // underside arch
  c.fillStyle = 'rgba(0,0,0,0.28)';
  c.beginPath(); c.moveTo(-L * 0.5, r); c.quadraticCurveTo(0, r * 0.1, L * 0.5, r); c.closePath(); c.fill();
  // top highlight
  c.fillStyle = 'rgba(255,240,220,0.35)'; c.fillRect(-L, -r + 0.6, L * 2, 0.9);
  c.restore();
  c.strokeStyle = rgba(th.ink, 0.85); c.lineWidth = 0.6; c.stroke(bar);
  // cord grommets at the nodes
  for (const x of [-L * 0.6, L * 0.6]) {
    c.fillStyle = th.brassHi; c.beginPath(); c.arc(x, 0, 1.25, 0, TAU); c.fill();
    c.fillStyle = th.ink; c.beginPath(); c.arc(x, 0, 0.55, 0, TAU); c.fill();
  }
}

function harpFrame(c, th) {
  // a lyre: two curling arms, a yoke and a sound box
  c.lineCap = 'round'; c.lineJoin = 'round';
  const arm = (s) => {
    c.beginPath();
    c.moveTo(0, 8.4);
    c.bezierCurveTo(s * 5.5, 8.6, s * 9.4, 5, s * 8.2, -0.5);
    c.bezierCurveTo(s * 7.2, -4.5, s * 5.4, -6, s * 7.4, -8.6);
    c.bezierCurveTo(s * 8.6, -10.2, s * 10.8, -9.2, s * 10.1, -7.6);
  };
  c.strokeStyle = th.brassDeep; c.lineWidth = 2.9; arm(-1); c.stroke(); arm(1); c.stroke();
  c.strokeStyle = brassGrad(c, th, -10, -9, 10, 9); c.lineWidth = 2.1; arm(-1); c.stroke(); arm(1); c.stroke();
  c.strokeStyle = rgba('#ffffff', 0.5); c.lineWidth = 0.5; arm(-1); c.stroke();
  // yoke
  c.fillStyle = brassGrad(c, th, 0, -8.4, 0, -5.8);
  roundRect(c, -7.2, -7.9, 14.4, 2.1, 1); c.fill();
  c.strokeStyle = rgba(th.ink, 0.8); c.lineWidth = 0.4; c.stroke();
  // sound box
  c.fillStyle = brassGrad(c, th, -5, 0, 5, 0);
  c.beginPath(); c.ellipse(0, 7.6, 4.8, 1.9, 0, 0, TAU); c.fill(); c.stroke();
}
export const HARP_STRINGS = [-3.6, -1.8, 0, 1.8, 3.6];
function drawHarp(c, th) {
  // the sensor zone: a faint glass disc
  const zg = c.createRadialGradient(0, -2, 1, 0, 0, 11);
  zg.addColorStop(0, rgba(th.glow, 0.08)); zg.addColorStop(1, 'rgba(0,0,0,0.22)');
  c.fillStyle = zg; c.beginPath(); c.arc(0, 0, 11, 0, TAU); c.fill();
  c.strokeStyle = rgba(th.brass, 0.35); c.lineWidth = 0.5; c.setLineDash([1.2, 1.2]); c.stroke(); c.setLineDash([]);
  // strings
  c.strokeStyle = rgba(th.ivory, 0.95); c.lineWidth = 0.45;
  for (const x of HARP_STRINGS) { c.beginPath(); c.moveTo(x, -6); c.lineTo(x * 0.75, 6.4); c.stroke(); }
  harpFrame(c, th);
}

function drawDrum(c, th) {
  const cu = th.copper;
  const ink = rgba(th.ink, 0.85);
  // legs and base ring
  c.strokeStyle = th.brassDeep; c.lineWidth = 1.2; c.lineCap = 'round';
  c.beginPath(); c.moveTo(-6.5, 5); c.lineTo(-9, 11.2); c.moveTo(6.5, 5); c.lineTo(9, 11.2); c.moveTo(0, 8.5); c.lineTo(0, 12); c.stroke();
  c.strokeStyle = th.brassLo; c.lineWidth = 0.7; c.beginPath(); c.ellipse(0, 10.6, 8.4, 1.6, 0, 0, TAU); c.stroke();
  // copper kettle
  const bowl = new Path2D();
  bowl.moveTo(-11, -2.6); bowl.bezierCurveTo(-11.2, 5.5, -5.5, 9.4, 0, 9.4); bowl.bezierCurveTo(5.5, 9.4, 11.2, 5.5, 11, -2.6); bowl.closePath();
  c.fillStyle = metal(c, -11, 0, 11, 0, mix(cu, '#fff0d8', 0.65), cu, shade(cu, -0.4), shade(cu, -0.75));
  c.fill(bowl);
  const sh = c.createLinearGradient(0, -3, 0, 10); sh.addColorStop(0, 'rgba(0,0,0,0)'); sh.addColorStop(0.5, 'rgba(0,0,0,0.08)'); sh.addColorStop(1, 'rgba(0,0,0,0.45)');
  c.fillStyle = sh; c.fill(bowl);
  // tension rods down the kettle
  c.save(); c.clip(bowl);
  c.strokeStyle = th.brassHi; c.lineWidth = 0.55;
  for (const x of [-8.8, -4.6, 0, 4.6, 8.8]) { c.beginPath(); c.moveTo(x, -1.6); c.lineTo(x * 0.82, 4.6 - Math.abs(x) * 0.25); c.stroke(); }
  c.strokeStyle = rgba(th.brassHi, 0.8); c.lineWidth = 0.7;
  c.beginPath(); c.ellipse(0, 3.2, 10.2, 3, 0, 0.1, Math.PI - 0.1); c.stroke();
  c.restore();
  c.strokeStyle = ink; c.lineWidth = 0.6; c.stroke(bowl);
  // counterhoop and skin
  c.fillStyle = brassGrad(c, th, -11, -6, 11, 0);
  c.beginPath(); c.ellipse(0, -2.8, 11.6, 4.8, 0, 0, TAU); c.fill();
  c.strokeStyle = ink; c.lineWidth = 0.6; c.stroke();
  const sk = c.createRadialGradient(-3, -4.6, 0.5, 0, -2.9, 10);
  sk.addColorStop(0, '#fffaf0'); sk.addColorStop(0.5, mix(th.ivory, '#e8d8b8', 0.3)); sk.addColorStop(1, shade(mix(th.ivory, '#d8c4a0', 0.4), -0.25));
  c.fillStyle = sk; c.beginPath(); c.ellipse(0, -2.9, 10, 3.7, 0, 0, TAU); c.fill();
  c.strokeStyle = rgba(th.ink, 0.45); c.lineWidth = 0.4; c.stroke();
  // lugs on the hoop
  c.fillStyle = th.brassDeep;
  for (const a of [0.35, 1.1, 1.57, 2.04, 2.79]) { c.beginPath(); c.arc(Math.cos(a) * 10.9, -2.8 + Math.sin(a) * 4.5, 0.6, 0, TAU); c.fill(); }
  // two mallets resting on the skin
  for (const sgn of [-1, 1]) {
    c.strokeStyle = shade(th.wood, 0.2); c.lineWidth = 0.8;
    c.beginPath(); c.moveTo(sgn * 7.5, -9.5); c.lineTo(sgn * -1.6, -3.4); c.stroke();
    c.fillStyle = mix(th.accent, '#f3e6c8', 0.25);
    c.beginPath(); c.arc(sgn * -2.2, -3.1, 1.7, 0, TAU); c.fill();
    c.strokeStyle = rgba(th.ink, 0.7); c.lineWidth = 0.4; c.stroke();
  }
}

function drawGong(c, th, withFrame = true) {
  if (withFrame) {
    // lacquered frame with stepped brass caps
    const post = (x) => {
      c.fillStyle = metal(c, x - 1.4, 0, x + 1.4, 0, shade(th.wood, 0.35), th.wood, th.wood2, th.ink);
      c.fillRect(x - 1.3, -16.5, 2.6, 30.5);
      c.fillStyle = brassGrad(c, th, x - 2.2, 0, x + 2.2, 0);
      c.fillRect(x - 2.2, 13, 4.4, 1.8); c.fillRect(x - 1.7, 11.8, 3.4, 1.4);
    };
    post(-16.2); post(16.2);
    c.fillStyle = brassGrad(c, th, 0, -19.4, 0, -16);
    c.beginPath();
    c.moveTo(-19.5, -16); c.lineTo(-19.5, -17.6); c.lineTo(-17.6, -17.6); c.lineTo(-17.6, -19.2); c.lineTo(17.6, -19.2); c.lineTo(17.6, -17.6); c.lineTo(19.5, -17.6); c.lineTo(19.5, -16); c.closePath();
    c.fill(); c.strokeStyle = rgba(th.ink, 0.8); c.lineWidth = 0.4; c.stroke();
    c.fillStyle = th.brassHi; c.beginPath(); c.moveTo(-2.5, -19.2); c.lineTo(0, -21.4); c.lineTo(2.5, -19.2); c.closePath(); c.fill();
    // cords
    c.strokeStyle = rgba(th.accent, 0.95); c.lineWidth = 0.6;
    c.beginPath(); c.moveTo(-6, -16); c.lineTo(-4.4, -12.8); c.moveTo(6, -16); c.lineTo(4.4, -12.8); c.stroke();
  }
  // the disc
  const bz = th.bronze;
  const g = c.createRadialGradient(-4, -4.5, 1, 0, 0, 13.5);
  g.addColorStop(0, mix(bz, '#fff4d8', 0.6)); g.addColorStop(0.35, mix(bz, '#fff4d8', 0.15)); g.addColorStop(0.75, bz); g.addColorStop(1, shade(bz, -0.45));
  c.fillStyle = g; c.beginPath(); c.arc(0, 0, 13, 0, TAU); c.fill();
  c.strokeStyle = shade(bz, -0.4); c.lineWidth = 1.6; c.beginPath(); c.arc(0, 0, 12.3, 0, TAU); c.stroke();
  c.strokeStyle = rgba(mix(bz, '#ffffff', 0.5), 0.6); c.lineWidth = 0.5; c.beginPath(); c.arc(0, 0, 11.2, Math.PI * 1.05, Math.PI * 1.65); c.stroke();
  // hammered rings
  for (const [r, a] of [[9.2, 0.3], [7.2, 0.22], [5.4, 0.3]]) {
    c.strokeStyle = rgba(shade(bz, -0.5), a); c.lineWidth = 0.4; c.beginPath(); c.arc(0, 0, r, 0, TAU); c.stroke();
  }
  // boss
  const bg = c.createRadialGradient(-1.2, -1.4, 0.2, 0, 0, 3.6);
  bg.addColorStop(0, '#fff6dc'); bg.addColorStop(0.5, mix(bz, '#ffffff', 0.25)); bg.addColorStop(1, shade(bz, -0.4));
  c.fillStyle = bg; c.beginPath(); c.arc(0, 0, 3.4, 0, TAU); c.fill();
  c.strokeStyle = rgba(th.ink, 0.9); c.lineWidth = 0.6; c.beginPath(); c.arc(0, 0, 13, 0, TAU); c.stroke();
}

function drawPin(c, th) {
  const r = BOARD.pinR;
  const g = c.createRadialGradient(-r * 0.4, -r * 0.45, 0.2, 0, 0, r);
  g.addColorStop(0, '#fffaf0'); g.addColorStop(0.3, th.brassHi); g.addColorStop(0.7, th.brass); g.addColorStop(1, th.brassDeep);
  c.fillStyle = g; c.beginPath(); c.arc(0, 0, r, 0, TAU); c.fill();
  c.strokeStyle = rgba(th.ink, 0.8); c.lineWidth = 0.45; c.stroke();
}

function drawMarble(c, type, th) {
  const R = PHYS.marbleR;
  let stops;
  if (type === 'gold') stops = ['#fffbe6', '#ffe58a', '#e6b23a', '#8a5a10', '#3a2304'];
  else if (type === 'pearl') stops = ['#ffffff', '#fbf1ea', '#e8d6dc', '#a99bb0', '#4a4252'];
  else stops = ['#ffffff', '#eef0f2', '#a9adb4', '#4a4d55', '#16171b'];
  const g = c.createRadialGradient(-R * 0.35, -R * 0.42, 0, 0, 0, R);
  g.addColorStop(0, stops[0]); g.addColorStop(0.16, stops[1]); g.addColorStop(0.45, stops[2]); g.addColorStop(0.8, stops[3]); g.addColorStop(1, stops[4]);
  c.fillStyle = g; c.beginPath(); c.arc(0, 0, R, 0, TAU); c.fill();
  // environment: warm floor reflection at the bottom
  const rg = c.createLinearGradient(0, 0, 0, R);
  const refl = type === 'gold' ? '#ffcf6a' : type === 'pearl' ? '#9fd6e0' : th.glow;
  rg.addColorStop(0, rgba(refl, 0)); rg.addColorStop(1, rgba(refl, type === 'steel' ? 0.55 : 0.5));
  c.fillStyle = rg; c.beginPath(); c.arc(0, 0, R * 0.92, 0.15, Math.PI - 0.15); c.fill();
  if (type === 'pearl') {
    const ir = c.createLinearGradient(-R, -R, R, R);
    ir.addColorStop(0, 'rgba(255,170,200,0.25)'); ir.addColorStop(0.5, 'rgba(160,230,255,0.15)'); ir.addColorStop(1, 'rgba(200,170,255,0.25)');
    c.fillStyle = ir; c.beginPath(); c.arc(0, 0, R, 0, TAU); c.fill();
  }
  // specular
  c.fillStyle = 'rgba(255,255,255,0.95)';
  c.beginPath(); c.ellipse(-R * 0.38, -R * 0.45, R * 0.32, R * 0.2, -0.6, 0, TAU); c.fill();
  c.fillStyle = 'rgba(255,255,255,0.5)'; c.beginPath(); c.arc(R * 0.42, R * 0.38, R * 0.1, 0, TAU); c.fill();
  c.strokeStyle = 'rgba(0,0,0,0.55)'; c.lineWidth = 0.45; c.beginPath(); c.arc(0, 0, R - 0.2, 0, TAU); c.stroke();
}

// ---------- the Scene ----------
export class Scene {
  constructor(canvasEl, floatersEl) {
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.floatersEl = floatersEl || null;
    this.view = { scale: 1, ox: 0, oy: 0 };
    this.ui = { tool: null, selected: null, hover: null };
    this.cssW = canvasEl.width || 640; this.cssH = canvasEl.height || 640; this.dpr = 1;
    this.time = 0;
    this.theme = null; this.themeFrom = null; this.fade = 1;
    this.layers = null; this.oldLayers = null; this.layersKey = '';
    this.sprites = null; this.spriteKey = '';
    this.plaques = new Map();
    this.particles = []; this.ripples = []; this.glyphs = [];
    this.rollers = []; this.trails = new Map();
    this.fx = { pulse: 0, down: 0, chord: 0, sweep: 1, goal: 0, drop: 0, res: 0, resHit: 0, curtain: -1, autotune: 0, place: 0 };
    this.slotFx = [];
    this.keys = new Float32Array(KEY_N);
    this.agg = new Map(); this.lastFloat = new Map(); this.pool = []; this.alive = 0;
    this.prevHopX = null; this.hopTilt = 0;
    this.pendingChord = null;
    this.game = null;
    this.injectStyle();
    this.resize(this.cssW, this.cssH, 1);
    if (typeof document !== 'undefined' && document.fonts) {
      const refresh = () => { this.layersKey = ''; this.plaques.clear(); this.spriteKey = ''; };
      document.fonts.addEventListener?.('loadingdone', refresh);
      document.fonts.ready?.then(refresh);
    }
  }

  // ---------- public API ----------
  resize(cssW, cssH, dpr = 1) {
    this.cssW = Math.max(1, cssW); this.cssH = Math.max(1, cssH); this.dpr = dpr || 1;
    this.canvas.width = Math.round(this.cssW * this.dpr);
    this.canvas.height = Math.round(this.cssH * this.dpr);
    const fw = FIT.x1 - FIT.x0; const fh = FIT.y1 - FIT.y0;
    const scale = Math.min(this.cssW / fw, this.cssH / fh);
    this.view = {
      scale,
      ox: this.cssW / 2 - (FIT.x0 + fw / 2) * scale,
      oy: this.cssH / 2 - (FIT.y0 + fh / 2) * scale,
    };
    this.layersKey = ''; this.oldLayers = null;
  }

  toWorld(cssX, cssY) { return { x: (cssX - this.view.ox) / this.view.scale, y: (cssY - this.view.oy) / this.view.scale }; }

  handle(events) {
    if (!events) return;
    for (const e of events) {
      switch (e.type) {
        case 'drop': this.onDrop(e); break;
        case 'hit': this.onHit(e); break;
        case 'pin': this.onPin(e); break;
        case 'collect': this.onCollect(e); break;
        case 'beat': this.fx.pulse = e.downbeat ? 1 : 0.5; if (e.downbeat) this.fx.down = 1; break;
        case 'chord': this.onChord(e); break;
        case 'resonance': this.fx.resHit = 1; break;
        case 'goal': this.fx.goal = 1; this.fx.sweep = 0; this.floater(180, 250, 'ENCORE READY', 'chord big'); break;
        case 'place': this.onPlace(e); break;
        case 'sell': this.onSell(e); break;
        case 'retune': this.onRetune(e); break;
        case 'autotune': this.fx.autotune = 1; break;
        case 'upgrade': if (e.key === 'marble') this.fx.drop = 1; break;
        case 'encore': this.onEncore(e); break;
        default: break;
      }
    }
  }

  update(dt) {
    dt = Math.min(dt, 0.1);
    this.time += dt;
    const f = this.fx;
    f.pulse = Math.max(0, f.pulse - dt * 2.6);
    f.down = Math.max(0, f.down - dt * 1.6);
    f.chord = Math.max(0, f.chord - dt * 1.2);
    f.goal = Math.max(0, f.goal - dt * 0.6);
    f.drop = Math.max(0, f.drop - dt * 5);
    f.resHit = Math.max(0, f.resHit - dt * 1.5);
    f.autotune = Math.max(0, f.autotune - dt * 1.8);
    if (f.sweep < 1) f.sweep = Math.min(1, f.sweep + dt / 0.9);
    if (f.curtain >= 0) { f.curtain += dt / 2.8; if (f.curtain >= 1) f.curtain = -1; else if (f.curtain > 0.5 && !f.confetti) { f.confetti = true; this.confettiBurst(); } }
    if (this.fade < 1) this.fade = Math.min(1, this.fade + dt / 1.4);
    for (const s of this.slotFx) {
      if (!s) continue;
      s.hit += dt; s.pop += dt; s.ping = Math.max(0, s.ping - dt * 6); s.tune = Math.max(0, s.tune - dt * 2.5);
      s.glyphCd -= dt;
    }
    for (let i = 0; i < KEY_N; i++) this.keys[i] = Math.max(0, this.keys[i] - dt * 5);
    // particles
    const P = this.particles;
    for (let i = P.length - 1; i >= 0; i--) {
      const p = P[i];
      p.life -= dt;
      if (p.life <= 0) { P[i] = P[P.length - 1]; P.pop(); continue; }
      p.vy += p.g * dt; p.vx *= p.drag; p.vy *= p.drag;
      p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.rot !== undefined) p.rot += p.vr * dt;
    }
    const R = this.ripples;
    for (let i = R.length - 1; i >= 0; i--) { R[i].t += dt / R[i].dur; if (R[i].t >= 1) { R[i] = R[R.length - 1]; R.pop(); } }
    const G = this.glyphs;
    for (let i = G.length - 1; i >= 0; i--) { const g = G[i]; g.t += dt; g.y -= dt * 26; g.x += Math.sin(g.t * 5 + g.ph) * dt * 8; if (g.t > 1.3) { G[i] = G[G.length - 1]; G.pop(); } }
    // rollers in the trough
    for (let i = this.rollers.length - 1; i >= 0; i--) {
      const r = this.rollers[i]; r.v += 380 * dt; r.x += r.v * dt; r.a += r.v * dt / PHYS.marbleR;
      if (r.x > 360) this.rollers.splice(i, 1);
    }
    // floaters: aggregate hits per slot and let them out a few times a second
    for (const [key, a] of this.agg) {
      a.t += dt;
      const last = this.lastFloat.get(key) ?? -9;
      if (a.t >= 0.1 && this.time - last >= 0.8 && this.alive < 40) {
        this.agg.delete(key); this.lastFloat.set(key, this.time);
        this.floater(a.x + (Math.random() - 0.5) * 10, a.y - 14 - Math.random() * 6, `+${fmt(a.v)}`, a.gold ? 'gold' : a.harm ? 'harm' : '');
      } else if (a.t > 3) this.agg.delete(key);
    }
    if (this.pendingChord && this.alive < 40) { const p = this.pendingChord; this.pendingChord = null; this.floater(180, 200, p, 'chord'); }
  }

  draw(game) {
    this.game = game;
    const c = this.ctx;
    const def = game.def;
    const tid = def.id;
    if (!this.theme || this.theme.id !== tid) {
      const next = prepTheme(def.theme, tid);
      if (this.theme) { this.themeFrom = this.fade < 1 ? this.curTheme() : this.theme; this.fade = 0; this.oldLayers = this.layers; }
      this.theme = next; this.layersKey = '';
    }
    const k = this.view.scale * this.dpr;
    const key = `${tid}|${this.canvas.width}x${this.canvas.height}|${k.toFixed(3)}`;
    if (this.layersKey !== key) { this.layers = this.buildLayers(this.theme); this.layersKey = key; }
    const skey = `${tid}|${k.toFixed(3)}`;
    if (this.spriteKey !== skey) { this.sprites = this.buildSprites(this.theme, k); this.spriteKey = skey; this.plaques.clear(); }
    if (this.slotFx.length !== game.slots.length) this.slotFx = game.slots.map(() => ({ hit: 9, pop: 9, ping: 0, tune: 0, glyphCd: 0, kind: null }));
    const th = this.curTheme();
    const S = this.sprites;
    const { dpr } = this;
    const W = this.canvas.width; const H = this.canvas.height;

    // 1. static backdrop and board
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
    c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
    if (this.fade < 1 && this.oldLayers && this.oldLayers.back.width === W && this.oldLayers.back.height === H) {
      c.drawImage(this.oldLayers.back, 0, 0);
      c.globalAlpha = ease(this.fade); c.drawImage(this.layers.back, 0, 0); c.globalAlpha = 1;
    } else c.drawImage(this.layers.back, 0, 0);
    // beat pulse on the sunburst and frame
    const rayA = Math.max(this.fx.pulse * 0.3 + this.fx.down * 0.2, this.fx.chord * 0.6, this.fx.goal * 0.7);
    if (rayA > 0.01) { c.globalCompositeOperation = 'lighter'; c.globalAlpha = Math.min(1, rayA); c.drawImage(this.layers.rays, 0, 0); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over'; }

    // world transform
    const { scale, ox, oy } = this.view;
    c.setTransform(scale * dpr, 0, 0, scale * dpr, ox * dpr, oy * dpr);

    this.drawLamps(c, game, th, S);
    this.drawResonance(c, game, th, S);
    this.drawPins(c, game, th, S);
    this.drawRipples(c, th);
    this.drawHalos(c, game, th, S);
    this.drawShadows(c, game, S);
    this.drawInstruments(c, game, th, S);
    this.drawHighlights(c, game, th, S);
    this.drawTrails(c, game, th, S);
    this.drawMarbles(c, game, S);
    this.drawLift(c, game, th, S);
    this.drawHopper(c, game, th, S);

    // front layer: trough lip, keyboard, lift glass
    c.setTransform(1, 0, 0, 1, 0, 0);
    if (this.fade < 1 && this.oldLayers && this.oldLayers.front.width === W) {
      c.globalAlpha = 1 - ease(this.fade); c.drawImage(this.oldLayers.front, 0, 0);
      c.globalAlpha = ease(this.fade); c.drawImage(this.layers.front, 0, 0); c.globalAlpha = 1;
    } else c.drawImage(this.layers.front, 0, 0);
    c.setTransform(scale * dpr, 0, 0, scale * dpr, ox * dpr, oy * dpr);
    this.drawKeys(c, th, S);
    this.drawParticles(c, S);
    this.drawSweep(c, th);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.drawCurtain(c, th);
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
  }

  // ---------- event reactions ----------
  sfx(i) { return this.slotFx[i] || (this.slotFx[i] = { hit: 9, pop: 9, ping: 0, tune: 0, glyphCd: 0 }); }

  onDrop(e) {
    if (e.tap) {
      this.ripples.push({ x: e.x, y: e.y, r0: 2, r1: 16, t: 0, dur: 0.45, color: 'pearl', w: 1.2 });
      this.burst(e.x, e.y, 5, 'pearl', 50, 0.5, 1.6);
    } else { this.fx.drop = 1; this.burst(e.x, e.y + 1, 3, e.gold ? 'gold' : 'warm', 30, 0.4, 1.3); }
  }

  onHit(e) {
    const s = this.sfx(e.slot);
    s.hit = 0; s.kind = e.kind; s.inChord = e.inChord; s.gold = e.gold;
    const inst = INSTRUMENTS[e.kind];
    const strong = clamp(e.speed / 260, 0.35, 1);
    const col = e.gold ? 'gold' : e.inChord ? 'glow' : 'ivory';
    const R = this.ripples;
    if (R.length < 48) R.push({ x: e.x, y: e.y, r0: (inst.half || inst.r) * 0.8, r1: (inst.half || inst.r) + 14 + strong * 10, t: 0, dur: 0.55, color: col, w: e.inChord ? 1.4 : 0.9 });
    if (e.kind === 'gong' && R.length < 54) {
      R.push({ x: e.x, y: e.y, r0: 14, r1: 70, t: 0, dur: 1.1, color: 'gold', w: 2.2 });
      R.push({ x: e.x, y: e.y, r0: 14, r1: 46, t: -0.15, dur: 0.9, color: 'glow', w: 1.4 });
    }
    const n = (e.inChord ? 4 : 2) + (e.gold ? 4 : 0) + (e.kind === 'gong' ? 10 : 0);
    this.burst(e.mx, e.my, n, col, 70 + strong * 60, 0.55, e.gold ? 2 : 1.5);
    if (e.midi !== null && e.inChord && s.glyphCd <= 0 && this.glyphs.length < 28) {
      s.glyphCd = 0.45;
      this.glyphs.push({ x: e.x + (Math.random() - 0.5) * 8, y: e.y - 10, t: 0, ph: Math.random() * 6, g: Math.random() < 0.5 ? 0 : 1 });
    }
    // floating values, aggregated per slot
    let a = this.agg.get(e.slot);
    if (!a) { a = { v: 0, t: 0, x: e.x, y: e.y, gold: false, harm: false }; this.agg.set(e.slot, a); }
    a.v += e.value; a.gold = a.gold || e.gold; a.harm = a.harm || (e.inChord && e.midi !== null);
  }

  onPin(e) {
    const s = this.sfx(e.slot); s.ping = 1;
    if (this.particles.length < 420 && e.speed > 80) this.burst(e.x, e.y - 2, 1, 'warm', 40, 0.3, 1);
  }

  onCollect(e) {
    const ki = clamp(Math.floor((e.x - KEY_X0) / KEY_W), 0, KEY_N - 1);
    this.keys[ki] = 1;
    if (e.tap) this.burst(e.x, TROUGH.top + 6, 6, 'pearl', 60, 0.5, 1.4);
    else if (this.rollers.length < 40) this.rollers.push({ x: e.x, v: 60, a: 0, gold: false });
  }

  onChord(e) {
    this.fx.chord = 1; this.fx.sweep = 0;
    this.pendingChord = `FULL CHORD +${fmt(e.value)}`;
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * TAU;
      this.particles.length < 480 && this.particles.push({ x: 180, y: 200, vx: Math.cos(a) * 160, vy: Math.sin(a) * 160, g: 60, drag: 0.96, life: 0.9, max: 0.9, size: 3, color: 'gold' });
    }
  }

  onPlace(e) {
    const s = this.sfx(e.slot); s.pop = 0; s.hit = 9;
    const r = INSTRUMENTS[e.kind].half || INSTRUMENTS[e.kind].r;
    this.ripples.push({ x: e.x, y: e.y, r0: r, r1: r + 22, t: 0, dur: 0.6, color: 'gold', w: 1.6 });
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * TAU; const sp = 30 + Math.random() * 70;
      this.particles.push({ x: e.x + Math.cos(a) * r * 0.8, y: e.y + Math.sin(a) * r * 0.8, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 20, g: 40, drag: 0.94, life: 0.5 + Math.random() * 0.5, max: 1, size: 1.4 + Math.random() * 1.6, color: i % 3 ? 'gold' : 'ivory', spark: true });
    }
  }

  onSell(e) {
    this.ripples.push({ x: e.x, y: e.y, r0: 4, r1: 24, t: 0, dur: 0.5, color: 'ivory', w: 1 });
    this.burst(e.x, e.y, 10, 'warm', 60, 0.6, 1.6);
  }

  onRetune(e) {
    const s = this.sfx(e.slot); s.tune = 1; s.hit = 0.25;
    this.glyphs.length < 30 && this.glyphs.push({ x: e.x, y: e.y - 12, t: 0.2, ph: 0, g: 0 });
  }

  onEncore() {
    this.fx.curtain = 0; this.fx.confetti = false;
    this.agg.clear(); this.pendingChord = null; this.rollers.length = 0; this.trails.clear();
  }

  burst(x, y, n, color, speed, life, size) {
    const P = this.particles;
    for (let i = 0; i < n && P.length < 480; i++) {
      const a = Math.random() * TAU; const sp = speed * (0.4 + Math.random() * 0.6);
      P.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - speed * 0.3, g: 160, drag: 0.95, life: life * (0.6 + Math.random() * 0.4), max: life, size: size * (0.6 + Math.random() * 0.6), color });
    }
  }

  confettiBurst() {
    const cols = ['gold', 'ivory', 'accent', 'glow'];
    const P = this.particles;
    for (let i = 0; i < 140; i++) {
      const fromLeft = i % 2 === 0;
      P.push({
        x: fromLeft ? -10 : 370, y: 420 + Math.random() * 120,
        vx: (fromLeft ? 1 : -1) * (120 + Math.random() * 220), vy: -260 - Math.random() * 260,
        g: 260, drag: 0.985, life: 2.4 + Math.random() * 1.4, max: 3.8, size: 2.2 + Math.random() * 2,
        color: cols[i % 4], confetti: true, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 20,
      });
    }
  }

  // ---------- floaters (DOM, pooled) ----------
  injectStyle() {
    if (typeof document === 'undefined' || document.getElementById('mc-scene-style')) return;
    const st = document.createElement('style');
    st.id = 'mc-scene-style';
    st.textContent = `
.floater{position:absolute;left:0;top:0;pointer-events:none;white-space:nowrap;z-index:3;font-family:${FONT_TEXT};font-weight:700;font-size:13px;letter-spacing:.02em;color:var(--mc-ivory,#f3e6c8);text-shadow:0 1px 0 rgba(0,0,0,.85),0 0 6px rgba(0,0,0,.7);will-change:transform,opacity;}
.floater.harm{color:var(--mc-glow,#ffd98a);}
.floater.gold{color:#ffd45a;font-size:15px;text-shadow:0 1px 0 #3a2200,0 0 10px rgba(255,190,60,.8);}
.floater.chord{font-family:${FONT_DECO};font-weight:400;font-size:22px;letter-spacing:.06em;color:#ffe29a;text-shadow:0 2px 0 #3b2400,0 0 14px rgba(255,200,90,.9),0 0 30px rgba(255,170,60,.5);}
.floater.big{font-size:26px;}`;
    document.head.prepend(st);
  }

  floater(x, y, text, cls) {
    const host = this.floatersEl;
    if (!host || typeof host.appendChild !== 'function') return;
    let el = this.pool.find((p) => !p.busy);
    if (!el) {
      if (this.pool.length >= 40) return;
      const d = document.createElement('div');
      d.style.animation = 'none'; d.style.position = 'absolute'; d.style.left = '0'; d.style.top = '0';
      host.appendChild(d);
      el = { el: d, busy: false };
      this.pool.push(el);
    }
    const th = this.theme;
    if (th) { host.style.setProperty('--mc-glow', th.glow); host.style.setProperty('--mc-ivory', th.ivory); }
    el.busy = true; this.alive++;
    const d = el.el;
    d.className = `floater ${cls}`.trim();
    d.textContent = text;
    const { scale, ox, oy } = this.view;
    const px = ox + x * scale; const py = oy + y * scale;
    const big = cls.includes('chord');
    const rise = big ? 46 : 30;
    const dur = big ? 1700 : 950;
    const drift = big ? 0 : (Math.random() - 0.5) * 14;
    d.style.display = 'block';
    const kf = big ? [
      { transform: `translate(${px}px, ${py}px) translate(-50%, -50%) scale(0.4)`, opacity: 0 },
      { transform: `translate(${px}px, ${py - 8}px) translate(-50%, -50%) scale(1.15)`, opacity: 1, offset: 0.15 },
      { transform: `translate(${px}px, ${py - 16}px) translate(-50%, -50%) scale(1)`, opacity: 1, offset: 0.6 },
      { transform: `translate(${px}px, ${py - rise}px) translate(-50%, -50%) scale(1)`, opacity: 0 },
    ] : [
      { transform: `translate(${px}px, ${py}px) translate(-50%, -50%) scale(0.7)`, opacity: 0 },
      { transform: `translate(${px + drift * 0.3}px, ${py - 8}px) translate(-50%, -50%) scale(1.05)`, opacity: 1, offset: 0.18 },
      { transform: `translate(${px + drift}px, ${py - rise}px) translate(-50%, -50%) scale(0.95)`, opacity: 0 },
    ];
    const done = () => { if (el.busy) { el.busy = false; this.alive--; d.style.display = 'none'; } };
    if (d.animate) {
      const an = d.animate(kf, { duration: dur, easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'forwards' });
      an.onfinish = done;
    } else { d.style.transform = kf[1].transform; setTimeout(done, dur); }
  }

  // ---------- theme ----------
  curTheme() {
    if (this.fade >= 1 || !this.themeFrom) return this.theme;
    const t = Math.round(ease(this.fade) * 20) / 20; // quantized so strings are reused
    if (this._lt && this._ltT === t && this._ltTo === this.theme.id) return this._lt;
    this._lt = lerpTheme(this.themeFrom, this.theme, t); this._ltT = t; this._ltTo = this.theme.id;
    return this._lt;
  }

  // ---------- sprites ----------
  buildSprites(th, k) {
    const S = {};
    const sh = { blur: 2.2, dx: 1.3, dy: 2.2, color: 'rgba(0,0,0,0.55)' };
    S.bell = sprite(k, 24, 32, (c) => drawBell(c, th), sh);
    S.marimbaP = sprite(k, 44, 26, (c) => drawMarimba(c, th, 1), sh);
    S.marimbaN = sprite(k, 44, 26, (c) => drawMarimba(c, th, -1), sh);
    S.harp = sprite(k, 30, 30, (c) => drawHarp(c, th), sh);
    S.harpFrame = sprite(k, 30, 30, (c) => harpFrame(c, th));
    S.drum = sprite(k, 30, 32, (c) => drawDrum(c, th), sh);
    S.gong = sprite(k, 46, 52, (c) => drawGong(c, th), sh);
    S.gongDisc = sprite(k, 30, 30, (c) => drawGong(c, th, false));
    for (const n of ['bell', 'marimbaP', 'marimbaN', 'harp']) S[`${n}Dim`] = dimmed(S[n], 0.42, th.wood2);
    S.pin = sprite(k, 12, 12, (c) => drawPin(c, th), { blur: 1, dx: 0.6, dy: 1, color: 'rgba(0,0,0,0.6)' });
    S.steel = sprite(k, 12, 12, (c) => drawMarble(c, 'steel', th));
    S.gold = sprite(k, 12, 12, (c) => drawMarble(c, 'gold', th));
    S.pearl = sprite(k, 12, 12, (c) => drawMarble(c, 'pearl', th));
    S.shadow = sprite(k, 18, 18, (c) => {
      const g = c.createRadialGradient(0, 0, 0, 0, 0, 7.5); g.addColorStop(0, 'rgba(0,0,0,0.5)'); g.addColorStop(0.55, 'rgba(0,0,0,0.25)'); g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g; c.beginPath(); c.ellipse(0, 0, 7.5, 6.5, 0, 0, TAU); c.fill();
    });
    S.lamp = sprite(k, 18, 18, (c) => {
      const g = c.createRadialGradient(-1.4, -1.6, 0.2, 0, 0, 5);
      g.addColorStop(0, '#ffffff'); g.addColorStop(0.35, th.glow); g.addColorStop(1, shade(th.glow, -0.35));
      c.fillStyle = g; c.beginPath(); c.arc(0, 0, 4.6, 0, TAU); c.fill();
    });
    S.lampDown = sprite(k, 18, 18, (c) => {
      const g = c.createRadialGradient(-1.4, -1.6, 0.2, 0, 0, 5);
      g.addColorStop(0, '#ffffff'); g.addColorStop(0.35, mix(th.accent, '#ffffff', 0.35)); g.addColorStop(1, shade(th.accent, -0.2));
      c.fillStyle = g; c.beginPath(); c.arc(0, 0, 4.6, 0, TAU); c.fill();
    });
    // hopper carriage
    S.hopBack = sprite(k, 44, 40, (c) => this.drawHopperBack(c, th), null, 0, 0);
    S.hopFront = sprite(k, 44, 40, (c) => this.drawHopperFront(c, th), { blur: 2, dx: 1, dy: 2, color: 'rgba(0,0,0,0.5)' });
    // glows (blurred, so they scale freely)
    S.g = {
      glow: glowSprite(th.glow, 0.5), gold: glowSprite('#ffc94a', 0.7), ivory: glowSprite(th.ivory, 0.3), accent: glowSprite(th.accent, 0.4),
      warm: glowSprite(mix(th.glow, '#ff9a40', 0.4), 0.3), pearl: glowSprite('#e9e4ff', 0.6), green: glowSprite('#6fe38a', 0.2), red: glowSprite('#ff5a5a', 0.2),
      halo: glowSprite(th.glow, 0),
    };
    // small versions for particles (cheaper to blend)
    S.p = {};
    for (const [name, spr] of Object.entries(S.g)) { const cv = canvas(20, 20); cv.getContext('2d').drawImage(spr.cv, 0, 0, 20, 20); S.p[name] = { cv }; }
    // flat colors for rings
    S.col = { glow: th.glow, gold: '#ffd25a', ivory: th.ivory, accent: th.accent, warm: mix(th.glow, '#ff9a40', 0.4), pearl: '#efe8ff' };
    // note glyphs
    S.glyph = ['♪', '♫'].map((ch) => sprite(k, 14, 16, (c) => {
      c.font = `12px ${FONT_TEXT}`; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.shadowColor = rgba(th.glow, 0.9); c.shadowBlur = 3 * k;
      c.fillStyle = mix(th.glow, '#ffffff', 0.4); c.fillText(ch, 0, 0.5);
    }));
    // confetti colors
    S.conf = { gold: '#ffd25a', ivory: th.ivory, accent: th.accent, glow: th.glow };
    S.k = k;
    return S;
  }

  plaque(name, on, th) {
    const key = `${name}|${on ? 1 : 0}`;
    let p = this.plaques.get(key);
    if (p) return p;
    const k = this.sprites.k;
    const fs = 7.4;
    const tmp = canvas(4, 4).getContext('2d');
    tmp.font = `700 ${fs * k}px ${FONT_TEXT}`;
    const tw = tmp.measureText(name).width / k;
    const w = Math.max(10, tw + 5); const h = 9.2;
    p = sprite(k, w + 3, h + 3, (c) => {
      roundRect(c, -w / 2, -h / 2, w, h, 2.2);
      if (on) {
        const g = c.createLinearGradient(0, -h / 2, 0, h / 2);
        g.addColorStop(0, mix(th.ivory, '#ffffff', 0.5)); g.addColorStop(1, mix(th.ivory, th.glow, 0.45));
        c.fillStyle = g; c.fill();
        c.strokeStyle = th.brass; c.lineWidth = 0.7; c.stroke();
      } else {
        c.fillStyle = rgba(shade(th.wood2, -0.35), 0.88); c.fill();
        c.strokeStyle = rgba(th.brass2, 0.9); c.lineWidth = 0.5; c.stroke();
      }
      c.font = `700 ${fs}px ${FONT_TEXT}`; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillStyle = on ? th.ink : rgba(th.ivory, 0.78);
      c.fillText(name, 0, 0.55);
    }, on ? { blur: 1.2, dx: 0.4, dy: 0.8, color: 'rgba(0,0,0,0.55)' } : null);
    this.plaques.set(key, p);
    return p;
  }

  drawHopperBack(c, th) {
    // trolley on the rail and the hanger rods
    c.translate(0, -18);
    c.strokeStyle = th.brassLo; c.lineWidth = 1; c.lineCap = 'round';
    c.beginPath(); c.moveTo(-2, RAIL_Y + 2); c.lineTo(-15, RIM_Y - 1); c.moveTo(2, RAIL_Y + 2); c.lineTo(15, RIM_Y - 1); c.stroke();
    c.fillStyle = brassGrad(c, th, -6, 0, 6, 0); roundRect(c, -6, RAIL_Y - 2.4, 12, 5.2, 1.4); c.fill();
    c.strokeStyle = rgba(th.ink, 0.8); c.lineWidth = 0.45; c.stroke();
    for (const x of [-3.6, 3.6]) { c.fillStyle = th.brassDeep; c.beginPath(); c.arc(x, RAIL_Y - 2.4, 1.6, 0, TAU); c.fill(); c.fillStyle = th.brassHi; c.beginPath(); c.arc(x, RAIL_Y - 2.4, 0.6, 0, TAU); c.fill(); }
    // funnel interior
    const g = c.createLinearGradient(0, RIM_Y - 4, 0, RIM_Y + 4);
    g.addColorStop(0, shade(th.wood2, -0.6)); g.addColorStop(1, shade(th.wood2, -0.2));
    c.fillStyle = g; c.beginPath(); c.ellipse(0, RIM_Y, 17, 3.8, 0, 0, TAU); c.fill();
  }

  drawHopperFront(c, th) {
    c.translate(0, -18);
    const body = new Path2D();
    body.moveTo(-17.4, RIM_Y); body.bezierCurveTo(-17, RIM_Y + 6, -6, RIM_Y + 8, -4.4, RIM_Y + 11); body.lineTo(-3, RIM_Y + 15.5);
    body.lineTo(3, RIM_Y + 15.5); body.lineTo(4.4, RIM_Y + 11); body.bezierCurveTo(6, RIM_Y + 8, 17, RIM_Y + 6, 17.4, RIM_Y);
    body.ellipse(0, RIM_Y, 17.4, 3.9, 0, 0, Math.PI, false);
    body.closePath();
    c.fillStyle = brassGrad(c, th, -17, 0, 17, 0); c.fill(body);
    const vg = c.createLinearGradient(0, RIM_Y, 0, RIM_Y + 15);
    vg.addColorStop(0, 'rgba(255,255,255,0.15)'); vg.addColorStop(1, 'rgba(0,0,0,0.3)');
    c.fillStyle = vg; c.fill(body);
    // engraved chevrons
    c.strokeStyle = rgba(th.brassDeep, 0.75); c.lineWidth = 0.5;
    for (const dy of [4.2, 6.6]) { c.beginPath(); c.moveTo(-9, RIM_Y + dy - 1.4); c.lineTo(0, RIM_Y + dy + 2); c.lineTo(9, RIM_Y + dy - 1.4); c.stroke(); }
    // rim lip
    c.strokeStyle = th.brassHi; c.lineWidth = 1.2;
    c.beginPath(); c.ellipse(0, RIM_Y, 17.2, 3.8, 0, 0, Math.PI); c.stroke();
    c.strokeStyle = rgba(th.ink, 0.85); c.lineWidth = 0.55; c.stroke(body);
    c.beginPath(); c.ellipse(0, RIM_Y, 17.4, 3.9, 0, Math.PI, TAU); c.stroke();
  }

  // ---------- static layers ----------
  buildLayers(th) {
    const W = this.canvas.width; const H = this.canvas.height;
    const back = canvas(W, H); const front = canvas(W, H); const rays = canvas(W, H);
    const { scale, ox, oy } = this.view; const d = this.dpr;
    const toW = (c) => c.setTransform(scale * d, 0, 0, scale * d, ox * d, oy * d);
    // ---- backdrop (CSS px)
    let c = back.getContext('2d');
    c.setTransform(d, 0, 0, d, 0, 0);
    const cw = this.cssW; const ch = this.cssH;
    const sx = ox + 180 * scale; const sy = oy + -14 * scale; // sunburst origin: above the board's top centre
    const big = Math.hypot(cw, ch);
    let g = c.createRadialGradient(sx, sy + 120 * scale, 0, sx, sy + 120 * scale, big * 0.75);
    g.addColorStop(0, th.bg2); g.addColorStop(0.45, th.bg1); g.addColorStop(1, th.bg0);
    c.fillStyle = g; c.fillRect(0, 0, cw, ch);
    // floor glow under the board
    g = c.createRadialGradient(sx, oy + 600 * scale, 0, sx, oy + 600 * scale, 420 * scale);
    g.addColorStop(0, rgba(th.glow, 0.12)); g.addColorStop(1, rgba(th.glow, 0));
    c.fillStyle = g; c.fillRect(0, 0, cw, ch);
    const sunburst = (ctx, alphaFill, alphaLine, color) => {
      const n = 40;
      const rg = ctx.createRadialGradient(sx, sy, 20 * scale, sx, sy, big);
      rg.addColorStop(0, rgba(color, alphaFill)); rg.addColorStop(0.35, rgba(color, alphaFill * 0.55)); rg.addColorStop(0.75, rgba(color, alphaFill * 0.15)); rg.addColorStop(1, rgba(color, 0));
      ctx.fillStyle = rg;
      for (let i = 0; i < n; i += 2) {
        const a0 = (i / n) * TAU; const a1 = ((i + 1) / n) * TAU;
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.arc(sx, sy, big, a0, a1); ctx.closePath(); ctx.fill();
      }
      const lg = ctx.createRadialGradient(sx, sy, 0, sx, sy, big * 0.9);
      lg.addColorStop(0, rgba(color, alphaLine)); lg.addColorStop(1, rgba(color, 0));
      ctx.strokeStyle = lg; ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < n * 2; i++) { const a = (i / (n * 2)) * TAU; ctx.moveTo(sx, sy); ctx.lineTo(sx + Math.cos(a) * big, sy + Math.sin(a) * big); }
      ctx.stroke();
    };
    // spotlight behind the cabinet top
    g = c.createRadialGradient(sx, sy + 60 * scale, 0, sx, sy + 60 * scale, 380 * scale);
    g.addColorStop(0, rgba(th.glow, 0.16)); g.addColorStop(0.5, rgba(th.brass, 0.06)); g.addColorStop(1, rgba(th.brass, 0));
    c.fillStyle = g; c.fillRect(0, 0, cw, ch);
    sunburst(c, 0.07, 0.16, mix(th.brass, th.bg2, 0.25));
    // concentric deco arcs (a proscenium halo)
    c.lineWidth = 1.2;
    for (let i = 0; i < 4; i++) {
      const r = (250 + i * 26) * scale;
      c.strokeStyle = rgba(th.brass, 0.32 - i * 0.06);
      c.beginPath(); c.arc(sx, sy + 40 * scale, r, Math.PI * 1.02, Math.PI * 1.98); c.stroke();
    }
    // stepped outlines around the frame
    c.save(); c.translate(ox, oy); c.scale(scale, scale);
    for (let i = 1; i <= 3; i++) {
      const p = i * 7;
      c.strokeStyle = rgba(th.brass, 0.42 - i * 0.1); c.lineWidth = 1.1 / scale;
      steppedRect(c, FRAME.x0 - p, FRAME.y0 - p, FRAME.x1 + p, FRAME.y1 + p, 8 + i * 2); c.stroke();
    }
    c.restore();
    // chevron columns in the side margins
    const marginL = ox + FRAME.x0 * scale - 30; // css px of empty space to the left of the frame
    if (marginL > 40) {
      const colW = Math.min(90, marginL * 0.5);
      for (const cx of [marginL / 2, cw - marginL / 2]) {
        c.strokeStyle = rgba(th.brass, 0.13); c.lineWidth = 1.4;
        for (let y = 30; y < ch - 10; y += 18) {
          c.beginPath(); c.moveTo(cx - colW / 2, y); c.lineTo(cx, y + 10); c.lineTo(cx + colW / 2, y); c.stroke();
        }
        c.strokeStyle = rgba(th.brass, 0.22); c.lineWidth = 1;
        c.beginPath(); c.moveTo(cx - colW / 2 - 8, 0); c.lineTo(cx - colW / 2 - 8, ch); c.moveTo(cx + colW / 2 + 8, 0); c.lineTo(cx + colW / 2 + 8, ch); c.stroke();
      }
    }
    // stage floor: a darker band at the bottom
    g = c.createLinearGradient(0, ch * 0.78, 0, ch);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.35)');
    c.fillStyle = g; c.fillRect(0, 0, cw, ch);
    // vignette
    g = c.createRadialGradient(cw / 2, ch / 2, Math.min(cw, ch) * 0.35, cw / 2, ch / 2, big * 0.62);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.62)');
    c.fillStyle = g; c.fillRect(0, 0, cw, ch);

    // ---- the board (world units)
    toW(c);
    this.drawFrame(c, th);
    this.drawPanel(c, th);
    this.drawColumns(c, th);
    this.drawRailAndTrough(c, th);
    // grain over everything
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = c.createPattern(this.noise(), 'repeat');
    c.globalAlpha = 1; c.fillRect(0, 0, W, H);

    // ---- front layer
    const f = front.getContext('2d');
    toW(f);
    this.drawFront(f, th);

    // ---- rays (additive, pulses on the beat)
    const r = rays.getContext('2d');
    r.setTransform(d, 0, 0, d, 0, 0);
    sunburst(r, 0.22, 0.3, th.glow);
    const rg = r.createRadialGradient(sx, sy, 0, sx, sy, 340 * scale);
    rg.addColorStop(0, rgba(th.glow, 0.5)); rg.addColorStop(1, rgba(th.glow, 0));
    r.fillStyle = rg; r.fillRect(0, 0, cw, ch);
    toW(r);
    r.globalCompositeOperation = 'destination-out';
    r.fillStyle = '#000'; steppedRect(r, FRAME.x0, FRAME.y0, FRAME.x1, FRAME.y1, 6); r.fill();
    r.globalCompositeOperation = 'source-over';
    r.strokeStyle = rgba(th.glow, 0.9); r.lineWidth = 1.4;
    steppedRect(r, FRAME.x0 + 0.7, FRAME.y0 + 0.7, FRAME.x1 - 0.7, FRAME.y1 - 0.7, 6); r.stroke();
    r.strokeStyle = rgba(th.glow, 0.5); r.lineWidth = 1;
    r.strokeRect(-0.5, -0.5, 361, 561);
    return { back, front, rays };
  }

  noise() {
    if (this._noise) return this._noise;
    const n = 160; const cv = canvas(n, n); const c = cv.getContext('2d');
    const img = c.createImageData(n, n); const R = rng(7);
    for (let i = 0; i < n * n; i++) {
      const v = R() < 0.5 ? 0 : 255;
      img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = Math.floor(R() * 14);
    }
    c.putImageData(img, 0, 0);
    this._noise = cv;
    return cv;
  }

  drawFrame(c, th) {
    // drop shadow of the whole cabinet
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.7)'; c.shadowBlur = 28 * this.view.scale * this.dpr; c.shadowOffsetY = 10 * this.view.scale * this.dpr;
    c.fillStyle = th.wood2; steppedRect(c, FRAME.x0, FRAME.y0, FRAME.x1, FRAME.y1, 6); c.fill();
    c.restore();
    // brass band
    c.fillStyle = metal(c, FRAME.x0, FRAME.y0, FRAME.x1, FRAME.y1, th.brassHi, th.brass, th.brassLo, th.brassDeep);
    steppedRect(c, FRAME.x0, FRAME.y0, FRAME.x1, FRAME.y1, 6); c.fill();
    // bevels
    c.strokeStyle = rgba('#ffffff', 0.35); c.lineWidth = 0.6;
    steppedRect(c, FRAME.x0 + 0.6, FRAME.y0 + 0.6, FRAME.x1 - 0.6, FRAME.y1 - 0.6, 6); c.stroke();
    c.strokeStyle = rgba(th.brassDeep, 0.9); c.lineWidth = 0.8;
    steppedRect(c, FRAME.x0 + 2.6, FRAME.y0 + 2.6, FRAME.x1 - 2.6, FRAME.y1 - 2.6, 5); c.stroke();
    // engraved double line
    c.strokeStyle = rgba(th.brassDeep, 0.5); c.lineWidth = 0.4;
    steppedRect(c, FRAME.x0 + 4.2, FRAME.y0 + 4.2, FRAME.x1 - 4.2, FRAME.y1 - 4.2, 4.5); c.stroke();
    // inner lacquer (behind the columns and around the panel)
    const ix0 = FRAME.x0 + 6; const iy0 = FRAME.y0 + 6; const ix1 = FRAME.x1 - 6; const iy1 = FRAME.y1 - 6;
    const g = c.createLinearGradient(0, iy0, 0, iy1);
    g.addColorStop(0, shade(th.wood2, -0.25)); g.addColorStop(1, shade(th.wood2, -0.55));
    c.fillStyle = g; steppedRect(c, ix0, iy0, ix1, iy1, 4); c.fill();
    c.strokeStyle = 'rgba(0,0,0,0.6)'; c.lineWidth = 1; steppedRect(c, ix0 + 0.5, iy0 + 0.5, ix1 - 0.5, iy1 - 0.5, 4); c.stroke();
    // corner fans
    const fan = (x, y, a0) => {
      c.save(); c.translate(x, y);
      c.fillStyle = brassGrad(c, th, -10, -10, 10, 10);
      c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, 13, a0, a0 + Math.PI / 2); c.closePath(); c.fill();
      c.strokeStyle = rgba(th.ink, 0.65); c.lineWidth = 0.5; c.stroke();
      c.strokeStyle = rgba(th.brassDeep, 0.85); c.lineWidth = 0.5;
      for (let i = 1; i < 6; i++) { const a = a0 + (i / 6) * Math.PI / 2; c.beginPath(); c.moveTo(Math.cos(a) * 3, Math.sin(a) * 3); c.lineTo(Math.cos(a) * 12.5, Math.sin(a) * 12.5); c.stroke(); }
      c.beginPath(); c.arc(0, 0, 6.5, a0, a0 + Math.PI / 2); c.stroke();
      c.fillStyle = th.brassHi; c.beginPath(); c.arc(0, 0, 2, 0, TAU); c.fill();
      c.restore();
    };
    fan(FRAME.x0 - 2, FRAME.y0 - 2, 0); fan(FRAME.x1 + 2, FRAME.y0 - 2, Math.PI / 2);
    fan(FRAME.x1 + 2, FRAME.y1 + 2, Math.PI); fan(FRAME.x0 - 2, FRAME.y1 + 2, Math.PI * 1.5);
    // crest on top: a stepped brass plaque with the venue name
    const name = (this.game?.def?.venue || '').toUpperCase();
    c.save();
    const pw = 150; const px0 = 180 - pw / 2;
    c.shadowColor = 'rgba(0,0,0,0.6)'; c.shadowBlur = 6 * this.view.scale * this.dpr; c.shadowOffsetY = 2 * this.view.scale * this.dpr;
    c.fillStyle = brassGrad(c, th, 0, -27, 0, -7);
    c.beginPath();
    c.moveTo(px0, -9); c.lineTo(px0, -18); c.lineTo(px0 + 8, -18); c.lineTo(px0 + 8, -23); c.lineTo(px0 + 22, -23); c.lineTo(px0 + 22, -27);
    c.lineTo(px0 + pw - 22, -27); c.lineTo(px0 + pw - 22, -23); c.lineTo(px0 + pw - 8, -23); c.lineTo(px0 + pw - 8, -18); c.lineTo(px0 + pw, -18); c.lineTo(px0 + pw, -9); c.closePath();
    c.fill(); c.restore();
    c.strokeStyle = rgba(th.ink, 0.7); c.lineWidth = 0.6; c.stroke();
    c.fillStyle = shade(th.wood2, -0.45); roundRect(c, px0 + 14, -21.5, pw - 28, 11.5, 1.5); c.fill();
    c.strokeStyle = rgba(th.brassHi, 0.6); c.lineWidth = 0.5; c.stroke();
    c.textAlign = 'center'; c.textBaseline = 'middle';
    if ('letterSpacing' in c) c.letterSpacing = '0.8px';
    let fsz = 7.4; c.font = `400 ${fsz}px ${FONT_DECO}`;
    const maxW = pw - 34; const mw = c.measureText(name).width;
    if (mw > maxW) { fsz *= maxW / mw; c.font = `400 ${fsz}px ${FONT_DECO}`; }
    c.fillStyle = th.glow; c.shadowColor = rgba(th.glow, 0.7); c.shadowBlur = 4 * this.view.scale * this.dpr;
    c.fillText(name, 180, -15.4);
    c.shadowBlur = 0; if ('letterSpacing' in c) c.letterSpacing = '0px';
    // diamonds flanking the plaque
    c.fillStyle = th.brassHi;
    for (const x of [px0 + 4, px0 + pw - 4]) { c.beginPath(); c.moveTo(x, -16.5); c.lineTo(x + 2, -13.5); c.lineTo(x, -10.5); c.lineTo(x - 2, -13.5); c.closePath(); c.fill(); }
  }

  drawPanel(c, th) {
    c.save();
    c.beginPath(); c.rect(0, 0, WORLD.w, WORLD.h); c.clip();
    // lacquered wood
    let g = c.createRadialGradient(180, 220, 20, 180, 280, 420);
    g.addColorStop(0, shade(th.wood, 0.1)); g.addColorStop(0.6, th.wood); g.addColorStop(1, th.wood2);
    c.fillStyle = g; c.fillRect(0, 0, WORLD.w, WORLD.h);
    // grain
    const R = rng(11);
    for (let i = 0; i < 150; i++) {
      const x0 = R() * WORLD.w; const amp = 2 + R() * 7; const fr = 0.006 + R() * 0.01; const ph = R() * 6;
      c.strokeStyle = R() < 0.5 ? rgba('#000000', 0.05 + R() * 0.07) : rgba(shade(th.wood, 0.4), 0.03 + R() * 0.05);
      c.lineWidth = 0.3 + R() * 1.6;
      c.beginPath();
      for (let y = 0; y <= WORLD.h; y += 14) { const x = x0 + Math.sin(y * fr + ph) * amp + Math.sin(y * fr * 3.1 + ph) * amp * 0.25; if (y === 0) c.moveTo(x, y); else c.lineTo(x, y); }
      c.stroke();
    }
    // marquetry: a diamond lattice through the slots, rosettes under each slot
    c.strokeStyle = rgba(th.brass, 0.09); c.lineWidth = 0.6;
    c.beginPath();
    for (let k = -12; k <= 20; k++) {
      const x = BOARD.x0 + k * BOARD.dx / 2;
      c.moveTo(x, BOARD.y0 - BOARD.dy * 0.5); c.lineTo(x + (BOARD.dx / 2) * 8.5, BOARD.y0 + BOARD.dy * 8);
      c.moveTo(x, BOARD.y0 - BOARD.dy * 0.5); c.lineTo(x - (BOARD.dx / 2) * 8.5, BOARD.y0 + BOARD.dy * 8);
    }
    c.stroke();
    for (let row = 0; row < BOARD.rows; row++) {
      const n = row % 2 ? BOARD.cols - 1 : BOARD.cols;
      for (let col = 0; col < n; col++) {
        const x = BOARD.x0 + col * BOARD.dx + (row % 2 ? BOARD.dx / 2 : 0); const y = BOARD.y0 + row * BOARD.dy;
        c.strokeStyle = rgba(th.ivory, 0.07); c.lineWidth = 0.6; c.beginPath(); c.arc(x, y, 7.5, 0, TAU); c.stroke();
        c.fillStyle = rgba('#000000', 0.18); c.beginPath(); c.arc(x, y, 5.4, 0, TAU); c.fill();
      }
    }
    // inlaid sunburst fan at the bottom
    c.save(); c.translate(180, TROUGH.top);
    for (let i = 0; i < 18; i++) {
      const a0 = Math.PI + (i / 18) * Math.PI; const a1 = Math.PI + ((i + 1) / 18) * Math.PI;
      c.fillStyle = i % 2 ? rgba(th.ivory, 0.035) : rgba('#000000', 0.08);
      c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, 120, a0, a1); c.closePath(); c.fill();
    }
    c.strokeStyle = rgba(th.brass, 0.3); c.lineWidth = 0.8;
    for (const r of [40, 80, 120]) { c.beginPath(); c.arc(0, 0, r, Math.PI, TAU); c.stroke(); }
    c.restore();
    // pinstripe border with stepped corners
    c.strokeStyle = rgba(th.ivory, 0.14); c.lineWidth = 0.6;
    steppedRect(c, 13, 44, 347, 518, 5); c.stroke();
    c.strokeStyle = rgba(th.brass, 0.22);
    steppedRect(c, 15.5, 46.5, 344.5, 515.5, 4); c.stroke();
    // lacquer gloss and depth
    g = c.createLinearGradient(0, 0, WORLD.w, WORLD.h * 0.7);
    g.addColorStop(0, 'rgba(255,255,255,0.07)'); g.addColorStop(0.35, 'rgba(255,255,255,0.025)'); g.addColorStop(0.36, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g; c.fillRect(0, 0, WORLD.w, WORLD.h);
    g = c.createLinearGradient(0, 0, 0, 30); g.addColorStop(0, 'rgba(0,0,0,0.45)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g; c.fillRect(0, 0, WORLD.w, 30);
    // side rails (the walls)
    for (const [x0, x1] of [[0, BOARD.wallL], [BOARD.wallR, WORLD.w]]) {
      c.fillStyle = brassGrad(c, th, x0, 0, x1, 0); c.fillRect(x0, 0, x1 - x0, WORLD.h);
      c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(x0 === 0 ? x1 - 0.8 : x0, 0, 0.8, WORLD.h);
      c.fillStyle = th.brassDeep;
      for (let y = 30; y < WORLD.h - 20; y += 52) { c.beginPath(); c.arc((x0 + x1) / 2, y, 1, 0, TAU); c.fill(); }
    }
    c.restore();
    c.strokeStyle = th.brassDeep; c.lineWidth = 1.2; c.strokeRect(-0.6, -0.6, WORLD.w + 1.2, WORLD.h + 1.2);
    c.strokeStyle = rgba(th.brassHi, 0.6); c.lineWidth = 0.5; c.strokeRect(-1.6, -1.6, WORLD.w + 3.2, WORLD.h + 3.2);
  }

  drawColumns(c, th) {
    // left: fluted pilaster with beat lamps
    const { x0, x1 } = COL_L; const cx = (x0 + x1) / 2;
    let g = c.createLinearGradient(x0, 0, x1, 0);
    g.addColorStop(0, shade(th.wood2, -0.4)); g.addColorStop(0.5, shade(th.wood, -0.1)); g.addColorStop(1, shade(th.wood2, -0.4));
    c.fillStyle = g; c.fillRect(x0, 0, x1 - x0, WORLD.h);
    c.strokeStyle = rgba(th.brass, 0.25); c.lineWidth = 0.6;
    for (const x of [x0 + 4, cx - 3, cx + 3, x1 - 4]) { c.beginPath(); c.moveTo(x, 20); c.lineTo(x, 190); c.moveTo(x, 370); c.lineTo(x, 540); c.stroke(); }
    // chevron stacks
    c.strokeStyle = rgba(th.brass, 0.55); c.lineWidth = 0.8;
    for (const y0 of [196, 352]) for (let i = 0; i < 3; i++) { const y = y0 + i * 4 * (y0 < 300 ? 1 : -1) * -1; c.beginPath(); c.moveTo(x0 + 3, y); c.lineTo(cx, y + 4); c.lineTo(x1 - 3, y); c.stroke(); }
    // lamp bezels
    for (const y of LAMPS) {
      c.fillStyle = brassGrad(c, th, cx - 7, y - 7, cx + 7, y + 7);
      c.beginPath(); c.arc(cx, y, 7, 0, TAU); c.fill();
      c.strokeStyle = rgba(th.ink, 0.8); c.lineWidth = 0.5; c.stroke();
      const lg = c.createRadialGradient(cx - 1.5, y - 1.5, 0.5, cx, y, 5);
      lg.addColorStop(0, shade(th.wood2, 0.15)); lg.addColorStop(1, shade(th.wood2, -0.6));
      c.fillStyle = lg; c.beginPath(); c.arc(cx, y, 5, 0, TAU); c.fill();
    }
    c.font = `600 5px ${FONT_TEXT}`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = rgba(th.brass, 0.7);
    c.fillText('BEAT', cx, LAMPS[0] - 14);
    // brass caps top and bottom
    for (const y of [8, WORLD.h - 14]) {
      c.fillStyle = brassGrad(c, th, x0, y, x1, y + 6); c.fillRect(x0, y, x1 - x0, 6);
      c.strokeStyle = rgba(th.ink, 0.6); c.lineWidth = 0.4; c.strokeRect(x0, y, x1 - x0, 6);
    }
    // right: the lift shaft (back of the glass tube)
    const L0 = COL_R.x0 + 4; const L1 = COL_R.x1 - 4;
    g = c.createLinearGradient(L0, 0, L1, 0);
    g.addColorStop(0, 'rgba(0,0,0,0.75)'); g.addColorStop(0.5, rgba(shade(th.wood2, -0.3), 0.9)); g.addColorStop(1, 'rgba(0,0,0,0.75)');
    c.fillStyle = g; c.fillRect(L0, LIFT_TOP - 4, L1 - L0, LIFT_BOT - LIFT_TOP + 8);
    c.fillStyle = rgba(th.glow, 0.05); c.fillRect(L0 + 2, LIFT_TOP, L1 - L0 - 4, LIFT_BOT - LIFT_TOP);
    // elbow from the trough into the lift
    c.fillStyle = 'rgba(0,0,0,0.65)';
    c.fillRect(WORLD.w - 2, TROUGH.top + 2, L1 - WORLD.w + 2, TROUGH.lip - TROUGH.top + 8);
  }

  drawRailAndTrough(c, th) {
    // hopper rail
    c.fillStyle = 'rgba(0,0,0,0.4)'; c.fillRect(12, RAIL_Y + 1, 336, 3);
    c.fillStyle = brassGrad(c, th, 0, RAIL_Y - 1.6, 0, RAIL_Y + 1.6); c.fillRect(10, RAIL_Y - 1.4, 340, 2.8);
    c.strokeStyle = rgba(th.ink, 0.6); c.lineWidth = 0.35; c.strokeRect(10, RAIL_Y - 1.4, 340, 2.8);
    for (const x of [10, 350]) { c.fillStyle = brassGrad(c, th, x - 3, 0, x + 3, 0); roundRect(c, x - 3, RAIL_Y - 3.4, 6, 6.8, 1); c.fill(); c.strokeStyle = rgba(th.ink, 0.7); c.stroke(); }
    // trough interior
    const g = c.createLinearGradient(0, TROUGH.top, 0, TROUGH.keys);
    g.addColorStop(0, rgba(shade(th.wood2, -0.6), 0.6)); g.addColorStop(0.6, shade(th.wood2, -0.7)); g.addColorStop(1, shade(th.wood2, -0.5));
    c.fillStyle = g; c.fillRect(BOARD.wallL, TROUGH.top, BOARD.wallR - BOARD.wallL, TROUGH.keys - TROUGH.top);
    c.fillStyle = brassGrad(c, th, 0, TROUGH.top - 1.5, 0, TROUGH.top + 1.5); c.fillRect(BOARD.wallL, TROUGH.top - 1.2, BOARD.wallR - BOARD.wallL, 2.2);
  }

  drawFront(c, th) {
    // trough lip
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.6)'; c.shadowBlur = 4 * this.view.scale * this.dpr; c.shadowOffsetY = -1 * this.view.scale * this.dpr;
    c.fillStyle = brassGrad(c, th, 0, TROUGH.lip, 0, TROUGH.keys); c.fillRect(0, TROUGH.lip, WORLD.w, TROUGH.keys - TROUGH.lip);
    c.restore();
    c.strokeStyle = rgba(th.ink, 0.7); c.lineWidth = 0.4; c.strokeRect(0, TROUGH.lip, WORLD.w, TROUGH.keys - TROUGH.lip);
    // engraved chevrons along the lip
    c.strokeStyle = rgba(th.brassDeep, 0.7); c.lineWidth = 0.45;
    c.beginPath();
    for (let x = 8; x < 352; x += 8) { c.moveTo(x, TROUGH.lip + 2.4); c.lineTo(x + 4, TROUGH.lip + 5.8); c.lineTo(x + 8, TROUGH.lip + 2.4); }
    c.stroke();
    // keyboard
    const ky = TROUGH.keys; const kh = TROUGH.bot - ky;
    c.fillStyle = shade(th.wood2, -0.7); c.fillRect(0, ky, WORLD.w, kh);
    for (let i = 0; i < KEY_N; i++) {
      const x = KEY_X0 + i * KEY_W;
      const kg = c.createLinearGradient(0, ky, 0, ky + kh);
      kg.addColorStop(0, shade(th.ivory, -0.12)); kg.addColorStop(0.2, th.ivory); kg.addColorStop(1, shade(th.ivory, -0.22));
      c.fillStyle = kg; roundRect(c, x + 0.35, ky + 0.2, KEY_W - 0.7, kh - 0.6, 0.8); c.fill();
    }
    c.fillStyle = '#121010';
    for (let i = 0; i < KEY_N - 1; i++) {
      const n = i % 7; if (n === 2 || n === 6) continue;
      const x = KEY_X0 + (i + 1) * KEY_W;
      const bg = c.createLinearGradient(0, ky, 0, ky + kh * 0.6);
      bg.addColorStop(0, '#3a3436'); bg.addColorStop(1, '#0c0a0b');
      c.fillStyle = bg; roundRect(c, x - KEY_W * 0.3, ky, KEY_W * 0.6, kh * 0.6, 0.6); c.fill();
    }
    // lift glass (front)
    const L0 = COL_R.x0 + 4; const L1 = COL_R.x1 - 4;
    let g = c.createLinearGradient(L0, 0, L1, 0);
    g.addColorStop(0, 'rgba(255,255,255,0.10)'); g.addColorStop(0.18, 'rgba(255,255,255,0.32)'); g.addColorStop(0.3, 'rgba(255,255,255,0.04)');
    g.addColorStop(0.8, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(255,255,255,0.12)');
    c.fillStyle = g; c.fillRect(L0, LIFT_TOP - 4, L1 - L0, LIFT_BOT - LIFT_TOP + 8);
    c.strokeStyle = rgba(th.brassLo, 0.9); c.lineWidth = 0.6; c.strokeRect(L0, LIFT_TOP - 4, L1 - L0, LIFT_BOT - LIFT_TOP + 8);
    // brass bands
    for (let y = 60; y < LIFT_BOT - 10; y += 70) {
      c.fillStyle = brassGrad(c, th, L0 - 2, 0, L1 + 2, 0); c.fillRect(L0 - 1.5, y, L1 - L0 + 3, 3.2);
      c.strokeStyle = rgba(th.ink, 0.6); c.lineWidth = 0.35; c.strokeRect(L0 - 1.5, y, L1 - L0 + 3, 3.2);
    }
    // bottom elbow and top cap
    c.fillStyle = brassGrad(c, th, 0, LIFT_BOT, 0, LIFT_BOT + 8);
    c.fillRect(L0 - 2.5, LIFT_BOT, L1 - L0 + 5, 7);
    c.strokeStyle = rgba(th.ink, 0.6); c.strokeRect(L0 - 2.5, LIFT_BOT, L1 - L0 + 5, 7);
    c.fillStyle = brassGrad(c, th, L0 - 3, 0, L1 + 3, 0);
    c.beginPath(); c.moveTo(L0 - 3, LIFT_TOP + 2); c.lineTo(L0 - 3, LIFT_TOP - 6); c.arc(LIFT_X, LIFT_TOP - 6, (L1 - L0) / 2 + 3, Math.PI, TAU); c.lineTo(L1 + 3, LIFT_TOP + 2); c.closePath(); c.fill();
    c.strokeStyle = rgba(th.ink, 0.7); c.lineWidth = 0.45; c.stroke();
    c.fillStyle = th.brassHi; c.beginPath(); c.arc(LIFT_X, LIFT_TOP - 16, 1.6, 0, TAU); c.fill();
  }

  // ---------- live drawing ----------
  drawLamps(c, game, th, S) {
    const cx = (COL_L.x0 + COL_L.x1) / 2;
    const cur = ((game.beat % 4) + 4) % 4;
    const ph = game.beatPhase || 0;
    c.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 4; i++) {
      const on = i === cur;
      const a = on ? 1 - ph * 0.55 : 0.12;
      c.globalAlpha = a;
      blit(c, i === 0 ? S.lampDown : S.lamp, cx, LAMPS[i]);
      if (on) { c.globalAlpha = a * 0.7; blitSized(c, i === 0 ? S.g.accent : S.g.glow, cx, LAMPS[i], 34); }
    }
    c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
  }

  drawResonance(c, game, th, S) {
    const target = game.resonance > 0 ? 1 : 0;
    this.fx.res += (target - this.fx.res) * 0.08;
    const a = this.fx.res * (0.55 + 0.15 * Math.sin(this.time * 6)) + this.fx.resHit * 0.4;
    if (a < 0.01) return;
    c.globalCompositeOperation = 'lighter';
    c.globalAlpha = Math.min(1, a * 0.42);
    c.drawImage(S.g.warm.cv, -20, 40, 400, 480);
    c.globalAlpha = Math.min(1, a * 0.7);
    c.strokeStyle = S.col.warm; c.lineWidth = 2.4; c.strokeRect(9, 1.5, WORLD.w - 18, WORLD.h - 3);
    c.globalAlpha = Math.min(1, a * 0.3); c.lineWidth = 6; c.strokeRect(11, 3, WORLD.w - 22, WORLD.h - 6);
    c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
  }

  drawPins(c, game, th, S) {
    const tool = this.ui.tool;
    let ok = false;
    if (tool) ok = game.unlocked(tool) && game.notes >= game.instCost(tool);
    for (const s of game.slots) {
      if (s.inst) continue;
      const fx = this.slotFx[s.i];
      blit(c, S.pin, s.x, s.y);
      if (fx && fx.ping > 0) { c.globalCompositeOperation = 'lighter'; c.globalAlpha = fx.ping * 0.8; blitSized(c, S.g.warm, s.x, s.y, 16); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over'; }
    }
    if (tool) {
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 4);
      c.strokeStyle = ok ? 'rgba(130,235,150,0.9)' : 'rgba(255,110,100,0.6)';
      c.lineWidth = 0.8; c.globalAlpha = 0.25 + pulse * 0.35;
      c.setLineDash([2, 2]); c.lineDashOffset = -this.time * 6;
      c.beginPath();
      for (const s of game.slots) { if (s.inst) continue; c.moveTo(s.x + 7, s.y); c.arc(s.x, s.y, 7, 0, TAU); }
      c.stroke(); c.setLineDash([]); c.globalAlpha = 1;
    }
  }

  drawRipples(c, th) {
    const S = this.sprites;
    if (!this.ripples.length) return;
    c.globalCompositeOperation = 'lighter';
    for (const r of this.ripples) {
      if (r.t < 0) continue;
      const t = ease(r.t);
      c.globalAlpha = (1 - r.t) * 0.8;
      c.strokeStyle = S.col[r.color] || S.col.glow; c.lineWidth = r.w * (1 - r.t * 0.6);
      c.beginPath(); c.arc(r.x, r.y, r.r0 + (r.r1 - r.r0) * t, 0, TAU); c.stroke();
    }
    c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
  }

  drawHalos(c, game, th, S) {
    const chord = game.chord;
    const beat = 0.75 + 0.25 * (1 - (game.beatPhase || 0));
    c.globalCompositeOperation = 'lighter';
    for (const s of game.slots) {
      if (!s.inst) continue;
      const inst = INSTRUMENTS[s.inst];
      const fx = this.slotFx[s.i];
      const r = inst.shape === 'bar' ? inst.half + 6 : inst.r + 7;
      if (inst.pitched && chord.includes(s.degree % 7)) {
        c.globalAlpha = 0.32 * beat;
        blitSized(c, S.g.halo, s.x, s.y, r * 3.2);
      }
      if (s.flash > 0.02) {
        c.globalAlpha = Math.min(1, s.flash * (s.inst === 'gong' ? 0.6 : 0.9));
        const gs = fx && fx.gold ? S.g.gold : fx && fx.inChord === false ? S.g.ivory : S.g.glow;
        blitSized(c, gs, s.x, s.y, r * (2.6 + (1 - s.flash) * 1.4) * (s.inst === 'gong' ? 1.15 : 1));
      }
    }
    c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
  }

  drawShadows(c, game, S) {
    c.globalAlpha = 0.85;
    for (const m of game.marbles) blit(c, S.shadow, m.x + 2.2, m.y + 3.4);
    c.globalAlpha = 1;
  }

  drawInstruments(c, game, th, S) {
    const chord = game.chord;
    for (const s of game.slots) {
      if (!s.inst) continue;
      const inst = INSTRUMENTS[s.inst];
      const fx = this.slotFx[s.i];
      const on = !inst.pitched || chord.includes(s.degree % 7);
      let spr;
      switch (s.inst) {
        case 'bell': spr = on ? S.bell : S.bellDim; break;
        case 'marimba': spr = s.tilt > 0 ? (on ? S.marimbaP : S.marimbaPDim) : (on ? S.marimbaN : S.marimbaNDim); break;
        case 'harp': spr = on ? S.harp : S.harpDim; break;
        case 'drum': spr = S.drum; break;
        default: spr = S.gong;
      }
      const ht = fx ? fx.hit : 9; const pt = fx ? fx.pop : 9;
      let sx = 1; let sy = 1; let rot = 0; let dx = 0; let dy = 0;
      if (ht < 1) {
        const e = Math.exp(-ht * 7);
        if (s.inst === 'drum') { const q = Math.cos(ht * 38) * Math.exp(-ht * 9); sx = 1 + q * 0.14; sy = 1 - q * 0.2; dy = q * 1.2; }
        else if (s.inst === 'bell') { rot = Math.sin(ht * 26) * e * 0.32; sx = sy = 1 + e * 0.1; }
        else if (s.inst === 'marimba') { dy = Math.sin(ht * 40) * e * 1.4; sx = sy = 1 + e * 0.06; }
        else if (s.inst === 'harp') { sx = sy = 1 + e * 0.08; }
        else if (s.inst === 'gong') { rot = Math.sin(ht * 9) * e * 0.06; dx = Math.sin(ht * 11) * e * 1.2; }
      }
      if (pt < 0.6) { const p = easeBack(clamp(pt / 0.42, 0, 1)); sx *= p; sy *= p; }
      if (sx !== 1 || sy !== 1 || rot !== 0 || dx !== 0 || dy !== 0) {
        c.save();
        if (s.inst === 'bell') { c.translate(s.x, s.y - 11); c.rotate(rot); c.translate(0, 11); } else { c.translate(s.x + dx, s.y + dy); c.rotate(rot); }
        c.scale(Math.max(0.01, sx), Math.max(0.01, sy));
        if (s.inst === 'gong' && ht < 1) {
          blit(c, S.gong, 0, 0);
          c.globalCompositeOperation = 'lighter';
          c.globalAlpha = Math.exp(-ht * 3) * 0.7;
          c.rotate(ht * 4); blit(c, S.gongDisc, 0, 0);
          c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
        } else blit(c, spr, 0, 0);
        c.restore();
      } else blit(c, spr, s.x, s.y);
      // vibrating harp strings
      if (s.inst === 'harp' && ht < 0.9) {
        const amp = Math.exp(-ht * 4) * 1.3;
        c.globalCompositeOperation = 'lighter';
        c.strokeStyle = on ? S.col.glow : S.col.ivory; c.lineWidth = 0.6; c.globalAlpha = Math.min(1, amp);
        c.beginPath();
        HARP_STRINGS.forEach((x, i) => {
          const off = Math.sin(this.time * 70 + i * 1.7) * amp;
          c.moveTo(s.x + x, s.y - 6); c.quadraticCurveTo(s.x + x * 0.88 + off, s.y, s.x + x * 0.75, s.y + 6.4);
        });
        c.stroke(); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
      }
      if (inst.pitched) {
        const name = NOTE_NAMES[game.midi(s.degree) % 12];
        const p = this.plaque(name, on, th);
        const oy = s.inst === 'marimba' ? 11.5 : s.inst === 'harp' ? 15 : 13.5;
        const ox = s.inst === 'marimba' ? 0 : 0;
        if (fx && fx.tune > 0) { c.save(); c.translate(s.x + ox, s.y + oy); const z = 1 + fx.tune * 0.35; c.scale(z, z); blit(c, p, 0, 0); c.restore(); } else blit(c, p, s.x + ox, s.y + oy);
      }
    }
    // autotune shimmer
    if (this.fx.autotune > 0) {
      c.globalCompositeOperation = 'lighter'; c.globalAlpha = this.fx.autotune;
      c.strokeStyle = S.col.glow; c.lineWidth = 1;
      c.beginPath();
      for (const s of game.slots) { if (!s.inst || !INSTRUMENTS[s.inst].pitched) continue; const r = 10 + (1 - this.fx.autotune) * 8; c.moveTo(s.x + r, s.y); c.arc(s.x, s.y, r, 0, TAU); }
      c.stroke(); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
    }
  }

  drawHighlights(c, game, th, S) {
    const idx = (v) => (v === null || v === undefined ? null : typeof v === 'object' ? v.i : v);
    const hv = idx(this.ui.hover); const sel = idx(this.ui.selected); const tool = this.ui.tool;
    if (hv !== null && game.slots[hv]) {
      const s = game.slots[hv];
      if (tool && !s.inst) {
        const ok = game.canPlace(hv, tool);
        c.globalCompositeOperation = 'lighter'; c.globalAlpha = 0.55;
        blitSized(c, ok ? S.g.green : S.g.red, s.x, s.y, 56);
        c.globalCompositeOperation = 'source-over';
        c.globalAlpha = ok ? 0.75 : 0.4;
        const spr = tool === 'marimba' ? (s.tilt > 0 ? S.marimbaP : S.marimbaN) : S[tool];
        if (spr) blit(c, spr, s.x, s.y);
        c.globalAlpha = 1;
        c.strokeStyle = ok ? '#8af0a0' : '#ff7a6e'; c.lineWidth = 1.1;
        c.setLineDash([3, 2]); c.lineDashOffset = -this.time * 10;
        const r = (INSTRUMENTS[tool].half || INSTRUMENTS[tool].r) + 5;
        c.beginPath(); c.arc(s.x, s.y, r, 0, TAU); c.stroke(); c.setLineDash([]);
      } else if (s.inst && hv !== sel) {
        const inst = INSTRUMENTS[s.inst]; const r = (inst.half || inst.r) + 4.5;
        c.strokeStyle = rgba(th.ivory, 0.55); c.lineWidth = 0.8;
        c.beginPath(); c.arc(s.x, s.y, r, 0, TAU); c.stroke();
      }
    }
    if (sel !== null && game.slots[sel]) {
      const s = game.slots[sel];
      const inst = s.inst ? INSTRUMENTS[s.inst] : null;
      const r = (inst ? (inst.half || inst.r) : 4) + 6 + Math.sin(this.time * 5) * 0.8;
      c.globalCompositeOperation = 'lighter'; c.globalAlpha = 0.5;
      blitSized(c, S.g.glow, s.x, s.y, r * 3);
      c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
      c.strokeStyle = th.glow; c.lineWidth = 1.3;
      c.setLineDash([4, 2.5]); c.lineDashOffset = -this.time * 8;
      c.beginPath(); c.arc(s.x, s.y, r, 0, TAU); c.stroke(); c.setLineDash([]);
      // four deco ticks
      c.strokeStyle = th.brassHi; c.lineWidth = 1.4;
      c.beginPath();
      for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2 + this.time * 0.8; c.moveTo(s.x + Math.cos(a) * (r + 1.5), s.y + Math.sin(a) * (r + 1.5)); c.lineTo(s.x + Math.cos(a) * (r + 4.5), s.y + Math.sin(a) * (r + 4.5)); }
      c.stroke();
    }
  }

  drawTrails(c, game, th, S) {
    const T = this.trails;
    const seen = new Set();
    for (const m of game.marbles) {
      seen.add(m.id);
      let t = T.get(m.id);
      if (!t) { t = { xs: new Float32Array(8), ys: new Float32Array(8), n: 0, gold: m.gold, tap: m.tap }; T.set(m.id, t); }
      if (t.n && Math.abs(t.xs[0] - m.x) + Math.abs(t.ys[0] - m.y) > 40) t.n = 0; // skipped frames: start afresh
      t.xs.copyWithin(1, 0, 7); t.ys.copyWithin(1, 0, 7);
      t.xs[0] = m.x; t.ys[0] = m.y; if (t.n < 8) t.n++;
    }
    for (const id of T.keys()) if (!seen.has(id)) T.delete(id);
    c.globalCompositeOperation = 'lighter'; c.lineCap = 'round'; c.lineJoin = 'round';
    const pass = (filter, len, width, color, alpha) => {
      c.strokeStyle = color; c.lineWidth = width; c.globalAlpha = alpha;
      c.beginPath();
      for (const t of T.values()) {
        if (!filter(t) || t.n < 2) continue;
        const n = Math.min(len, t.n);
        const dx = t.xs[0] - t.xs[n - 1]; const dy = t.ys[0] - t.ys[n - 1];
        if (dx * dx + dy * dy < 9) continue;
        c.moveTo(t.xs[0], t.ys[0]);
        for (let i = 1; i < n; i++) c.lineTo(t.xs[i], t.ys[i]);
      }
      c.stroke();
    };
    const steel = (t) => !t.gold && !t.tap; const gold = (t) => t.gold; const tap = (t) => t.tap;
    pass(steel, 8, 5, th.glow, 0.07); pass(steel, 4, 3, th.ivory, 0.12);
    pass(tap, 8, 5, '#d8d0ff', 0.1); pass(tap, 4, 3, '#ffffff', 0.15);
    pass(gold, 8, 7, '#ffb830', 0.2); pass(gold, 5, 3.5, '#fff0b0', 0.35);
    c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
    // gold marbles shed sparkles
    for (const m of game.marbles) {
      if (m.gold && Math.random() < 0.3 && this.particles.length < 300) {
        this.particles.push({ x: m.x + (Math.random() - 0.5) * 6, y: m.y + (Math.random() - 0.5) * 6, vx: (Math.random() - 0.5) * 20, vy: -10 + Math.random() * 20, g: 30, drag: 0.95, life: 0.5, max: 0.5, size: 1 + Math.random() * 1.6, color: 'gold', spark: true });
      }
    }
  }

  drawMarbles(c, game, S) {
    for (const m of game.marbles) blit(c, m.gold ? S.gold : m.tap ? S.pearl : S.steel, m.x, m.y);
  }

  drawLift(c, game, th, S) {
    // rollers heading to the lift along the trough
    for (const r of this.rollers) blit(c, S.steel, r.x, TROUGH.lip - PHYS.marbleR + 0.5);
    // screw (back half)
    const lt = game.liftTime ? game.liftTime() : 2.4;
    const sp = (LIFT_BOT - LIFT_TOP) / lt;
    const phase = this.time * sp * 0.25;
    const helix = (front) => {
      c.beginPath(); let pen = false;
      for (let y = LIFT_TOP; y <= LIFT_BOT; y += 2) {
        const a = y * 0.25 + phase; const cz = Math.cos(a);
        if ((cz > 0) === front) { const x = LIFT_X + Math.sin(a) * 5.2; if (!pen) { c.moveTo(x, y); pen = true; } else c.lineTo(x, y); } else pen = false;
      }
      c.stroke();
    };
    c.strokeStyle = rgba(th.brassLo, 0.6); c.lineWidth = 0.8; helix(false);
    // marbles riding up
    const n = game.lifting.length;
    for (let i = 0; i < n; i++) {
      const p = clamp(1 - game.lifting[i] / lt, 0, 1);
      const y = LIFT_BOT - 4 - p * (LIFT_BOT - LIFT_TOP - 6);
      c.drawImage(S.steel.cv, LIFT_X - 4.6, y - 4.6, 9.2, 9.2);
    }
    c.strokeStyle = rgba(th.brass, 0.9); c.lineWidth = 0.9; helix(true);
  }

  drawHopper(c, game, th, S) {
    const x = game.hopperX;
    if (this.prevHopX === null) this.prevHopX = x;
    const vx = (x - this.prevHopX) * 60; this.prevHopX = x;
    this.hopTilt += (clamp(-vx * 0.0028, -0.12, 0.12) - this.hopTilt) * 0.1;
    c.save();
    c.translate(x, RAIL_Y);
    c.rotate(this.hopTilt);
    c.translate(0, -RAIL_Y);
    blit(c, S.hopBack, 0, 18);
    // queued marbles heaped in the funnel
    const q = game.queue;
    const spots = [[-10.5, 17.8], [-3.5, 18.6], [3.5, 18.6], [10.5, 17.8], [-7, 13.2], [0, 13.6], [7, 13.2], [-3.5, 8.6], [3.5, 8.6]];
    const shown = Math.min(q, spots.length);
    for (let i = 0; i < shown; i++) c.drawImage(S.steel.cv, spots[i][0] - 3.6, spots[i][1] - 3.6, 7.2, 7.2);
    blit(c, S.hopFront, 0, 18);
    // spout glow on a drop
    if (this.fx.drop > 0) {
      c.globalCompositeOperation = 'lighter'; c.globalAlpha = this.fx.drop;
      blitSized(c, S.g.warm, 0, RIM_Y + 15, 22);
      c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
    }
    // queue count badge
    if (q > 0) {
      const txt = q > 999 ? fmt(q) : String(q);
      c.font = `700 6px ${FONT_TEXT}`; c.textAlign = 'center'; c.textBaseline = 'middle';
      const w = Math.max(9, c.measureText(txt).width + 4);
      c.fillStyle = shade(th.wood2, -0.5); roundRect(c, -w / 2, RIM_Y + 3.6, w, 7, 2); c.fill();
      c.strokeStyle = th.brassHi; c.lineWidth = 0.5; c.stroke();
      c.fillStyle = th.ivory; c.fillText(txt, 0, RIM_Y + 7.4);
    }
    c.restore();
  }

  drawKeys(c, th, S) {
    const ky = TROUGH.keys; const kh = TROUGH.bot - ky;
    let any = false;
    for (let i = 0; i < KEY_N; i++) {
      const v = this.keys[i]; if (v <= 0.01) continue;
      any = true;
      const x = KEY_X0 + i * KEY_W;
      c.fillStyle = `rgba(0,0,0,${v * 0.28})`; c.fillRect(x + 0.35, ky + 0.2, KEY_W - 0.7, kh - 0.6);
    }
    if (!any) return;
    c.globalCompositeOperation = 'lighter';
    for (let i = 0; i < KEY_N; i++) {
      const v = this.keys[i]; if (v <= 0.01) continue;
      c.globalAlpha = v * 0.6; blitSized(c, S.g.glow, KEY_X0 + (i + 0.5) * KEY_W, ky + 2, 20);
    }
    c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
  }

  drawParticles(c, S) {
    if (!this.particles.length && !this.glyphs.length) return;
    c.globalCompositeOperation = 'lighter';
    for (const p of this.particles) {
      if (p.confetti) continue;
      const a = clamp(p.life / p.max, 0, 1);
      c.globalAlpha = a;
      const sz = p.size * (p.spark ? 2.6 : 3) * (0.5 + a * 0.5);
      blitSized(c, S.p[p.color] || S.p.glow, p.x, p.y, sz);
    }
    for (const g of this.glyphs) {
      c.globalAlpha = clamp(1.3 - g.t, 0, 1) * clamp(g.t * 5, 0, 1);
      blit(c, S.glyph[g.g], g.x, g.y);
    }
    c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
    // confetti (opaque, spinning)
    for (const p of this.particles) {
      if (!p.confetti) continue;
      const a = clamp(p.life / 0.6, 0, 1);
      c.globalAlpha = a;
      c.save(); c.translate(p.x, p.y); c.rotate(p.rot); c.scale(1, Math.cos(p.rot * 1.7));
      c.fillStyle = S.conf[p.color] || '#ffd25a'; c.fillRect(-p.size, -p.size * 0.45, p.size * 2, p.size * 0.9);
      c.restore();
    }
    c.globalAlpha = 1;
  }

  drawSweep(c, th) {
    const t = this.fx.sweep;
    if (t >= 1) return;
    const a = Math.sin(t * Math.PI);
    c.save();
    c.beginPath(); c.rect(0, 0, WORLD.w, WORLD.h); c.clip();
    c.globalCompositeOperation = 'lighter';
    const x = -200 + t * 760;
    const g = c.createLinearGradient(x - 90, 0, x + 90, 0);
    g.addColorStop(0, 'rgba(255,210,90,0)'); g.addColorStop(0.45, `rgba(255,210,90,${0.22 * a})`); g.addColorStop(0.5, `rgba(255,245,200,${0.4 * a})`);
    g.addColorStop(0.55, `rgba(255,210,90,${0.22 * a})`); g.addColorStop(1, 'rgba(255,210,90,0)');
    c.translate(180, 280); c.transform(1, 0, -0.45, 1, 0, 0); c.translate(-180, -280);
    c.fillStyle = g; c.fillRect(x - 100, -50, 200, WORLD.h + 100);
    c.restore();
    // a sunburst from the top centre during the chord flash
    if (this.fx.chord > 0.05) {
      c.save(); c.globalCompositeOperation = 'lighter';
      c.globalAlpha = this.fx.chord * 0.5;
      c.translate(180, 200); c.rotate(this.time * 0.3);
      const S = this.sprites;
      c.fillStyle = rgba(th.glow, 0.22);
      c.beginPath();
      const n = 16; const rr = 170 + (1 - this.fx.chord) * 80;
      for (let i = 0; i < n; i++) { const a0 = (i / n) * TAU; const a1 = a0 + TAU / n / 2.6; c.moveTo(0, 0); c.arc(0, 0, rr, a0, a1); c.closePath(); }
      c.fill();
      blitSized(c, S.g.gold, 0, 0, 120 * this.fx.chord + 40);
      c.restore();
    }
  }

  drawCurtain(c, th) {
    const t = this.fx.curtain;
    if (t < 0) return;
    // close 0..0.3, hold to 0.5, open 0.5..1
    const close = t < 0.3 ? ease(t / 0.3) : t < 0.5 ? 1 : 1 - ease((t - 0.5) / 0.5);
    const W = this.cssW; const H = this.cssH;
    const half = W / 2 * close;
    const velvet = '#7a0f1e';
    const drawSide = (x0, x1, dir) => {
      if (x1 - x0 <= 0) return;
      const g = c.createLinearGradient(x0, 0, x1, 0);
      const folds = 8;
      for (let i = 0; i <= folds; i++) {
        const p = i / folds;
        g.addColorStop(p, i % 2 ? shade(velvet, -0.55) : shade(velvet, 0.18));
      }
      c.fillStyle = g;
      const outer = dir > 0 ? x0 : x1; const edge = dir > 0 ? x1 : x0;
      c.beginPath(); c.moveTo(outer, 0); c.lineTo(edge, 0);
      c.quadraticCurveTo(edge + dir * 22 * close, H * 0.55, edge - dir * 6, H); c.lineTo(outer, H); c.closePath(); c.fill();
      // gold fringe
      c.fillStyle = '#e0b24a'; c.fillRect(x0, H - 10, x1 - x0, 4);
      const sh = c.createLinearGradient(0, 0, 0, H); sh.addColorStop(0, 'rgba(0,0,0,0.35)'); sh.addColorStop(0.3, 'rgba(0,0,0,0)'); sh.addColorStop(1, 'rgba(0,0,0,0.4)');
      c.fillStyle = sh; c.fillRect(x0, 0, x1 - x0, H);
    };
    drawSide(0, half + 8 * close, 1);
    drawSide(W - half - 8 * close, W, -1);
    // valance
    const vh = Math.min(70, H * 0.1);
    const vg = c.createLinearGradient(0, 0, 0, vh);
    vg.addColorStop(0, shade(velvet, -0.4)); vg.addColorStop(1, velvet);
    c.fillStyle = vg;
    c.beginPath(); c.moveTo(0, 0); c.lineTo(W, 0); c.lineTo(W, vh * 0.7);
    const sc = Math.max(4, Math.round(W / 90));
    for (let i = sc; i > 0; i--) { const x0 = (i / sc) * W; const x1 = ((i - 1) / sc) * W; c.quadraticCurveTo((x0 + x1) / 2, vh * 1.15, x1, vh * 0.7); }
    c.closePath(); c.fill();
    c.strokeStyle = '#e0b24a'; c.lineWidth = 2; c.stroke();
    // a gold title card while closed
    if (close > 0.85 && this.game) {
      c.globalAlpha = (close - 0.85) / 0.15;
      c.font = `${Math.round(Math.min(W, H) * 0.06)}px ${FONT_DECO}`; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillStyle = '#ffe2a0'; c.shadowColor = 'rgba(255,190,80,0.8)'; c.shadowBlur = 18;
      c.fillText(this.game.def.name.toUpperCase(), W / 2, H * 0.46);
      c.font = `${Math.round(Math.min(W, H) * 0.032)}px ${FONT_TEXT}`; c.shadowBlur = 8;
      c.fillText(this.game.def.venue, W / 2, H * 0.54);
      c.shadowBlur = 0; c.globalAlpha = 1;
    }
  }
}
