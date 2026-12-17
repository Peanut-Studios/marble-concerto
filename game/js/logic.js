// The rules of Marble Concerto. Pure logic: no DOM, runs in Node for the playtest.
// Marbles fall through a pegboard of instruments. Each hit plays a note and pays Notes.
// Notes in the current chord pay more; a beat that sounds the whole chord pays a bonus.
// Finish a movement's goal, take an Encore for Applause (permanent perks), and play the next movement.
// The contract (state, events, methods) is in docs/ARCHITECTURE.md.
import {
  WORLD, BOARD, PHYS, MACHINE, INSTRUMENTS, INSTRUMENT_ORDER, SELL_REFUND, UPGRADES, POLISH_MULT, PERKS,
  OFFLINE, SCALES, DEGREES, BEATS_PER_BAR, MOVEMENTS, ENDLESS_GOAL_MULT, APPLAUSE, SCORE, START_BELLS, defaultDegree,
} from './data.js';
import { makeRng } from './rng.js';

const SAVE_VERSION = 1;

// The farthest a marble can touch a slot's centre (bars reach furthest). When it is under half the
// row and column spacing, a marble can only ever touch the slot nearest to it, so the physics checks
// that one slot instead of scanning the board.
const MAX_REACH = PHYS.marbleR + Math.max(BOARD.pinR, ...Object.values(INSTRUMENTS).map((k) => (k.shape === 'bar' ? k.half + k.r : k.r)));
const NEAREST_ONLY = MAX_REACH < BOARD.dy / 2 && MAX_REACH < BOARD.dx / 2 && MAX_REACH <= 30;

export function makeSlots() {
  const slots = [];
  for (let row = 0; row < BOARD.rows; row++) {
    const n = row % 2 ? BOARD.cols - 1 : BOARD.cols;
    for (let col = 0; col < n; col++) {
      slots.push({
        i: slots.length, row, col,
        x: BOARD.x0 + col * BOARD.dx + (row % 2 ? BOARD.dx / 2 : 0),
        y: BOARD.y0 + row * BOARD.dy,
        inst: null, degree: defaultDegree(row, col),
        tilt: ((row + col) % 2 ? 1 : -1), // bars lean left or right
        flash: 0,
      });
    }
  }
  return slots;
}

export function movementDef(m) { return MOVEMENTS[Math.min(m, MOVEMENTS.length - 1)]; }
export function movementGoal(m) {
  const last = MOVEMENTS.length - 1;
  return m <= last ? MOVEMENTS[m].goal : MOVEMENTS[last].goal * ENDLESS_GOAL_MULT ** (m - last);
}
export function midiOf(m, degree) {
  const mv = movementDef(m);
  const sc = SCALES[mv.scale];
  return mv.key + sc[degree % 7] + 12 * Math.floor(degree / 7);
}
// Pitch classes (scale degree mod 7) of chord number idx in movement m.
export function chordTones(m, idx) {
  const root = movementDef(m).chords[idx % movementDef(m).chords.length];
  return [root % 7, (root + 2) % 7, (root + 4) % 7];
}

export function fmt(n) {
  if (!Number.isFinite(n)) return '∞';
  const a = Math.abs(n);
  if (a < 1000) return a < 10 && n % 1 ? n.toFixed(1) : String(Math.floor(n));
  const units = ['K', 'M', 'B', 'T', 'Qa', 'Qi', 'Sx', 'Sp', 'Oc', 'No', 'Dc'];
  let u = -1; let v = n;
  while (Math.abs(v) >= 1000 && u < units.length - 1) { v /= 1000; u++; }
  if (Math.abs(v) >= 1000) return n.toExponential(2).replace('+', '');
  return `${v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : Math.floor(v)}${units[u]}`;
}

// The degree (0..DEGREES-1) with pitch class pc nearest to degree d.
function nearestDegree(d, pc) {
  let best = pc; let bd = Infinity;
  for (let x = pc; x < DEGREES; x += 7) { const dd = Math.abs(x - d); if (dd < bd) { bd = dd; best = x; } }
  return best;
}
const POLISH_KEY = Object.fromEntries(Object.keys(INSTRUMENTS).map((k) => [k, `polish_${k}`]));
function bitCount(n) { let c = 0; while (n) { n &= n - 1; c++; } return c; }

