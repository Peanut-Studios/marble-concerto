// Marble Concerto sound engine. Everything is synthesized with WebAudio: no audio files.
// docs/ARCHITECTURE.md: new Sound(), unlock(), handle(events, game), setVolume/volume, setMuted/muted.
//
// How it works
// - Each instrument note is rendered once in JS into an AudioBuffer (FM bell, additive marimba,
//   Karplus-Strong harp, timpani, gong, wooden tick, bass) and cached per midi note. A voice is then
//   just BufferSource -> Gain -> StereoPanner, which keeps the audio thread light with 60 marbles.
// - Hits are quantized to the next 16th note of the game's beat clock, duplicate notes landing on
//   the same 16th merge into one louder voice, and voices are capped (oldest stolen with a fade).
// - Backing: a slow detuned pad and a soft plucked bass follow the chord progression.
// - Master bus: highpass, gentle lowpass + high shelf, dry/wet with a generated 2.5 s hall
//   impulse, a compressor and a soft clipper, then the volume. It never clips.
// Without an AudioContext (Node, or before unlock) every method is a silent no-op.

import { MOVEMENTS, SCALES } from './data.js';

const CAP = 30; // instrument voices alive (or scheduled) at once
const LEAD = 0.03; // seconds: the earliest a quantized note may start after now
const SLOT_MAX = 4; // new voices per 16th-note slot (merges do not count)
const STALE = 0.5; // seconds of game time kept after a long pause
const VEL_CAP = 1.5; // merged notes sum their velocity up to this

// Per-voice peak gain at full velocity (buffers are normalized to peak 1).
const LEVEL = {
  bell: 0.15, marimba: 0.24, harp: 0.22, drum: 0.27, gong: 0.24,
  tick: 0.045, bass: 0.085, pad: 0.028, brass: 0.045, drone: 0.05,
};
// Instrument bus gains (the mix).
const MIX = { bell: 1, marimba: 1, harp: 1, drum: 1, gong: 1, tick: 1, bass: 1, fx: 1 };
// When a frame brings more hits than we play, keep the most musical ones.
const PRIORITY = { gong: 3, drum: 1.6, harp: 1.15, marimba: 1, bell: 0.9 };
const PITCHED = { bell: true, marimba: true, harp: true };
// Voice groups the polyphony cap counts. Outside it: 'pad' (pad, bass, drone: one at a time),
// 'tick' (rate-limited 50 ms ticks) and 'show' (an Encore fanfare: a fixed, bounded set of notes).
const CAPPED = { hit: true, fx: true };

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const hz = (m) => 440 * 2 ** ((m - 69) / 12);
// Move a midi note by octaves into [lo, hi].
const fold = (m, lo, hi) => { while (m > hi) m -= 12; while (m < lo) m += 12; return m; };
const velocity = (speed) => clamp(((speed || 0) - 30) / 240, 0.08, 1) ** 0.7;
const velGain = (v) => 0.2 + 0.8 * Math.min(VEL_CAP, v);
// High notes sound louder to the ear: tilt them down a little.
const tilt = (m) => clamp(1 - 0.012 * (m - 64), 0.65, 1.15);
const group0 = (opts) => opts.group || 'hit';
const panOf = (x) => (Number.isFinite(x) ? clamp((x / 360 - 0.5) * 1.2, -0.6, 0.6) : 0);

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- note synthesis (pure: sample rate + pitch in, Float32Array out) ----------

// Raised-cosine attack: no click at the start of any buffer.
const attack = (i, n) => (i >= n ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * i) / n));

// Normalize to peak 1 and fade the last `fade` seconds out with a cosine.
function finish(out, sr, fade) {
  let peak = 0;
  for (let i = 0; i < out.length; i++) { const a = Math.abs(out[i]); if (a > peak) peak = a; }
  const k = peak > 0 ? 1 / peak : 0;
  const nf = Math.min(out.length, Math.floor(sr * fade));
  const start = out.length - nf;
  for (let i = 0; i < out.length; i++) {
    let g = k;
    if (i >= start) g *= 0.5 + 0.5 * Math.cos((Math.PI * (i - start)) / nf);
    out[i] *= g;
  }
  out[out.length - 1] = 0;
  return out;
}

// Add decaying sine partials into out (partial by partial, with rotating phasors: no Math.sin per
// sample). Each partial: [freq Hz, amp, decay tau s, bloom s (0 = none), start phase].
function addPartials(out, sr, parts, from = 0) {
  const n = out.length;
  for (const [f, a, tau, bloom = 0, ph = 0] of parts) {
    if (f <= 0 || f >= sr * 0.45 || a === 0) continue;
    const w = (2 * Math.PI * f) / sr; const cw = Math.cos(w); const sw = Math.sin(w);
    let c = Math.cos(ph + w * from); let s = Math.sin(ph + w * from);
    let env = a * Math.exp(-from / (sr * tau)); const dec = Math.exp(-1 / (sr * tau));
    let ea = bloom > 0 ? Math.exp(-from / (sr * bloom)) : 0; const da = bloom > 0 ? Math.exp(-1 / (sr * bloom)) : 0;
    for (let i = from; i < n; i++) {
      out[i] += env * (1 - ea) * s;
      const c2 = c * cw - s * sw; s = c * sw + s * cw; c = c2;
      env *= dec; ea *= da;
      if ((i & 8191) === 0) { const r = 1 / Math.sqrt(c * c + s * s); c *= r; s *= r; }
    }
  }
  return out;
}

// Raised-cosine attack over the first `secs` seconds.
function applyAttack(out, sr, secs) {
  const A = Math.max(1, Math.floor(sr * secs));
  for (let i = 0; i < A && i < out.length; i++) out[i] *= attack(i, A);
  return out;
}

