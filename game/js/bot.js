// Playtest bot. Decides one action at a time, the way a player would click.
// Used by tests/playtest.mjs (rules in Node) and tests/smoke.mjs (real clicks in a browser).
// It only reads the game's state and uses public actions (docs/ARCHITECTURE.md, "Bot actions").
//
// How it plays:
// - watches where marbles fall (a heat map of slots, sampled from game.marbles at each decision),
// - estimates what every purchase adds to Notes/s and buys the one that pays back soonest,
// - places instruments on the hottest empty slots,
// - tunes pitched instruments so the board covers the chord tones of the progression,
// - taps marbles in early on while they still matter (at most ~3 taps a second),
// - takes the Encore around 2x the goal (or when progress slows), then spends Applause on perks.
import { BOARD, INSTRUMENTS, INSTRUMENT_ORDER, UPGRADES, PERKS, DEGREES, MACHINE, POLISH_MULT } from './data.js';
import { makeRng } from './rng.js';

// Rough hits per marble passing the slot, by instrument (measured with tools in the playtest):
// bars roll marbles along, drums throw them back up, harps are passed through quickly.
const HITS_PER_PASS = { bell: 1, marimba: 1.6, harp: 0.7, drum: 2, gong: 1.5 };
const HEAT_TAU = 90; // seconds: older observations fade so the map follows the board
const NEAR = 26; // a marble this close to a slot centre counts as passing it
const TAP_GAP = 0.34; // seconds between taps (about 3 a second)
// Perks: what each level is worth, as a fraction of income (a rough human guess).
const PERK_VALUE = { ovation: 0.5, autotune: 0.9, ensemble: 0.18, baton: 0.08, golden: 0.12, repertoire: 0.15, nightshift: 0.004 };

export class Bot {
  constructor({ playing = true, seed = 1, tune = true } = {}) {
    this.playing = playing; // false = the idle player, who never acts
    this.tune = tune; // false = never retunes (and skips Perfect Pitch)
    this.rng = makeRng(seed);
    this.reset();
  }

  reset() {
    this.slotsRef = null;
    this.heat = null;
    this.lastT = null;
    this.lastId = 0; this.lastTaps = 0; this.lastHits = 0; this.lastBeat = 0; this.lastChords = 0;
    this.dropRate = 0.3; this.chordRate = 0; this.hitScale = 1; this.queueAvg = 0; this.tapAvg = 0;
    this.counted = new Map(); // marble id -> last slot counted
    this.lastTap = -1;
    this.targets = new Map(); // slot -> wanted degree
    this.tuneAt = 0;
    this.boardKey = '';
    this.purchases = 0;
    this.pending = null; // {slot, kind}: sold an instrument to put a better one there
  }

  // ---------- observation ----------
  observe(g) {
    if (this.slotsRef !== g.slots) {
      // A new movement (or a loaded game): start a fresh heat map with an even prior.
      this.slotsRef = g.slots;
      this.heat = g.slots.map((s) => 3 / (s.row % 2 ? BOARD.cols - 1 : BOARD.cols));
      this.counted.clear();
      this.targets.clear();
      this.lastT = null;
      this.tuneAt = 0;
    }
    const t = g.playTime;
    if (this.lastT === null) {
      this.lastT = t; this.lastId = maxId(g); this.lastTaps = g.stats.taps; this.lastHits = g.stats.hits;
      this.lastBeat = g.beat; this.lastChords = g.stats.chords;
    }
    const dt = t - this.lastT;
    if (dt >= 1) {
      // Drops per second from the hopper (marble ids only grow), hit and Full Chord rates.
      const id = Math.max(this.lastId, maxId(g));
      const taps = g.stats.taps - this.lastTaps;
      const drops = Math.max(0, id - this.lastId - taps) / dt;
      const k = Math.min(1, dt / 8);
      this.dropRate += (drops - this.dropRate) * k;
      const beats = g.beat - this.lastBeat;
      if (beats > 0) this.chordRate += ((g.stats.chords - this.lastChords) / beats - this.chordRate) * Math.min(1, beats / 16);
      const hits = (g.stats.hits - this.lastHits) / dt;
      const predicted = this.predictedHits(g);
      if (predicted > 0.05 && hits > 0) this.hitScale += (clamp(hits / predicted, 0.3, 3) - this.hitScale) * k;
      this.lastT = t; this.lastId = id; this.lastTaps = g.stats.taps; this.lastHits = g.stats.hits;
      this.lastBeat = g.beat; this.lastChords = g.stats.chords;
      const fade = Math.exp(-dt / HEAT_TAU);
      for (let i = 0; i < this.heat.length; i++) this.heat[i] *= fade;
      this.prAt = -1;
    }
    this.queueAvg += (g.queue - this.queueAvg) * 0.05;
    this.tapAvg += (g.tapMarbles() - this.tapAvg) * 0.05;
    // Heat: each marble counts once per slot it passes near.
    for (const m of g.marbles) {
      const s = nearestSlot(g, m.x, m.y);
      if (s < 0 || this.counted.get(m.id) === s) continue;
      this.counted.set(m.id, s);
      this.heat[s] += 1;
      this.prAt = -1;
    }
    if (this.counted.size > 400) {
      const live = new Set(g.marbles.map((m) => m.id));
      for (const id of this.counted.keys()) if (!live.has(id)) this.counted.delete(id);
    }
  }