export class Game {
  constructor(seed = 1) {
    this.seed = seed;
    this.rng = makeRng(seed);
    this.recording = true; // false = don't collect events (fast Node sims)
    this.events = [];
    this.applause = 0;
    this.totalApplause = 0;
    this.perks = Object.fromEntries(Object.keys(PERKS).map((k) => [k, 0]));
    this.movement = 0;
    this.finished = false; // the Finale's Encore has been taken once
    this.finishTime = 0;
    this.playTime = 0;
    this.lifetimeNotes = 0;
    this.autoTune = false;
    this.stats = { hits: 0, chords: 0, encores: 0, bestBeat: 0, golden: 0, taps: 0 };
    this.rate = 0; // Notes per second, smoothed over the last 30 seconds
    this.rateRing = [];
    this.rateAcc = 0; this.rateT = 0;
    this.nextId = 1;
    this.startMovement();
  }

  // ---------- movement setup ----------
  startMovement() {
    this.notes = 0;
    this.movementNotes = 0;
    this.movementTime = 0;
    this.goalReached = false;
    this.upgrades = Object.fromEntries(Object.keys(UPGRADES).map((k) => [k, 0]));
    this.slots = makeSlots();
    this.rowSlots = null;
    for (const [r, c] of START_BELLS) {
      const s = this.slots.find((x) => x.row === r && x.col === c);
      if (s) s.inst = 'bell';
    }
    this.marbles = [];
    this.lifting = []; // seconds left for each marble riding the lift
    this.queue = this.ownedMarbles();
    this.dropTimer = 0.4;
    this.hopperT = 0;
    this.hopperX = WORLD.w / 2;
    this.beat = 0; this.bar = 0; this.chordIdx = 0;
    this.beatTimer = 0;
    this.beatValue = 0; this.beatTones = 0; // bit mask of the chord tones sounded this beat
    this.resonance = 0; // beats of gong resonance left
    this.acc = 0;
    // A new movement shows its own rate, not the last movement's.
    this.rate = 0; this.rateRing = []; this.rateAcc = 0; this.rateT = 0;
  }

  // Slots grouped by row, rebuilt if the slots array is replaced.
  rows() {
    if (!this.rowSlots || this.rowSlotsOf !== this.slots) {
      this.rowSlots = Array.from({ length: BOARD.rows }, () => []);
      for (const s of this.slots) this.rowSlots[s.row][s.col] = s;
      this.rowSlotsOf = this.slots;
    }
    return this.rowSlots;
  }

  get def() { return movementDef(this.movement); }
  get goal() { return movementGoal(this.movement); }
  get beatLen() { return 60 / this.def.bpm; }
  get beatPhase() { return this.beatTimer / this.beatLen; }
  get chord() {
    if (this.chordKey !== this.movement * 64 + this.chordIdx) { this.chordKey = this.movement * 64 + this.chordIdx; this.chordCache = chordTones(this.movement, this.chordIdx); }
    return this.chordCache;
  }
  midi(degree) { return midiOf(this.movement, degree); }

  ownedMarbles() { return Math.min(MACHINE.maxMarbles, MACHINE.startMarbles + this.upgrades.marble + PERKS.ensemble.add * this.perks.ensemble); }
  boardMarbles() { let n = 0; for (const m of this.marbles) if (!m.tap) n++; return n; }
  tapMarbles() { let n = 0; for (const m of this.marbles) if (m.tap) n++; return n; }
  tapMax() { return MACHINE.tapMax + UPGRADES.taps.add * this.upgrades.taps; }
  dropInterval() { return MACHINE.dropInterval * UPGRADES.hopper.mult ** this.upgrades.hopper * PERKS.baton.mult ** this.perks.baton; }
  liftTime() { return MACHINE.liftTime * UPGRADES.lift.mult ** this.upgrades.lift; }
  goldChance() { return PERKS.golden.add * this.perks.golden; }
  harmonyMult() { return SCORE.harmony + UPGRADES.harmony.add * this.upgrades.harmony; }
  chordMult() { return SCORE.chord + UPGRADES.chord.add * this.upgrades.chord; }
  globalMult() { return PERKS.ovation.mult ** this.perks.ovation; }
  instValue(kind) { return INSTRUMENTS[kind].value * POLISH_MULT ** (this.upgrades[POLISH_KEY[kind]] || 0) * this.globalMult(); }