// Bell / celesta: FM (carrier : modulator = 1 : 3.5) whose index decays fast, so the strike is
// bright and the tail a pure tone; a partner 0.2% sharp makes the tail shimmer (slow beating),
// and a quiet 2.76x strike partial gives the metal.
function synthBell(sr, f) {
  const n = Math.floor(sr * 3.4);
  const out = new Float32Array(n);
  const tau = clamp(1.15 * (440 / f) ** 0.35, 0.55, 1.8);
  const I0 = 1.4 * clamp(330 / f, 0.12, 1);
  const wc = (2 * Math.PI * f) / sr; const wm = wc * 3.5;
  const dEnv = Math.exp(-1 / (sr * tau)); const dIdx = Math.exp(-1 / (sr * 0.3));
  // FM part while the index matters (Math.sin), then the pure carrier with a phasor.
  const nFm = Math.min(n, Math.ceil(sr * 0.3 * Math.log(I0 / 3e-3)));
  let env = 1; let idx = I0;
  let mc = 1; let ms = 0; const mcw = Math.cos(wm); const msw = Math.sin(wm);
  for (let i = 0; i < nFm; i++) {
    out[i] = env * Math.sin(wc * i + idx * ms);
    const c2 = mc * mcw - ms * msw; ms = mc * msw + ms * mcw; mc = c2;
    env *= dEnv; idx *= dIdx;
  }
  addPartials(out, sr, [[f, 1, tau]], nFm);
  addPartials(out, sr, [[f * 1.0021, 0.32, tau], [f * 2.76, f * 2.76 < 7000 ? 0.14 : 0, tau * 0.22]]);
  applyAttack(out, sr, 0.005);
  return finish(out, sr, 0.3);
}

// Marimba: a warm sine with the tuned 4x and 10x partials decaying much faster, plus a soft
// mallet click (lowpassed noise, a few ms).
function synthMarimba(sr, f, rand) {
  const tau1 = clamp(0.5 * (200 / f) ** 0.5, 0.14, 0.7);
  const n = Math.floor(sr * Math.min(1.7, tau1 * 6.5 + 0.05));
  const out = new Float32Array(n);
  addPartials(out, sr, [[f, 1, tau1], [f * 3.98, f * 3.98 < 9000 ? 0.2 : 0, tau1 * 0.26], [f * 9.9, f * 9.9 < 9000 ? 0.045 : 0, tau1 * 0.09]]);
  let click = 0.07; let lp = 0; const dClick = Math.exp(-1 / (sr * 0.004));
  for (let i = 0; i < n && click > 1e-5; i++) { lp += 0.25 * ((rand() * 2 - 1) - lp); out[i] += click * lp; click *= dClick; }
  applyAttack(out, sr, 0.0015);
  return finish(out, sr, 0.06);
}

// Harp: Karplus-Strong. A mellow noise burst circulates in a delay line one period long, with an
// averaging lowpass (strings lose highs first) and an allpass for the exact fractional period.
function synthHarp(sr, f, rand) {
  const t60 = clamp(3.2 * (220 / f) ** 0.45, 1.2, 4);
  const dur = clamp(t60 * 0.75, 1.1, 2.8);
  const n = Math.floor(sr * dur);
  const out = new Float32Array(n);
  const P = sr / f;
  let N = Math.floor(P - 0.5); let frac = P - 0.5 - N;
  if (frac < 0.1) { N -= 1; frac += 1; }
  const C = (1 - frac) / (1 + frac);
  const rho = 10 ** (-3 / (f * t60));
  const L = N + 2;
  const line = new Float32Array(L);
  // Excitation: one period of smoothed noise blended with a pluck triangle, DC removed.
  const ex = new Float32Array(Math.ceil(P));
  let lp = 0; let mean = 0;
  for (let i = 0; i < ex.length; i++) {
    lp += 0.45 * ((rand() * 2 - 1) - lp);
    const tri = 1 - Math.abs((2 * i) / ex.length - 1) * 2; // pluck shape
    ex[i] = 0.6 * lp + 0.5 * tri;
    mean += ex[i];
  }
  mean /= ex.length;
  for (let i = 0; i < ex.length; i++) ex[i] -= mean;
  let w = 0; let apIn = 0; let apOut = 0; let dcX = 0; let dcY = 0;
  const A = Math.floor(sr * 0.002);
  for (let i = 0; i < n; i++) {
    const a = line[(w - N + L * 4) % L]; const b = line[(w - N - 1 + L * 4) % L];
    const v = rho * 0.5 * (a + b);
    const ap = C * v + apIn - C * apOut; apIn = v; apOut = ap;
    const y = (i < ex.length ? ex[i] : 0) + ap;
    line[w] = y; w = (w + 1) % L;
    dcY = y - dcX + 0.995 * dcY; dcX = y; // DC blocker
    out[i] = attack(i, A) * dcY;
  }
  return finish(out, sr, 0.25);
}

// Timpani: the membrane's modes (1, 1.5, 1.74, 2, 2.24, 2.5) with a short downward pitch sweep,
// plus a soft felt thump (lowpassed noise).
function synthDrum(sr, f, rand) {
  const n = Math.floor(sr * 2.2);
  const out = new Float32Array(n);
  const modes = [[1, 1, 1.1], [1.504, 0.5, 0.65], [1.742, 0.22, 0.45], [1.996, 0.3, 0.5], [2.245, 0.14, 0.32], [2.494, 0.1, 0.28]];
  // The sweep (pitch starts 4.5% sharp, settles in ~0.2 s): exact phase for the first 0.4 s,
  // then each mode continues as a plain phasor from where it got to.
  const nSw = Math.min(n, Math.floor(sr * 0.4));
  const phase = (i) => { const t = i / sr; return 2 * Math.PI * f * (t + 0.045 * 0.06 * (1 - Math.exp(-t / 0.06))); };
  const base = new Float64Array(nSw + 1);
  for (let i = 0; i <= nSw; i++) base[i] = phase(i);
  const rest = [];
  for (const [r, a, tau] of modes) {
    if (f * r >= sr * 0.45) continue;
    const dec = Math.exp(-1 / (sr * tau)); let env = a;
    for (let i = 0; i < nSw; i++) { out[i] += env * Math.sin(r * base[i]); env *= dec; }
    // continue: phase at nSw is r*base[nSw]; addPartials adds w*from, so subtract it
    rest.push([f * r, a, tau, 0, r * base[nSw] - ((2 * Math.PI * f * r) / sr) * nSw]);
  }
  addPartials(out, sr, rest, nSw);
  let lp = 0; let lp2 = 0; let thump = 1.05; const dT = Math.exp(-1 / (sr * 0.035)); const k = clamp(0.12 * (48000 / sr), 0.05, 0.5);
  for (let i = 0; i < n && thump > 1e-5; i++) { lp += k * ((rand() * 2 - 1) - lp); lp2 += k * (lp - lp2); out[i] += thump * lp2; thump *= dT; }
  applyAttack(out, sr, 0.002);
  return finish(out, sr, 0.3);
}