  // Marbles passing each slot per second, from its share of its row's traffic. Cached per decision.
  passRates(g) {
    if (this.prAt === g.playTime && this.prOf === g.slots) return this.pr;
    const rowSum = new Float64Array(BOARD.rows);
    for (const s of g.slots) rowSum[s.row] += this.heat[s.i];
    const flow = this.dropRate + this.tapRateNow(g);
    this.pr = g.slots.map((s) => (rowSum[s.row] > 0 ? flow * (this.heat[s.i] / rowSum[s.row]) : 0));
    this.prAt = g.playTime; this.prOf = g.slots;
    return this.pr;
  }
  passRate(g, i) { return this.passRates(g)[i]; }
  tapRateNow() { return this.tapAvg / 3; }
  predictedHits(g) {
    let h = 0;
    for (const s of g.slots) if (s.inst) h += this.passRate(g, s.i) * HITS_PER_PASS[s.inst];
    return h;
  }

  // Average harmony multiplier a hit on this slot earns over the progression.
  harmonyNow(g, s) {
    const H = g.harmonyMult();
    if (!INSTRUMENTS[s.inst].pitched || g.autoTune) return H;
    const n = g.def.chords.length;
    let inC = 0;
    for (let c = 0; c < n; c++) if (chordOf(g, c).includes(s.degree % 7)) inC++;
    return (inC * H + (n - inC)) / n;
  }
  harmonyExpected(g, kind) {
    const H = g.harmonyMult();
    if (!INSTRUMENTS[kind].pitched || g.autoTune) return H;
    const p = this.tune ? 0.6 : 3 / 7;
    return p * H + (1 - p);
  }

  // Income model: value by kind, and how far the real rate is above it (Full Chords, gold, gongs).
  model(g) {
    const byKind = {};
    let total = 0; let perc = 0;
    for (const s of g.slots) {
      if (!s.inst) continue;
      const base = this.passRate(g, s.i) * HITS_PER_PASS[s.inst] * this.hitScale * g.instValue(s.inst);
      const h = this.harmonyNow(g, s);
      const v = base * h;
      byKind[s.inst] = (byKind[s.inst] || 0) + v;
      total += v;
      if (!INSTRUMENTS[s.inst].pitched) perc += v;
    }
    const warm = g.movementTime > 20 && g.rate > 0;
    const rate = warm ? g.rate : total;
    const scale = warm && total > 0 ? clamp(g.rate / total, 0.5, 5) : 1;
    return { byKind, total, rate, scale, perc };
  }

  // ---------- decisions ----------
  decide(g) {
    if (!this.playing) return null;
    this.observe(g);
    // Finish a swap: the slot was just sold to make room for a better instrument.
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      if (g.canPlace(p.slot, p.kind)) return { type: 'place', slot: p.slot, kind: p.kind };
    }

    // 1. Encore at ~2x the goal, or once the climb to 2x would take too long.
    if (g.canEncore()) {
      const need = 2 * g.goal - g.movementNotes;
      if (need <= 0 || need / Math.max(g.rate, 1e-9) > Math.max(45, 0.25 * g.movementTime)) return { type: 'encore' };
    }
    // 2. Perks with Applause.
    const perk = this.pickPerk(g);
    if (perk) return { type: 'perk', key: perk };
    if (this.tune && g.perks.autotune > 0 && !g.autoTune) return { type: 'autotune', on: true };