  emit(e) { if (this.recording) this.events.push(e); }
  drain() { const e = this.events; this.events = []; return e; }

  // ---------- simulation ----------
  step(dt) {
    this.acc += Math.min(dt, 0.25);
    while (this.acc >= PHYS.step) {
      this.acc -= PHYS.step;
      this.tick(PHYS.step);
    }
  }

  tick(dt) {
    this.playTime += dt;
    this.movementTime += dt;
    // Hopper sweeps across the top and drops a marble every dropInterval.
    this.hopperT += dt;
    const span = WORLD.w / 2 - MACHINE.sweepMargin;
    this.hopperX = WORLD.w / 2 + span * Math.sin((this.hopperT / MACHINE.sweepPeriod) * Math.PI * 2);
    this.dropTimer -= dt;
    if (this.dropTimer <= 0) {
      if (this.queue > 0) {
        this.queue -= 1;
        const gold = this.rng.next() < this.goldChance();
        this.spawn(this.hopperX, false, gold);
      }
      this.dropTimer += this.dropInterval();
      if (this.dropTimer < 0) this.dropTimer = 0;
    }
    // Lift.
    for (let i = this.lifting.length - 1; i >= 0; i--) {
      this.lifting[i] -= dt;
      if (this.lifting[i] <= 0) { this.lifting.splice(i, 1); this.queue += 1; }
    }
    // Marbles.
    for (let i = this.marbles.length - 1; i >= 0; i--) {
      const m = this.marbles[i];
      this.moveMarble(m, dt);
      if (m.y > BOARD.collectY) {
        this.marbles.splice(i, 1);
        this.emit({ type: 'collect', x: m.x, tap: m.tap, id: m.id });
        if (!m.tap) this.lifting.push(this.liftTime());
      }
    }
    if (this.flashing) {
      let any = false;
      for (const s of this.slots) if (s.flash > 0) { s.flash = Math.max(0, s.flash - dt * 4); any = true; }
      this.flashing = any;
    }
    // Beat clock.
    this.beatTimer += dt;
    if (this.beatTimer >= this.beatLen) {
      this.beatTimer -= this.beatLen;
      this.endBeat();
    }
    // Earnings rate.
    this.rateT += dt;
    if (this.rateT >= 1) {
      this.rateT -= 1;
      this.rateRing.push(this.rateAcc);
      this.rateAcc = 0;
      if (this.rateRing.length > 30) this.rateRing.shift();
      let sum = 0;
      for (const v of this.rateRing) sum += v;
      this.rate = sum / this.rateRing.length;
    }
  }

  spawn(x, tap, gold) {
    const m = {
      id: this.nextId++, x: Math.max(BOARD.wallL + 8, Math.min(BOARD.wallR - 8, x)), y: BOARD.hopperY,
      vx: (this.rng.next() - 0.5) * 30, vy: 20, tap, gold, slow: 0, last: new Map(), lastSlot: -1, same: 0, kicks: 0,
    };
    this.marbles.push(m);
    this.emit({ type: 'drop', x: m.x, y: m.y, tap, gold, id: m.id });
    return m;
  }

  // The tap verb: drop a tap marble at x (world units). Tap marbles score like any other but vanish at the bottom.
  tap(x) {
    if (this.tapMarbles() >= this.tapMax()) return false;
    this.spawn(x, true, false);
    this.stats.taps += 1;
    return true;
  }