// Gong: many inharmonic partials, the first ones with a detuned twin (shimmer). Low partials swell
// first and the high ones bloom later, then everything rings out for seconds.
function synthGong(sr, f, rand) {
  const n = Math.floor(sr * 7);
  const out = new Float32Array(n);
  const ratios = [1, 1.48, 1.94, 2.43, 2.95, 3.43, 3.97, 4.56, 5.11, 5.72, 6.38, 7.03, 11.3, 15.7, 19.9];
  const amps = [1, 0.7, 0.6, 0.5, 0.45, 0.4, 0.33, 0.28, 0.22, 0.18, 0.14, 0.1, 0.07, 0.05, 0.035];
  const parts = [];
  ratios.forEach((r, k) => {
    const att = 0.06 + 0.09 * k; const dec = 4.8 / (1 + 0.16 * k);
    parts.push([f * r, amps[k], dec, att, rand() * 6.283]);
    if (k < 9) parts.push([f * r * (1.0035 + rand() * 0.002), amps[k] * 0.6, dec, att, rand() * 6.283]);
  });
  addPartials(out, sr, parts);
  let lp = 0; let thump = 1; const dT = Math.exp(-1 / (sr * 0.05)); const k = clamp(0.05 * (48000 / sr), 0.02, 0.5);
  for (let i = 0; i < n && thump > 1e-5; i++) { lp += k * ((rand() * 2 - 1) - lp); out[i] += thump * lp; thump *= dT; }
  applyAttack(out, sr, 0.004);
  return finish(out, sr, 1.2);
}

// Wooden tick (pins, placing): two damped modes of a small block and a breath of noise.
function synthTick(sr, f, rand) {
  const n = Math.floor(sr * 0.05);
  const out = new Float32Array(n);
  const w = (2 * Math.PI) / sr;
  const A = Math.floor(sr * 0.0006);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    out[i] = attack(i, A) * (Math.sin(w * f * i) * Math.exp(-t / 0.007)
      + 0.35 * Math.sin(w * f * 2.07 * i) * Math.exp(-t / 0.003)
      + 0.15 * (rand() * 2 - 1) * Math.exp(-t / 0.0015));
  }
  return finish(out, sr, 0.01);
}

// Soft plucked bass: fundamental with a little 2nd and 3rd harmonic so it carries on small speakers.
function synthBass(sr, f) {
  const out = new Float32Array(Math.floor(sr * 3));
  addPartials(out, sr, [[f, 1, 1.3], [2 * f, 0.4, 0.6], [3 * f, 0.15, 0.35]]);
  applyAttack(out, sr, 0.012);
  return finish(out, sr, 0.4);
}

const SYNTH = { bell: synthBell, marimba: synthMarimba, harp: synthHarp, drum: synthDrum, gong: synthGong, tick: synthTick, bass: synthBass };
// Render each instrument at the lowest sample rate that holds its highest partial (cheaper to make
// and to keep); the BufferSource resamples. Capped at the context's own rate.
const RATE = { bell: 32000, marimba: 24000, harp: 32000, drum: 24000, gong: 16000, tick: 32000, bass: 16000 };

// A 2.5 s hall: stereo decorrelated noise, exponential decay (-60 dB at 2.5 s), getting darker
// as it decays, with a short pre-delay and a soft onset.
function hallImpulse(ctx, seconds = 2.5) {
  const sr = ctx.sampleRate;
  const n = Math.floor(sr * seconds);
  const buf = ctx.createBuffer(2, n, sr);
  const pre = Math.floor(sr * 0.012); const fadeIn = Math.floor(sr * 0.01);
  const tau = seconds / 6.9;
  for (let ch = 0; ch < 2; ch++) {
    const r = rng(1234 + ch * 777);
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = pre; i < n; i++) {
      const t = (i - pre) / sr;
      const k = 0.85 - 0.72 * Math.min(1, t / seconds); // one-pole lowpass closing over time
      lp += k * ((r() * 2 - 1) - lp);
      d[i] = lp * Math.exp(-t / tau) * attack(i - pre, fadeIn) * (i > n - sr * 0.05 ? (n - i) / (sr * 0.05) : 1);
    }
  }
  return buf;
}

// Soft clipper curve: linear up to 0.6, then a tanh knee that never passes 0.98.
// The shaper sees the signal at half level, so the curve covers inputs up to 2.0.
function softClipCurve() {
  const n = 4096; const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const u = ((i / (n - 1)) * 2 - 1) * 2;
    const a = Math.abs(u);
    c[i] = Math.sign(u) * (a < 0.6 ? a : 0.6 + 0.38 * Math.tanh((a - 0.6) / 0.38));
  }
  return c;
}

export class Sound {
  // opts (all optional, for tests): context (an AudioContext or OfflineAudioContext to use instead
  // of creating one), cap (polyphony), beatTicks (a soft tick on every beat; off by default).
  constructor(opts = {}) {
    this.volume = 0.7;
    this.muted = false;
    this.ctx = null;
    this.cap = opts.cap || CAP;
    this.beatTicks = !!opts.beatTicks;
    this._inject = opts.context || null;
    this._offline = false;
    this._voices = [];
    this._pending = new Map(); // merge key -> voice that has not started yet
    this._slotCount = new Map(); // 16th index -> new voices scheduled there
    this._buffers = new Map(); // `${kind}:${midi}` -> AudioBuffer (LRU)
    this._warmQ = [];
    this._warmKey = '';
    this._warming = false;
    this._renders = 2;
    this._grid = null;
    this._pad = null;
    this._padHold = 0;
    this._lastHandle = null;
    this._lastPinT = -1; this._lastPinIdx = null;
    this._lastFlourish = -1;
    this._droneEnd = 0;
    this._rand = rng(99);
    this._warned = false;
    this._suspendTimer = null;
    this.stats = { hits: 0, played: 0, merged: 0, dropped: 0, stolen: 0, maxVoices: 0, errors: 0 };
  }

  get supported() { return !!(this._inject || globalThis.AudioContext || globalThis.webkitAudioContext); }