    // 3. The purchase that pays back soonest, if affordable now.
    const buy = this.pickPurchase(g);
    if (buy && buy.need <= g.notes) {
      this.purchases++;
      this.tuneAt = 0; // retune soon after the board changes
      if (buy.swap) {
        this.pending = buy.swap;
        return { type: 'sell', slot: buy.swap.slot };
      }
      return buy.action;
    }

    // 4. Tuning, one step at a time.
    if (this.tune && !g.autoTune) {
      if (g.playTime >= this.tuneAt) { this.planTuning(g); this.tuneAt = g.playTime + 15; }
      for (const [i, want] of this.targets) {
        const s = g.slots[i];
        if (!s.inst || !INSTRUMENTS[s.inst].pitched || s.degree === want) { this.targets.delete(i); continue; }
        return { type: 'retune', slot: i, delta: want > s.degree ? 1 : -1 };
      }
    }

    // 5. Tap while taps are a real share of the marbles.
    if (g.playTime - this.lastTap >= TAP_GAP && g.tapMarbles() < g.tapMax() && this.tapsMatter(g)) {
      this.lastTap = g.playTime;
      return { type: 'tap', x: this.tapX(g) };
    }
    return null;
  }

  tapsMatter(g) {
    const tapPerSec = Math.min(1 / TAP_GAP, g.tapMax() / 3.5);
    return tapPerSec / Math.max(0.05, this.dropRate) > 0.3;
  }

  tapX(g) {
    // Above the most valuable instruments in the upper half, with a little jitter.
    let bestX = g.hopperX; let best = -1;
    for (let x = 40; x <= 320; x += 24) {
      let v = 0;
      for (const s of g.slots) if (s.inst && Math.abs(s.x - x) < 30) v += g.instValue(s.inst) * (s.row < 4 ? 2 : 1);
      if (v > best) { best = v; bestX = x; }
    }
    return clamp(bestX + (this.rng.next() - 0.5) * 20, BOARD.wallL + 10, BOARD.wallR - 10);
  }

  pickPerk(g) {
    let best = null; let bestScore = 0; let bestAff = null; let bestAffScore = 0;
    for (const key of Object.keys(PERKS)) {
      if (g.perks[key] >= PERKS[key].max) continue;
      if (key === 'autotune' && !this.tune) continue;
      if (key === 'ensemble' && g.ownedMarbles() >= MACHINE.maxMarbles) continue;
      const value = PERK_VALUE[key] * (key === 'ensemble' ? 1 / (1 + 0.5 * g.perks.ensemble) : 1);
      const score = value / g.perkCost(key);
      if (score > bestScore) { bestScore = score; best = key; }
      if (g.canPerk(key) && score > bestAffScore) { bestAffScore = score; bestAff = key; }
    }
    // Save up for the best perk unless a nearly-as-good one is affordable now.
    if (best && g.canPerk(best)) return best;
    if (bestAff && bestAffScore >= 0.6 * bestScore) return bestAff;
    return null;
  }

  // Every purchase with its estimated Notes/s gain; returns the one with the shortest
  // "time to afford + time to pay back".
  pickPurchase(g) {
    const md = this.model(g);
    const R = Math.max(md.rate, 0.05);
    const owned = g.ownedMarbles();
    const nEff = owned + this.tapAvg;
    const perMarble = R / Math.max(1, nEff);
    const hopperBound = clamp(this.queueAvg / 2, 0, 1);
    const cands = [];
    // cost: what it really costs (a swap gets half back); need: Notes needed to click it.
    const add = (action, cost, gain, swap = null, need = cost) => { if (gain > 0 && Number.isFinite(cost)) cands.push({ action, cost, gain, swap, need }); };
    const perPass = (kind) => HITS_PER_PASS[kind] * this.hitScale * g.instValue(kind) * md.scale;

    // Instruments on the hottest empty slot.
    let hot = -1; let hotRate = -1;
    for (const s of g.slots) {
      if (s.inst) continue;
      const r = this.passRate(g, s.i);
      if (r > hotRate) { hotRate = r; hot = s.i; }
    }
    if (hot >= 0) {
      for (const kind of INSTRUMENT_ORDER) {
        if (!g.unlocked(kind)) continue;
        let gain = hotRate * HITS_PER_PASS[kind] * this.hitScale * g.instValue(kind) * this.harmonyExpected(g, kind) * md.scale;
        if (INSTRUMENTS[kind].resonance) gain += R * 0.15; // a gong doubles everything for a few beats
        add({ type: 'place', slot: hot, kind }, g.instCost(kind), gain);
      }
    }
    // Swaps: sell the weakest instrument on a busy slot and put a stronger kind there.
    for (const kind of INSTRUMENT_ORDER) {
      if (!g.unlocked(kind)) continue;
      const newV = perPass(kind) * this.harmonyExpected(g, kind);
      let bestGain = 0; let bestSlot = -1;
      for (const s of g.slots) {
        if (!s.inst || s.inst === kind) continue;
        const r = this.passRate(g, s.i);
        const gain = r * (newV - perPass(s.inst) * this.harmonyNow(g, s));
        if (gain > bestGain) { bestGain = gain; bestSlot = s.i; }
      }
      if (bestSlot < 0 || bestGain < hotRate * newV * 1.5) continue; // an empty slot is nearly as good
      const net = g.instCost(kind) - g.sellValue(bestSlot);
      add({ type: 'place', slot: bestSlot, kind }, Math.max(1, net), bestGain, { slot: bestSlot, kind }, g.instCost(kind));
    }
    for (const key of Object.keys(UPGRADES)) {
      if (!g.upgradeAvailable(key)) continue;
      const u = UPGRADES[key];
      let gain = 0;
      if (u.kind === 'marble') gain = owned < MACHINE.maxMarbles ? perMarble * (1 - hopperBound) : 0;
      else if (u.kind === 'hopper') gain = R * (1 / u.mult - 1) * hopperBound;
      else if (u.kind === 'lift') {
        const cycle = Math.max(1, owned / Math.max(0.05, this.dropRate));
        const share = clamp(g.liftTime() / cycle, 0, 0.9);
        gain = R * (1 - hopperBound) * (share * (1 - u.mult)) / (1 - share * (1 - u.mult));
      } else if (u.kind === 'harmony') {
        const H = g.harmonyMult();
        const inShare = md.total > 0 ? this.inChordShare(g) : 0.5;
        gain = R * inShare * (u.add / H);
      } else if (u.kind === 'chord') {
        const q = this.chordRate; const C = g.chordMult();
        gain = R * (q / ((1 - q) + q * C)) * u.add;
      } else if (u.kind === 'taps') {
        gain = this.tapsMatter(g) ? perMarble * u.add * 1.5 * 0.5 : 0;
      } else if (u.kind === 'polish') {
        const share = md.total > 0 ? (md.byKind[u.inst] || 0) / md.total : 0;
        gain = R * share * (POLISH_MULT - 1);
      }
      add({ type: 'upgrade', key }, g.upgradeCost(key), gain);
    }
    let best = null; let bestT = Infinity;
    for (const c of cands) {
      const t = Math.max(0, c.need - g.notes) / R + c.cost / c.gain;
      if (t < bestT) { bestT = t; best = c; }
    }
    return best;
  }

  inChordShare(g) {
    let inV = 0; let all = 0;
    const H = g.harmonyMult();
    for (const s of g.slots) {
      if (!s.inst) continue;
      const base = this.passRate(g, s.i) * HITS_PER_PASS[s.inst] * g.instValue(s.inst);
      const h = this.harmonyNow(g, s);
      // h = p*H + (1-p): the in-chord part is p*H.
      const p = H > 1 ? (h - 1) / (H - 1) : 1;
      inV += base * p * H; all += base * h;
    }
    return all > 0 ? inV / all : 0.5;
  }

  // Static tuning for the whole progression: choose a pitch class (degree mod 7) for every pitched
  // instrument to maximise in-chord value plus the chance of a Full Chord on each chord.
  planTuning(g) {
    const inst = g.slots.filter((s) => s.inst && INSTRUMENTS[s.inst].pitched);
    if (!inst.length) return;
    const nCh = g.def.chords.length;
    const chords = Array.from({ length: nCh }, (_, c) => chordOf(g, c));
    const H = g.harmonyMult(); const C = g.chordMult(); const bl = g.beatLen;
    const hits = inst.map((s) => Math.max(1e-6, this.passRate(g, s.i) * HITS_PER_PASS[s.inst] * this.hitScale));
    const vals = inst.map((s, k) => hits[k] * g.instValue(s.inst));
    const pc = inst.map((s) => s.degree % 7);
    const lam = new Float64Array(7); const W = new Float64Array(7);
    for (let k = 0; k < inst.length; k++) { lam[pc[k]] += hits[k]; W[pc[k]] += vals[k]; }
    const score = () => {
      let tot = 0;
      for (const ch of chords) {
        let v = 0; let p = 1;
        for (let q = 0; q < 7; q++) v += W[q] * (ch.includes(q) ? H : 1);
        for (const t of ch) p *= 1 - Math.exp(-lam[t] * bl);
        tot += v * (1 + (C - 1) * p);
      }
      return tot;
    };
    for (let pass = 0; pass < 3; pass++) {
      let changed = false;
      for (let k = 0; k < inst.length; k++) {
        let bestQ = pc[k]; let bestS = score();
        for (let q = 0; q < 7; q++) {
          if (q === pc[k]) continue;
          lam[pc[k]] -= hits[k]; W[pc[k]] -= vals[k]; lam[q] += hits[k]; W[q] += vals[k];
          const sc = score();
          lam[q] -= hits[k]; W[q] -= vals[k]; lam[pc[k]] += hits[k]; W[pc[k]] += vals[k];
          if (sc > bestS * 1.0001) { bestS = sc; bestQ = q; }
        }
        if (bestQ !== pc[k]) {
          lam[pc[k]] -= hits[k]; W[pc[k]] -= vals[k]; lam[bestQ] += hits[k]; W[bestQ] += vals[k];
          pc[k] = bestQ; changed = true;
        }
      }
      if (!changed) break;
    }
    this.targets.clear();
    inst.forEach((s, k) => {
      const want = nearestDegree(s.degree, pc[k]);
      if (want !== s.degree) this.targets.set(s.i, want);
    });
  }
}

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function maxId(g) { let id = 0; for (const m of g.marbles) if (m.id > id) id = m.id; return id; }
function chordOf(g, c) {
  const root = g.def.chords[c];
  return [root % 7, (root + 2) % 7, (root + 4) % 7];
}
function nearestDegree(d, pc) {
  let best = d; let bd = Infinity;
  for (let x = pc; x < DEGREES; x += 7) if (Math.abs(x - d) < bd) { bd = Math.abs(x - d); best = x; }
  return best;
}
// Index of the slot a marble at (x, y) is passing, or -1.
function nearestSlot(g, x, y) {
  const row = Math.round((y - BOARD.y0) / BOARD.dy);
  if (row < 0 || row >= BOARD.rows || Math.abs(y - (BOARD.y0 + row * BOARD.dy)) > NEAR) return -1;
  const off = row % 2 ? BOARD.dx / 2 : 0;
  const col = Math.round((x - BOARD.x0 - off) / BOARD.dx);
  const n = row % 2 ? BOARD.cols - 1 : BOARD.cols;
  if (col < 0 || col >= n) return -1;
  if (Math.abs(BOARD.x0 + off + col * BOARD.dx - x) > NEAR) return -1;
  // Slots are numbered row by row.
  let i = 0;
  for (let r = 0; r < row; r++) i += r % 2 ? BOARD.cols - 1 : BOARD.cols;
  return i + col;
}

// Performs one bot action on a Game (Node sims; the browser test clicks the UI instead).
export function applyAction(game, a) {
  if (!a) return false;
  switch (a.type) {
    case 'tap': return game.tap(a.x);
    case 'place': return game.place(a.slot, a.kind);
    case 'retune': return game.retune(a.slot, a.delta);
    case 'upgrade': return game.buyUpgrade(a.key);
    case 'encore': return game.encore() > 0;
    case 'perk': return game.buyPerk(a.key);
    case 'autotune': return game.setAutoTune(a.on);
    case 'sell': return game.sell(a.slot);
    default: return false;
  }
}