  moveMarble(m, dt) {
    const R = PHYS.marbleR;
    m.vy += PHYS.gravity * dt;
    const sp2 = m.vx * m.vx + m.vy * m.vy;
    if (sp2 > PHYS.maxSpeed * PHYS.maxSpeed) { const k = PHYS.maxSpeed / Math.sqrt(sp2); m.vx *= k; m.vy *= k; }
    m.x += m.vx * dt;
    m.y += m.vy * dt;
    // Walls.
    if (m.x < BOARD.wallL + R) { m.x = BOARD.wallL + R; m.vx = Math.abs(m.vx) * PHYS.wallBounce; }
    if (m.x > BOARD.wallR - R) { m.x = BOARD.wallR - R; m.vx = -Math.abs(m.vx) * PHYS.wallBounce; }
    const rowF = (m.y - BOARD.y0) / BOARD.dy;
    if (NEAREST_ONLY) {
      // Only the nearest slot can be in reach.
      const row = Math.round(rowF);
      if (row >= 0 && row < BOARD.rows && Math.abs(m.y - (BOARD.y0 + row * BOARD.dy)) < MAX_REACH) {
        const list = this.rows()[row];
        const col = Math.round((m.x - BOARD.x0 - (row % 2 ? BOARD.dx / 2 : 0)) / BOARD.dx);
        const s = list[col];
        if (s && Math.abs(s.x - m.x) < MAX_REACH) this.collide(m, s);
      }
    } else {
      // Slots near the marble: rows within reach.
      const r0 = Math.max(0, Math.floor(rowF - 0.6));
      const r1 = Math.min(BOARD.rows - 1, Math.ceil(rowF + 0.6));
      if (r1 >= 0 && r0 < BOARD.rows) {
        for (const s of this.slots) {
          if (s.row < r0 || s.row > r1 || Math.abs(s.x - m.x) > 30) continue;
          this.collide(m, s);
        }
      }
    }
    // Stuck guard: a marble resting on something gets nudged off.
    if (m.vx * m.vx + m.vy * m.vy < PHYS.stuckSpeed * PHYS.stuckSpeed) {
      m.slow += dt;
      if (m.slow > PHYS.stuckTime) { m.vx += (this.rng.next() < 0.5 ? -1 : 1) * 70; m.vy -= 30; m.slow = 0; }
    } else m.slow = 0;
  }

  collide(m, s) {
    const R = PHYS.marbleR;
    const inst = s.inst ? INSTRUMENTS[s.inst] : null;
    let cx = s.x; let cy = s.y; let rr;
    if (!inst) rr = BOARD.pinR;
    else if (inst.shape === 'bar') {
      // Closest point on the tilted bar.
      const ax = Math.cos(inst.tilt) * inst.half; const ay = Math.sin(inst.tilt) * inst.half * s.tilt;
      const px = m.x - s.x; const py = m.y - s.y;
      const t = Math.max(-1, Math.min(1, (px * ax + py * ay) / (ax * ax + ay * ay)));
      cx = s.x + ax * t; cy = s.y + ay * t; rr = inst.r;
    } else rr = inst.r;
    const dx = m.x - cx; const dy = m.y - cy;
    const d2 = dx * dx + dy * dy;
    const reach = rr + R;
    if (d2 >= reach * reach) return;
    const d = Math.sqrt(d2) || 0.001;
    const nx = dx / d; const ny = dy / d;
    const vn = m.vx * nx + m.vy * ny;
    if (inst && inst.shape === 'sensor') {
      const speed = Math.sqrt(m.vx * m.vx + m.vy * m.vy);
      // Harp: the marble falls through the strings and is slowed a little.
      if (this.canHit(m, s)) { m.vx *= 0.85; m.vy *= 0.8; this.hit(m, s, speed); }
      return;
    }
    // Push out and bounce.
    m.x = cx + nx * reach; m.y = cy + ny * reach;
    if (vn < 0) {
      const e = inst ? inst.bounce : PHYS.pinBounce;
      m.vx -= (1 + e) * vn * nx; m.vy -= (1 + e) * vn * ny;
      // Tangential friction.
      const tx = -ny; const ty = nx; const vt = m.vx * tx + m.vy * ty;
      m.vx -= vt * (1 - PHYS.friction) * tx; m.vy -= vt * (1 - PHYS.friction) * ty;
      // A drum throws the marble back up, a few times per trip down the board.
      if (inst && inst.kick && ny < 0.2 && m.kicks < PHYS.maxKicks) {
        m.kicks += 1;
        m.vy = Math.min(m.vy, -inst.kick);
        m.vx += (this.rng.next() - 0.5) * 120;
      }
      if (!inst) {
        if (-vn > 40) this.emit({ type: 'pin', slot: s.i, x: s.x, y: s.y, speed: -vn });
      } else if (this.canHit(m, s)) this.hit(m, s, -vn);
    }
  }