  // Voices alive or scheduled (pad, bass and drone excluded): what the cap limits.
  get activeVoices() {
    if (!this.ctx) return 0;
    const now = this.ctx.currentTime;
    let n = 0;
    for (const v of this._voices) if (!v.dead && CAPPED[v.group] && v.end > now) n++;
    return n;
  }

  // Create (once) and resume the AudioContext. Call from a user gesture; safe to call repeatedly.
  unlock() {
    try {
      if (!this.ctx) {
        let ctx = this._inject;
        if (!ctx) {
          const C = globalThis.AudioContext || globalThis.webkitAudioContext;
          if (!C) return false;
          try { ctx = new C({ latencyHint: 'balanced' }); } catch { ctx = new C(); }
        }
        this.ctx = ctx;
        this._offline = typeof ctx.startRendering === 'function';
        this._build();
      }
      if (!this._offline && this.ctx.state !== 'running' && !this.muted) {
        const p = this.ctx.resume();
        if (p && p.catch) p.catch(() => {});
      }
      return true;
    } catch (e) { this._fail(e); return false; }
  }

  setVolume(v) {
    this.volume = clamp(Number(v) || 0, 0, 1);
    this._applyGain();
  }

  setMuted(m) {
    this.muted = !!m;
    this._applyGain();
    if (!this.ctx || this._offline) return;
    clearTimeout(this._suspendTimer);
    try {
      if (this.muted) {
        // Let the fade finish, then stop the audio thread entirely (no CPU while muted).
        this._suspendTimer = setTimeout(() => { if (this.muted && this.ctx.state === 'running') this.ctx.suspend().catch(() => {}); }, 300);
      } else if (this.ctx.state !== 'running') {
        this.ctx.resume().catch(() => {});
        this._grid = null;
      }
    } catch (e) { this._fail(e); }
  }

  handle(events, game) {
    if (!this.ctx || !game) return;
    try { this._handle(events || [], game); } catch (e) { this._fail(e); }
  }

  // ---------- internals ----------

  _fail(e) {
    this.stats.errors += 1;
    this.lastError = e;
    if (!this._warned && typeof console !== 'undefined') { this._warned = true; console.warn('[sound]', e); }
  }

  _applyGain() {
    if (!this.master || !this.ctx) return;
    const target = this.muted ? 0 : this.volume * this.volume;
    const p = this.master.gain;
    const now = this.ctx.currentTime;
    p.cancelScheduledValues(now);
    p.setTargetAtTime(target, now, 0.05);
  }

  _build() {
    const ctx = this.ctx;
    const g = (v) => { const n = ctx.createGain(); n.gain.value = v; return n; };
    // Every shared node is fixed at stereo: otherwise the first panned voice (or the last one
    // ending) changes a bus's channel count, which resets the filters downstream: a click.
    const stereo = (n) => { n.channelCount = 2; n.channelCountMode = 'explicit'; n.channelInterpretation = 'speakers'; return n; };
    // Master chain.
    this.pre = stereo(g(1));
    const hp = stereo(ctx.createBiquadFilter()); hp.type = 'highpass'; hp.frequency.value = 38; hp.Q.value = 0.6;
    const lp = stereo(ctx.createBiquadFilter()); lp.type = 'lowpass'; lp.frequency.value = 7200; lp.Q.value = 0.5;
    const shelf = stereo(ctx.createBiquadFilter()); shelf.type = 'highshelf'; shelf.frequency.value = 3500; shelf.gain.value = -3;
    const dry = g(0.82);
    const verb = ctx.createConvolver(); verb.buffer = hallImpulse(ctx);
    const wet = g(0.3);
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.knee.value = 14; comp.ratio.value = 4; comp.attack.value = 0.006; comp.release.value = 0.3;
    const makeup = g(0.85); // Chrome's compressor adds its own makeup gain
    const half = g(0.5);
    const clip = ctx.createWaveShaper(); clip.curve = softClipCurve(); clip.oversample = 'none';
    this.master = g(0);
    this.pre.connect(hp); hp.connect(lp); lp.connect(shelf);
    shelf.connect(dry); dry.connect(comp);
    shelf.connect(verb); verb.connect(wet); wet.connect(comp);
    comp.connect(makeup); makeup.connect(half); half.connect(clip); clip.connect(this.master);
    this.master.connect(ctx.destination);
    this.comp = comp;
    this._clip = clip; // tests can bypass the soft clipper (curve = null) to measure the compressor alone
    this.output = this.master;
    // Instrument buses, and a darker "soft" input per pitched instrument for notes outside the chord.
    this.bus = {};
    this.soft = {};
    for (const k of Object.keys(MIX)) { this.bus[k] = stereo(g(MIX[k])); this.bus[k].connect(this.pre); }
    for (const k of Object.keys(PITCHED)) {
      const f = stereo(ctx.createBiquadFilter()); f.type = 'lowpass'; f.frequency.value = 1900; f.Q.value = 0.4;
      f.connect(this.bus[k]); this.soft[k] = f;
    }
    // Pad: one warm lowpass shared by every pad chord.
    this.padFilter = stereo(ctx.createBiquadFilter()); this.padFilter.type = 'lowpass'; this.padFilter.frequency.value = 950; this.padFilter.Q.value = 0.5;
    this.padFilter.connect(this.pre);
    this._applyGain();
  }

  // The note's buffer, rendered now if needed. `budget` (renders left this frame) guards the frame
  // time: when it runs out, null is returned and the caller skips the note.
  _buffer(kind, midi, budget = false) {
    const key = `${kind}:${midi}`;
    let b = this._buffers.get(key);
    if (b) { this._buffers.delete(key); this._buffers.set(key, b); return b; }
    if (budget) { if (this._renders <= 0) return null; this._renders -= 1; }
    const sr = Math.min(this.ctx.sampleRate, RATE[kind] || this.ctx.sampleRate);
    const data = SYNTH[kind](sr, hz(midi), rng(midi * 31 + kind.length * 7));
    b = this.ctx.createBuffer(1, data.length, sr);
    if (b.copyToChannel) b.copyToChannel(data, 0); else b.getChannelData(0).set(data);
    this._buffers.set(key, b);
    if (this._buffers.size > 120) this._buffers.delete(this._buffers.keys().next().value);
    return b;
  }