  canHit(m, s) {
    const t = m.last.get(s.i);
    if (t !== undefined && this.playTime - t < PHYS.rehit) { m.last.set(s.i, this.playTime); return false; }
    m.last.set(s.i, this.playTime);
    // A marble trapped bouncing on one drum gets knocked sideways.
    if (m.lastSlot === s.i) { m.same += 1; if (m.same > 5) { m.vx += (m.x < s.x ? -1 : 1) * 110; m.same = 0; } } else { m.lastSlot = s.i; m.same = 0; }
    return true;
  }

  hit(m, s, speed) {
    const inst = INSTRUMENTS[s.inst];
    const tones = this.chord;
    const inChord = !inst.pitched || tones.includes(s.degree % 7);
    let value = this.instValue(s.inst);
    if (inChord) value *= this.harmonyMult();
    if (m.gold) value *= MACHINE.goldValue;
    if (this.resonance > 0) value *= SCORE.resonance;
    this.earn(value);
    this.beatValue += value;
    if (inst.pitched && inChord) this.beatTones |= 1 << (s.degree % 7);
    if (inst.resonance) { this.resonance = Math.max(this.resonance, inst.resonance); this.emit({ type: 'resonance', beats: inst.resonance }); }
    s.flash = 1; this.flashing = true;
    this.stats.hits += 1;
    if (m.gold) this.stats.golden += 1;
    this.emit({
      type: 'hit', slot: s.i, kind: s.inst, degree: s.degree, midi: inst.pitched ? this.midi(s.degree) : null,
      x: s.x, y: s.y, mx: m.x, my: m.y, value, inChord, gold: m.gold, speed, id: m.id,
    });
  }

  earn(v, live = true) {
    this.notes += v;
    this.movementNotes += v;
    this.lifetimeNotes += v;
    if (live) this.rateAcc += v; // away earnings don't count toward Notes/s
    if (!this.goalReached && this.movementNotes >= this.goal) { this.goalReached = true; this.emit({ type: 'goal' }); }
  }

  endBeat() {
    // Score the beat that just ended: all three chord tones = a Full Chord.
    if (bitCount(this.beatTones) >= 3 && this.beatValue > 0) {
      const bonus = this.beatValue * (this.chordMult() - 1);
      this.earn(bonus);
      this.stats.chords += 1;
      this.emit({ type: 'chord', value: bonus, total: this.beatValue + bonus, tones: this.chord.slice(), chordIdx: this.chordIdx });
    }
    this.stats.bestBeat = Math.max(this.stats.bestBeat, this.beatValue);
    this.beatValue = 0; this.beatTones = 0;
    if (this.resonance > 0) this.resonance -= 1;
    this.beat += 1;
    const downbeat = this.beat % BEATS_PER_BAR === 0;
    if (downbeat) {
      this.bar += 1;
      this.chordIdx = this.bar % this.def.chords.length;
      if (this.autoTune) this.runAutoTune();
    }
    this.emit({ type: 'beat', beat: this.beat, bar: this.bar, downbeat, chordIdx: this.chordIdx, root: this.def.chords[this.chordIdx] });
  }

  // Perfect Pitch: every pitched instrument moves to a tone of the current chord, and the board is
  // spread evenly over the three tones so Full Chords keep sounding.
  runAutoTune() {
    const tones = this.chord;
    const count = [0, 0, 0];
    const pitched = [];
    const out = [];
    for (const s of this.slots) {
      if (!s.inst || !INSTRUMENTS[s.inst].pitched) continue;
      pitched.push(s);
      const j = tones.indexOf(s.degree % 7);
      if (j >= 0) count[j] += 1; else out.push(s);
    }
    // Out-of-chord instruments go to the least-used chord tone (the nearest one on a tie).
    for (const s of out) {
      let bestJ = 0; let bestScore = Infinity;
      for (let j = 0; j < 3; j++) {
        const sc = count[j] * 100 + Math.abs(nearestDegree(s.degree, tones[j]) - s.degree);
        if (sc < bestScore) { bestScore = sc; bestJ = j; }
      }
      s.degree = nearestDegree(s.degree, tones[bestJ]);
      count[bestJ] += 1;
    }
    // Even out the tones: move instruments from the most used tone to the least used one.
    for (let guard = 0; guard < pitched.length; guard++) {
      let hi = 0; let lo = 0;
      for (let j = 1; j < 3; j++) { if (count[j] > count[hi]) hi = j; if (count[j] < count[lo]) lo = j; }
      if (count[hi] - count[lo] < 2) break;
      let pick = null; let dist = Infinity;
      for (const s of pitched) {
        if (s.degree % 7 !== tones[hi]) continue;
        const d = Math.abs(nearestDegree(s.degree, tones[lo]) - s.degree);
        if (d < dist) { dist = d; pick = s; }
      }
      pick.degree = nearestDegree(pick.degree, tones[lo]);
      count[hi] -= 1; count[lo] += 1;
    }
    this.emit({ type: 'autotune' });
  }

  // ---------- shop: instruments ----------
  unlocked(kind) { return INSTRUMENTS[kind].unlock <= this.movement; }
  countOf(kind) { return this.slots.filter((s) => s.inst === kind).length; }
  instCost(kind) {
    const inst = INSTRUMENTS[kind];
    return Math.ceil(inst.cost * inst.growth ** this.countOf(kind) * PERKS.repertoire.mult ** this.perks.repertoire);
  }
  canPlace(slotIdx, kind) {
    const s = this.slots[slotIdx];
    return !!s && !s.inst && this.unlocked(kind) && this.notes >= this.instCost(kind);
  }
  place(slotIdx, kind) {
    if (!this.canPlace(slotIdx, kind)) return false;
    this.notes -= this.instCost(kind);
    const s = this.slots[slotIdx];
    s.inst = kind;
    if (this.autoTune && INSTRUMENTS[kind].pitched) this.runAutoTune();
    this.emit({ type: 'place', slot: slotIdx, kind, x: s.x, y: s.y });
    return true;
  }
  sellValue(slotIdx) {
    const s = this.slots[slotIdx];
    if (!s || !s.inst) return 0;
    const inst = INSTRUMENTS[s.inst];
    return Math.floor(inst.cost * inst.growth ** (this.countOf(s.inst) - 1) * SELL_REFUND * PERKS.repertoire.mult ** this.perks.repertoire);
  }
  sell(slotIdx) {
    const s = this.slots[slotIdx];
    if (!s || !s.inst) return false;
    this.notes += this.sellValue(slotIdx);
    const kind = s.inst;
    s.inst = null;
    this.emit({ type: 'sell', slot: slotIdx, kind, x: s.x, y: s.y });
    return true;
  }
  // Tuning is free: step a pitched instrument up or down the scale.
  retune(slotIdx, delta) {
    const s = this.slots[slotIdx];
    if (!s || !s.inst || !INSTRUMENTS[s.inst].pitched) return false;
    const d = Math.max(0, Math.min(DEGREES - 1, s.degree + delta));
    if (d === s.degree) return false;
    s.degree = d;
    this.emit({ type: 'retune', slot: slotIdx, degree: d, midi: this.midi(d), x: s.x, y: s.y });
    return true;
  }
  setDegree(slotIdx, degree) {
    const s = this.slots[slotIdx];
    if (!s || !s.inst || !INSTRUMENTS[s.inst].pitched) return false;
    return this.retune(slotIdx, degree - s.degree);
  }

  // ---------- shop: upgrades ----------
  upgradeCost(key) { const u = UPGRADES[key]; return Math.ceil(u.base * u.growth ** this.upgrades[key]); }
  upgradeAvailable(key) {
    const u = UPGRADES[key];
    if (this.upgrades[key] >= u.max) return false;
    if (u.kind === 'polish' && !this.unlocked(u.inst)) return false;
    if (u.kind === 'marble' && this.ownedMarbles() >= MACHINE.maxMarbles) return false;
    return true;
  }
  canUpgrade(key) { return this.upgradeAvailable(key) && this.notes >= this.upgradeCost(key); }
  buyUpgrade(key) {
    if (!this.canUpgrade(key)) return false;
    this.notes -= this.upgradeCost(key);
    this.upgrades[key] += 1;
    if (UPGRADES[key].kind === 'marble') this.queue += 1;
    this.emit({ type: 'upgrade', key, level: this.upgrades[key] });
    return true;
  }