  // Pre-render the notes the current movement can play in idle time, so hits rarely have to
  // render a note inside a frame.
  _warm(game) {
    const key = `${game.movement}`;
    if (key === this._warmKey) return;
    this._warmKey = key;
    this._warmQ = [];
    const has = (k) => (typeof game.unlocked === 'function' ? game.unlocked(k) : true);
    this._warmQ.push(['tick', 88]);
    for (const r of game.def.chords) this._warmQ.push(['bass', fold(game.midi(r), 36, 47)]);
    for (let d = 0; d < 14; d++) {
      const m = game.midi(d);
      this._warmQ.push(['bell', m], ['marimba', m - 12]);
      if (has('harp')) this._warmQ.push(['harp', m]);
    }
    if (has('drum')) for (const r of game.def.chords) this._warmQ.push(['drum', this._drumMidi(game, r)]);
    if (has('gong')) this._warmQ.push(['gong', this._gongMidi(game)]);
    if (!this._warming) this._pumpWarm();
  }

  // The Encore is open: pre-render the next movement's fanfare notes so the Encore never stalls.
  _warmNext(game) {
    const mv = MOVEMENTS[Math.min(game.movement + 1, MOVEMENTS.length - 1)];
    const sc = SCALES[mv.scale];
    const M = (d) => mv.key + sc[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7);
    for (const d of [-7, 0, 2, 4, 7, 9, 11, 14]) this._warmQ.push(['bell', M(d)], ['harp', M(d)], ['harp', M(d) - 12]);
    for (const r of [0, 3, 4]) this._warmQ.push(['drum', fold(M(r), 40, 52)]);
    this._warmQ.push(['gong', fold(mv.key, 36, 47)]);
    if (!this._warming) this._pumpWarm();
  }

  _pumpWarm() {
    const ric = globalThis.requestIdleCallback;
    this._warming = true;
    const work = (deadline) => {
      try {
        const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
        while (this._warmQ.length) {
          const [k, m] = this._warmQ[0];
          if (this._buffers.has(`${k}:${m}`)) { this._warmQ.shift(); continue; }
          const left = deadline && deadline.timeRemaining ? deadline.timeRemaining() : 0;
          if (deadline && deadline.timeRemaining && left < 12 && !deadline.didTimeout) break;
          this._warmQ.shift();
          this._buffer(k, m);
          if (!deadline || performance.now() - t0 > 6) break;
        }
      } catch (e) { this._fail(e); }
      if (this._warmQ.length) this._pumpWarm(); else this._warming = false;
    };
    if (ric) ric(work, { timeout: 400 }); else setTimeout(() => work(null), 30);
  }

  _drumMidi(game, root) { return fold(game.midi(root ?? game.def.chords[game.chordIdx]), 40, 52); }
  _gongMidi(game) { return fold(game.def.key, 36, 47); }
  _noteFor(kind, midi, game) {
    if (kind === 'marimba') return midi - 12;
    if (kind === 'drum') return this._drumMidi(game);
    if (kind === 'gong') return this._gongMidi(game);
    return midi;
  }

  // The beat clock in AudioContext time: `anchor` = when beat number `beat` started.
  // Smoothed across frames so the 16th grid does not jitter with the frame rate.
  _updateGrid(game, now) {
    const bl = game.beatLen;
    const est = now - game.beatPhase * bl;
    const g = this._grid;
    if (g && g.bl === bl && game.beat >= g.beat && game.beat - g.beat < 32) {
      const pred = g.anchor + (game.beat - g.beat) * bl;
      const err = est - pred;
      g.anchor = Math.abs(err) < 0.08 ? pred + err * 0.1 : est;
      g.beat = game.beat;
    } else this._grid = { bl, anchor: est, beat: game.beat };
  }

  // The first 16th-note grid point at or after tmin.
  _slot(tmin) {
    const g = this._grid; const s = g.bl / 4;
    const k = Math.ceil((tmin - g.anchor) / s - 1e-4);
    return { t: g.anchor + k * s, idx: g.beat * 4 + k };
  }

  _prune(now) {
    if (this._voices.length > 8) this._voices = this._voices.filter((v) => v.end > now - 0.2);
    for (const [k, v] of this._pending) if (v.t <= now || v.dead) this._pending.delete(k);
    if (this._slotCount.size > 64) {
      const cut = this._grid ? this._grid.beat * 4 - 16 : Infinity;
      for (const k of this._slotCount.keys()) if (k < cut) this._slotCount.delete(k);
    }
  }

  _makeRoom(now) {
    let n = 0;
    for (const v of this._voices) if (!v.dead && CAPPED[v.group] && v.end > now) n++;
    while (n >= this.cap) {
      let old = null;
      for (const v of this._voices) {
        if (v.dead || v.end <= now || !CAPPED[v.group]) continue;
        // Steal hits before flourishes and fanfares; the oldest first.
        const rank = (v.group === 'hit' ? 0 : 1e6) + v.t;
        if (!old || rank < old.rank) old = { v, rank };
      }
      if (!old) break;
      this._kill(old.v, now);
      this.stats.stolen += 1;
      n -= 1;
    }
    if (n + 1 > this.stats.maxVoices) this.stats.maxVoices = n + 1;
  }

  _kill(v, now, tau = 0.02) {
    v.dead = true;
    if (v.key) this._pending.delete(v.key);
    const p = v.g.gain;
    try {
      p.cancelScheduledValues(now);
      if (v.t > now + 0.002) {
        p.setValueAtTime(0, now); // not started yet: silent before it begins
        for (const s of v.srcs) s.stop(v.t + 0.01);
      } else {
        p.setTargetAtTime(0, now, tau);
        for (const s of v.srcs) s.stop(now + tau * 7);
      }
    } catch { /* already stopped */ }
    v.end = Math.min(v.end, now + tau * 7);
  }

  _track(v) {
    const done = () => {
      v.dead = true;
      for (const n of v.nodes) { try { n.disconnect(); } catch { /* gone */ } }
    };
    v.srcs[0].onended = done;
    this._voices.push(v);
    if (v.key) this._pending.set(v.key, v);
    return v;
  }

  // Play one buffered note. opts: soft (route through the darker bus), group, key (for merges),
  // hold + tau (fade out early: blips, retune previews), rate (playbackRate), pan, bus.
  _note(kind, midi, t, gain, opts = {}) {
    const ctx = this.ctx; const now = ctx.currentTime;
    const buf = this._buffer(kind, midi, group0(opts) === 'hit');
    if (!buf) { this.stats.dropped += 1; return null; }
    const group = opts.group || 'hit';
    if (CAPPED[group]) this._makeRoom(now);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const rate = opts.rate || 1;
    if (rate !== 1) src.playbackRate.value = rate;
    const g = ctx.createGain(); g.gain.value = gain;
    let end = t + buf.duration / rate;
    if (opts.hold != null) {
      const tau = opts.tau || 0.12;
      g.gain.setValueAtTime(gain, t);
      g.gain.setTargetAtTime(0, t + opts.hold, tau);
      end = Math.min(end, t + opts.hold + tau * 7);
    }
    src.connect(g);
    const nodes = [src, g];
    let out = g;
    if (opts.pan) { const p = ctx.createStereoPanner(); p.pan.value = opts.pan; g.connect(p); out = p; nodes.push(p); }
    const dest = opts.bus || (opts.soft && this.soft[kind]) || this.bus[kind] || this.bus.fx;
    out.connect(dest);
    src.start(t);
    src.stop(end);
    return this._track({ srcs: [src], nodes, g, t, end, group, key: opts.key || null, base: opts.base || 0, vel: opts.vel || 0 });
  }

  _handle(events, game) {
    const ctx = this.ctx; const now = ctx.currentTime;
    if (this.muted || this.volume <= 0 || (!this._offline && ctx.state !== 'running')) { this._lastHandle = now; return; }
    this._prune(now);
    this._updateGrid(game, now);
    this._warm(game);
    this._renders = 2; // notes this frame may render on the spot (hits only; others always play)
    const gap = this._lastHandle == null ? 0 : now - this._lastHandle;
    this._lastHandle = now;

    // Throttled frames (background tab) bring a batch of events covering `gap` seconds. Spread them
    // back out over the next `gap` seconds so the music keeps flowing; after a long pause keep only
    // the last STALE seconds of the frequent events (rare ones like an Encore are always kept).
    let evs = events; let spread = 0;
    if (gap > 1.5 && evs.length) {
      const keepFrom = Math.floor(evs.length * (1 - STALE / gap));
      const FREQ = { hit: 1, pin: 1, chord: 1, beat: 1, resonance: 1, drop: 1, collect: 1 };
      const kept = evs.filter((e, i) => i >= keepFrom || !FREQ[e.type]);
      this.stats.dropped += evs.length - kept.length;
      evs = kept; spread = STALE;
    } else if (gap > 0.1) spread = Math.min(gap, 1.5);

    const cands = new Map();
    let down = null; let encore = null;
    const n = evs.length;
    for (let i = 0; i < n; i++) {
      const e = evs[i];
      const te = now + (spread ? (spread * (i + 1)) / n : 0);
      switch (e.type) {
        case 'hit': this._collectHit(e, game, te, cands); break;
        case 'pin': this._pin(e, te); break;
        case 'beat':
          if (e.downbeat) down = { e, te };
          if (this.beatTicks) this._beatTick(game, e);
          break;
        case 'chord': this._flourish(e, game, te); break;
        case 'resonance': this._drone(game, te, e.beats); break;
        case 'encore': encore = { e, te }; break;
        case 'goal': this._goal(game, te); this._warmNext(game); break;
        case 'place': this._clack(te, 0.5, 1, panOf(e.x)); break;
        case 'sell': this._clack(te, 0.38, 0.7, panOf(e.x)); break;
        case 'upgrade': this._blip(game, te, [7, 11]); break;
        case 'perk': this._blip(game, te, [7, 9, 11]); break;
        case 'retune': this._retune(e, game, te); break;
        default: break; // drop, collect, autotune: silent
      }
    }
    this._playHits(cands, now, Math.max(gap, 1 / 60));
    if (encore) this._fanfare(game, encore.te, encore.e.finale);
    else if (down && down.te >= this._padHold) this._padChord(game, down.te, down.e.chordIdx);
    else if (!this._pad && now >= this._padHold) this._padChord(game, now + 0.02, game.chordIdx);
  }

  _collectHit(e, game, te, cands) {
    const kind = e.kind;
    if (!SYNTH[kind]) return;
    this.stats.hits += 1;
    if (PITCHED[kind] && !Number.isFinite(e.midi)) return;
    const m = this._noteFor(kind, e.midi, game);
    const { t, idx } = this._slot(te + LEAD);
    const vel = velocity(e.speed);
    const key = `${kind}:${m}:${idx}`;
    const c = cands.get(key);
    if (c) {
      c.vel = Math.min(VEL_CAP, c.vel + vel * 0.7);
      c.gold = c.gold || !!e.gold; c.inChord = c.inChord || e.inChord !== false;
      this.stats.merged += 1;
      return;
    }
    cands.set(key, { key, kind, m, t, idx, vel, gold: !!e.gold, inChord: e.inChord !== false, pan: panOf(e.x), game });
  }

  _playHits(cands, now, span) {
    if (!cands.size) return;
    let list = [...cands.values()];
    const limit = clamp(Math.round(span * 24), 6, 28);
    if (list.length > limit) {
      const score = (c) => c.vel * (c.inChord ? 1 : 0.45) * (c.gold ? 1.3 : 1) * PRIORITY[c.kind];
      list.sort((a, b) => score(b) - score(a));
      this.stats.dropped += list.length - limit;
      list = list.slice(0, limit);
    }
    list.sort((a, b) => a.t - b.t);
    for (const c of list) {
      const prev = this._pending.get(c.key);
      if (prev && !prev.dead && prev.t > now + 0.004) {
        // Same note on the same 16th as a voice scheduled last frame: make that one louder.
        prev.vel = Math.min(VEL_CAP, prev.vel + c.vel * 0.7);
        prev.g.gain.setValueAtTime(prev.base * velGain(prev.vel), prev.t);
        this.stats.merged += 1;
        continue;
      }
      const used = this._slotCount.get(c.idx) || 0;
      if (used >= SLOT_MAX) { this.stats.dropped += 1; continue; }
      this._slotCount.set(c.idx, used + 1);
      const base = LEVEL[c.kind] * (PITCHED[c.kind] ? tilt(c.m) : 1) * (c.inChord ? 1 : 0.5);
      if (!this._note(c.kind, c.m, c.t, base * velGain(c.vel), { soft: !c.inChord, pan: c.pan, key: c.key, base, vel: c.vel })) continue;
      this.stats.played += 1;
      if (c.gold) this._sparkle(c, base);
    }
  }