  // ---------- Encore and perks ----------
  canEncore() { return this.movementNotes >= this.goal; }
  applauseFor() {
    if (!this.canEncore()) return 0;
    const base = APPLAUSE.base + APPLAUSE.perMovement * this.movement;
    return Math.floor(base * Math.sqrt(this.movementNotes / this.goal));
  }
  encore() {
    if (!this.canEncore()) return 0;
    const gained = this.applauseFor();
    this.applause += gained;
    this.totalApplause += gained;
    this.stats.encores += 1;
    const finale = this.movement === MOVEMENTS.length - 1 && !this.finished;
    if (finale) { this.finished = true; this.finishTime = this.playTime; }
    this.movement += 1;
    const autoTune = this.autoTune;
    this.startMovement();
    this.autoTune = autoTune && this.perks.autotune > 0;
    this.emit({ type: 'encore', applause: gained, movement: this.movement, finale });
    return gained;
  }
  perkCost(key) { const p = PERKS[key]; return Math.ceil(p.base * p.growth ** this.perks[key]); }
  canPerk(key) { return this.perks[key] < PERKS[key].max && this.applause >= this.perkCost(key); }
  buyPerk(key) {
    if (!this.canPerk(key)) return false;
    this.applause -= this.perkCost(key);
    const owned = this.ownedMarbles();
    this.perks[key] += 1;
    if (key === 'ensemble') this.queue += this.ownedMarbles() - owned;
    if (key === 'autotune') this.autoTune = true;
    this.emit({ type: 'perk', key, level: this.perks[key] });
    return true;
  }
  setAutoTune(on) {
    this.autoTune = !!on && this.perks.autotune > 0;
    if (this.autoTune) this.runAutoTune();
    return this.autoTune;
  }

  // ---------- offline and saves ----------
  offlineGain(seconds) {
    if (seconds < OFFLINE.minSeconds) return 0;
    const s = Math.min(seconds, OFFLINE.capHours * 3600);
    return this.rate * s * (OFFLINE.base + PERKS.nightshift.add * this.perks.nightshift);
  }
  applyOffline(seconds) {
    const g = this.offlineGain(seconds);
    if (g > 0) this.earn(g, false);
    return g;
  }

  save(now = Date.now()) {
    return {
      v: SAVE_VERSION, seed: this.seed, savedAt: now,
      notes: this.notes, movementNotes: this.movementNotes, lifetimeNotes: this.lifetimeNotes, movementTime: this.movementTime,
      applause: this.applause, totalApplause: this.totalApplause, movement: this.movement,
      finished: this.finished, finishTime: this.finishTime, playTime: this.playTime,
      upgrades: this.upgrades, perks: this.perks, autoTune: this.autoTune, stats: this.stats, rate: this.rate,
      slots: this.slots.map((s) => [s.inst, s.degree]),
    };
  }
  static load(data) {
    if (!data || data.v !== SAVE_VERSION) return null;
    const g = new Game(data.seed || 1);
    Object.assign(g.perks, data.perks || {});
    g.movement = data.movement || 0;
    g.startMovement();
    for (const k of ['notes', 'movementNotes', 'lifetimeNotes', 'movementTime', 'applause', 'totalApplause', 'finished', 'finishTime', 'playTime', 'rate']) {
      if (data[k] !== undefined) g[k] = data[k];
    }
    Object.assign(g.upgrades, data.upgrades || {});
    Object.assign(g.stats, data.stats || {});
    g.autoTune = !!data.autoTune && g.perks.autotune > 0;
    (data.slots || []).forEach(([inst, degree], i) => {
      if (g.slots[i]) { g.slots[i].inst = inst && INSTRUMENTS[inst] ? inst : null; g.slots[i].degree = degree ?? g.slots[i].degree; }
    });
    g.goalReached = g.movementNotes >= g.goal;
    g.queue = g.ownedMarbles();
    g.rateRing = g.rate ? [g.rate] : [];
    return g;
  }
}

export { INSTRUMENT_ORDER };