  // Golden marbles: a quiet bell an octave up (pitched), or high on the chord root (percussion).
  _sparkle(c, base) {
    let m;
    if (PITCHED[c.kind]) m = (c.kind === 'marimba' ? c.m + 12 : c.m) + 12;
    else m = fold(c.game.midi(c.game.def.chords[c.game.chordIdx]) + 24, 76, 88);
    if (m > 98) m -= 12;
    const lv = LEVEL.bell * tilt(m) * 0.5 * (PITCHED[c.kind] ? Math.min(1, base / LEVEL[c.kind] + 0.3) : 1);
    this._note('bell', m, c.t + 0.004, lv, { pan: c.pan, group: 'hit' });
  }

  // Pins: very soft wooden ticks, at most one per 16th and a few per second.
  _pin(e, te) {
    const { t, idx } = this._slot(te + LEAD);
    if (idx === this._lastPinIdx || t - this._lastPinT < 0.16) return;
    if (this._rand() < 0.35) return;
    this._lastPinIdx = idx; this._lastPinT = t;
    const gain = LEVEL.tick * clamp((e.speed || 0) / 220, 0.25, 1);
    this._note('tick', 88, t, gain, { rate: 0.8 + 0.4 * this._rand(), pan: panOf(e.x), group: 'tick' });
  }

  _beatTick(game, e) {
    const g = this._grid; if (!g) return;
    const t = g.anchor + game.beatLen; // the next beat (this one already started)
    if (t < this.ctx.currentTime + 0.01) return;
    this._note('tick', 88, t, LEVEL.tick * (e.downbeat ? 0.7 : 0.4), { rate: 1.5, group: 'tick' });
  }

  _clack(te, rate, amt, pan) {
    const t = te + 0.005;
    this._note('tick', 88, t, LEVEL.tick * 3.2 * amt, { rate, pan, group: 'tick' });
    this._note('tick', 88, t + 0.022, LEVEL.tick * 1.4 * amt, { rate: rate * 1.45, pan, group: 'tick' });
  }

  _blip(game, te, degrees) {
    degrees.forEach((d, i) => {
      const m = game.midi(d);
      this._note('bell', m, te + 0.01 + i * 0.075, LEVEL.bell * 0.55 * tilt(m), { hold: 0.12, tau: 0.12, group: 'fx' });
    });
  }

  // Retuning plays the new note right away (no quantize) so players can tune by ear.
  _retune(e, game, te) {
    const s = game.slots && game.slots[e.slot];
    const kind = s && PITCHED[s.inst] ? s.inst : 'bell';
    if (!Number.isFinite(e.midi)) return;
    const m = this._noteFor(kind, e.midi, game);
    this._note(kind, m, te + 0.01, LEVEL[kind] * 0.6 * tilt(m), { hold: 0.7, tau: 0.25, group: 'fx', pan: panOf(e.x) });
  }

  // Full Chord: a light harp glissando up the chord tones (at most every other beat).
  _flourish(e, game, te) {
    if (te - this._lastFlourish < game.beatLen * 2) return;
    this._lastFlourish = te;
    const root = game.def.chords[(e.chordIdx ?? game.chordIdx) % game.def.chords.length];
    const { t } = this._slot(te + LEAD);
    [0, 2, 4, 7, 9].forEach((d, i) => {
      const m = game.midi(root + 7 + d) - 12;
      this._note('harp', m, t + i * 0.045, LEVEL.harp * (0.28 + 0.05 * i) * tilt(m), { group: 'fx', pan: -0.4 + i * 0.2 });
    });
  }

  // Gong resonance: a low drone (tonic and fifth) that swells for the resonance beats.
  _drone(game, te, beats) {
    if (te + game.beatLen < this._droneEnd) return;
    const ctx = this.ctx;
    const m = this._gongMidi(game);
    const t = te + 0.05; const len = Math.max(1, beats || 4) * game.beatLen;
    const g = ctx.createGain(); g.gain.value = 0;
    g.gain.setValueAtTime(0, t);
    g.gain.setTargetAtTime(LEVEL.drone, t, 0.5);
    g.gain.setTargetAtTime(0, t + len, 0.7);
    const end = t + len + 4.5;
    const o1 = ctx.createOscillator(); o1.type = 'sine'; o1.frequency.value = hz(m);
    const o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = hz(m + 7);
    const g2 = ctx.createGain(); g2.gain.value = 0.35;
    o1.connect(g); o2.connect(g2); g2.connect(g); g.connect(this.padFilter);
    for (const o of [o1, o2]) { o.start(t); o.stop(end); }
    this._droneEnd = t + len;
    this._track({ srcs: [o1, o2], nodes: [o1, o2, g2, g], g, t, end, group: 'pad' });
  }

  // The pad and bass: a slow detuned chord on each downbeat, voiced in midi 50..61.
  _padChord(game, te, chordIdx) {
    const ctx = this.ctx;
    const root = game.def.chords[(chordIdx ?? game.chordIdx) % game.def.chords.length];
    const bar = game.beatLen * 4;
    const t = Math.max(te, ctx.currentTime + 0.01);
    if (this._pad) {
      const p = this._pad.g.gain;
      p.cancelScheduledValues(t);
      p.setTargetAtTime(0, t, 0.45);
    }
    const g = ctx.createGain(); g.gain.value = 0;
    g.gain.setValueAtTime(0, t);
    g.gain.setTargetAtTime(LEVEL.pad, t, 0.35);
    g.gain.setTargetAtTime(0, t + bar * 1.3, 0.6); // fades by itself if no next bar comes
    const end = t + bar * 1.3 + 4.5;
    const saw = ctx.createGain(); saw.gain.value = 0.3;
    saw.connect(g);
    const srcs = [];
    for (const d of [0, 2, 4]) {
      const f = hz(fold(game.midi(root + d), 50, 61));
      const a = ctx.createOscillator(); a.type = 'triangle'; a.frequency.value = f; a.detune.value = -4;
      const b = ctx.createOscillator(); b.type = 'sawtooth'; b.frequency.value = f; b.detune.value = 6;
      a.connect(g); b.connect(saw);
      srcs.push(a, b);
    }
    for (const o of srcs) { o.start(t); o.stop(end); }
    g.connect(this.padFilter);
    this._pad = this._track({ srcs, nodes: [...srcs, saw, g], g, t, end, group: 'pad' });
    this._note('bass', fold(game.midi(root), 36, 47), t + 0.01, LEVEL.bass, { group: 'pad' });
  }

  // A goal reached: a gentle bell motif (sol, do, mi, sol) on the beat grid.
  _goal(game, te) {
    const { t } = this._slot(te + LEAD);
    const step = game.beatLen / 2;
    [4, 7, 9, 11].forEach((d, i) => {
      const m = game.midi(d);
      this._note('bell', m, t + i * step, LEVEL.bell * 0.9 * tilt(m), { group: 'fx', pan: -0.3 + i * 0.2 });
    });
    const top = game.midi(11) + 12;
    this._note('bell', top, t + 3 * step + 0.01, LEVEL.bell * 0.35 * tilt(top), { group: 'fx', pan: 0.3 });
  }

  // A soft brass voice for fanfares: two detuned saws through a lowpass that opens on the attack.
  _brass(t, m, dur, gain, pan = 0) {
    const ctx = this.ctx;
    const f = hz(m);
    const a = ctx.createOscillator(); a.type = 'sawtooth'; a.frequency.value = f; a.detune.value = -6;
    const b = ctx.createOscillator(); b.type = 'sawtooth'; b.frequency.value = f; b.detune.value = 6;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.7;
    const top = Math.min(3600, f * 6); const rest = Math.min(2200, f * 3.2);
    lp.frequency.setValueAtTime(Math.min(350, f * 1.5), t);
    lp.frequency.exponentialRampToValueAtTime(top, t + 0.07);
    lp.frequency.setTargetAtTime(rest, t + 0.07, 0.3);
    const g = ctx.createGain(); g.gain.value = 0.0001;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.06);
    g.gain.setTargetAtTime(gain * 0.75, t + 0.06, 0.25);
    g.gain.setTargetAtTime(0, t + dur, 0.18);
    const p = ctx.createStereoPanner(); p.pan.value = pan;
    a.connect(lp); b.connect(lp); lp.connect(g); g.connect(p); p.connect(this.bus.fx);
    const end = t + dur + 1.3;
    for (const o of [a, b]) { o.start(t); o.stop(end); }
    this._track({ srcs: [a, b], nodes: [a, b, lp, g, p], g, t, end, group: 'show' });
  }

  // Encore: a short triumphant fanfare in the new movement's key; a bigger one for the Finale.
  _fanfare(game, te, finale) {
    const u = game.beatLen / 3; // triplet eighths at the new tempo
    const t0 = te + 0.12;
    const M = (d) => game.midi(d);
    this._pending.clear(); this._slotCount.clear(); this._grid = null;
    if (this._pad) { const p = this._pad.g.gain; p.cancelScheduledValues(te); p.setTargetAtTime(0, te, 0.3); this._pad = null; }
    // The board was reset: let the old notes fade under the fanfare.
    const now = this.ctx.currentTime;
    for (const v of this._voices) if (!v.dead && CAPPED[v.group] && v.end > now) this._kill(v, now, 0.3);
    let tBig;
    if (!finale) {
      [0, 2, 4].forEach((d, i) => { this._brass(t0 + i * u, M(d), u * 0.8, LEVEL.brass, -0.2 + i * 0.2); this._note('harp', M(d), t0 + i * u, LEVEL.harp * 0.4, { group: 'show' }); });
      tBig = t0 + 3 * u;
      this._note('drum', this._drumMidi(game, 0), tBig - u, LEVEL.drum * 0.45, { group: 'show' });
    } else {
      // I - IV - V stabs, then the big I.
      [[0, 2, 4], [3, 5, 7], [4, 6, 8]].forEach((ch, j) => {
        const t = t0 + j * 3 * u;
        ch.forEach((d, i) => this._brass(t, M(d), u * 2.2, LEVEL.brass * 0.85, -0.3 + i * 0.3));
        this._note('drum', this._drumMidi(game, ch[0]), t, LEVEL.drum * 0.55, { group: 'show' });
      });
      tBig = t0 + 9 * u;
      for (let i = 0; i < 6; i++) this._note('drum', this._drumMidi(game, 0), tBig - u * 2 + (i * u * 2) / 6, LEVEL.drum * (0.2 + i * 0.06), { group: 'show' });
      this._note('gong', this._gongMidi(game), tBig, LEVEL.gong * 0.8, { group: 'show' });
    }
    const hold = (finale ? 9 : 5) * u;
    const chord = finale ? [-7, 0, 2, 4, 7, 9] : [0, 2, 4, 7];
    chord.forEach((d, i) => this._brass(tBig, M(d), hold, LEVEL.brass * (finale ? 0.85 : 1), -0.45 + (i * 0.9) / (chord.length - 1)));
    this._note('drum', this._drumMidi(game, 0), tBig, LEVEL.drum * 0.8, { group: 'show' });
    this._note('bell', M(7), tBig, LEVEL.bell * 0.8, { group: 'show', pan: 0.2 });
    this._note('bell', M(11), tBig + 0.01, LEVEL.bell * 0.5, { group: 'show', pan: -0.2 });
    // A harp glissando up the chord tones over the held chord.
    const steps = finale ? 9 : 6;
    for (let i = 0; i < steps; i++) {
      const d = [0, 2, 4][i % 3] + 7 * Math.floor(i / 3);
      const m = M(d) - (finale ? 12 : 0);
      this._note('harp', m, tBig + 0.06 + i * 0.055, LEVEL.harp * (0.3 + 0.03 * i) * tilt(m), { group: 'show', pan: -0.5 + i / steps });
    }
    if (finale) [14, 11, 9, 7].forEach((d, i) => this._note('bell', M(d), tBig + hold * 0.5 + i * u, LEVEL.bell * 0.55 * tilt(M(d)), { group: 'show', pan: 0.4 - i * 0.25 }));
    this._padHold = tBig + hold * 0.7;
  }
}
