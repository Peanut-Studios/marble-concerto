// Automated playtest. Run: node tests/playtest.mjs
// Rule checks on the pure logic, then the bot plays whole concerts (Node, no DOM).
// Exit code 0 = pass, 1 = fail. Update the bot when the mechanic changes;
// never delete checks to make it pass.
import {
  INSTRUMENTS, UPGRADES, PERKS, MOVEMENTS, MACHINE, OFFLINE, DEGREES, SCORE, START_BELLS, PHYS, POLISH_MULT,
} from '../game/js/data.js';
import { Game, fmt, chordTones, movementGoal } from '../game/js/logic.js';
import { Bot, applyAction } from '../game/js/bot.js';

const T0 = performance.now();
const failures = [];
function check(ok, what) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
}
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(a), Math.abs(b));
const min = (s) => `${(s / 60).toFixed(1)} min`;

// A hand-made marble, for calling hit() directly.
function marble(g, gold = false) {
  return { id: g.nextId++, x: 0, y: 0, vx: 0, vy: 0, tap: false, gold, slow: 0, last: new Map(), lastSlot: -1, same: 0, kicks: 0 };
}
const emptySlot = (g) => g.slots.find((s) => !s.inst);
const emptySlots = (g, n) => g.slots.filter((s) => !s.inst).slice(0, n);

// ---------------------------------------------------------------- rules
function checkRules() {
  console.log('== rules');
  // Start of a concert.
  let g = new Game(1);
  check(g.movement === 0 && g.notes === 0 && g.slots.filter((s) => s.inst === 'bell').length === START_BELLS.length,
    `a new game starts in movement 1 with ${START_BELLS.length} bells and 0 Notes`);
  check(g.ownedMarbles() === MACHINE.startMarbles && g.queue === MACHINE.startMarbles, 'it starts with the starting marbles in the hopper');

  // Placing.
  const s = emptySlot(g);
  check(!g.canPlace(s.i, 'bell') && !g.place(s.i, 'bell'), 'you cannot place without Notes');
  g.notes = 1e9;
  check(!g.unlocked('harp') && !g.canPlace(s.i, 'harp') && !g.place(s.i, 'harp'), 'locked instruments cannot be placed (harp in movement 1)');
  const occupied = g.slots.find((x) => x.inst);
  check(!g.canPlace(occupied.i, 'marimba') && !g.place(occupied.i, 'marimba'), 'you cannot place on an occupied slot');
  const cost = g.instCost('bell');
  const before = g.notes;
  check(g.place(s.i, 'bell') && s.inst === 'bell' && near(g.notes, before - cost), `placing costs Notes (${cost}) and fills the slot`);
  check(g.instCost('bell') > cost, 'the next bell costs more');
  check(!g.place(9999, 'bell') && !g.canPlace(-1, 'bell'), 'placing on a slot that does not exist fails');

  // Selling.
  const refund = g.sellValue(s.i);
  const n0 = g.notes;
  check(refund > 0 && refund < cost && g.sell(s.i) && s.inst === null && near(g.notes, n0 + refund), `selling refunds part of the price (${refund} of ${cost})`);
  check(!g.sell(s.i) && g.sellValue(s.i) === 0, 'selling an empty slot does nothing');

  // Tuning.
  g.place(s.i, 'bell');
  const n1 = g.notes;
  const d0 = s.degree;
  check(g.retune(s.i, 1) && s.degree === Math.min(DEGREES - 1, d0 + 1) && g.notes === n1, 'retuning steps the degree and is free');
  g.setDegree(s.i, DEGREES - 1);
  check(s.degree === DEGREES - 1 && !g.retune(s.i, 1) && s.degree === DEGREES - 1, `tuning stops at the top degree (${DEGREES - 1})`);
  g.setDegree(s.i, 0);
  check(s.degree === 0 && !g.retune(s.i, -1) && s.degree === 0, 'tuning stops at degree 0');
  check(g.midi(7) === g.midi(0) + 12, 'degree 7 is an octave above degree 0');
  const pin = emptySlot(g);
  check(!g.retune(pin.i, 1), 'an empty slot cannot be tuned');

  // Harmony: hits on hand-made marbles.
  g = new Game(2);
  g.recording = true;
  g.chordIdx = 0;
  const tones = g.chord;
  check(tones.length === 3 && JSON.stringify(tones) === JSON.stringify(chordTones(0, 0)) && tones.every((q) => q >= 0 && q < 7), 'the chord is three pitch classes');
  const [a, b, c, d, e] = emptySlots(g, 5);
  a.inst = 'bell'; a.degree = tones[0];
  const outPc = [0, 1, 2, 3, 4, 5, 6].find((q) => !tones.includes(q));
  b.inst = 'bell'; b.degree = outPc;
  let m0 = g.notes;
  g.hit(marble(g), a, 100);
  const inVal = g.notes - m0;
  check(near(inVal, g.instValue('bell') * g.harmonyMult()), `an in-chord pitched hit pays x${g.harmonyMult()} (${inVal})`);
  g.endBeat(); g.chordIdx = 0;
  m0 = g.notes;
  g.hit(marble(g), b, 100);
  check(near(g.notes - m0, g.instValue('bell')), 'an out-of-chord pitched hit pays the base value');
  g.endBeat(); g.chordIdx = 0;
  // Percussion is always in harmony, whatever its degree.
  g.movement = 2; c.inst = 'drum';
  for (const deg of [0, 1, 3]) {
    c.degree = deg; m0 = g.notes;
    g.hit(marble(g), c, 100);
    if (!near(g.notes - m0, g.instValue('drum') * g.harmonyMult())) { check(false, 'percussion is always in harmony'); break; }
    if (deg === 3) check(true, 'percussion is always in harmony');
  }
  g.endBeat(); g.movement = 0; g.chordIdx = 0; g.drain();
  // A Full Chord: all three chord tones in one beat.
  b.degree = tones[1]; d.inst = 'marimba'; d.degree = tones[2] + 7;
  m0 = g.notes;
  for (const sl of [a, b, d]) g.hit(marble(g), sl, 100);
  const beatValue = g.notes - m0;
  g.endBeat();
  const ev = g.drain();
  const chordEv = ev.find((x) => x.type === 'chord');
  check(!!chordEv && near(chordEv.value, beatValue * (g.chordMult() - 1)) && near(g.notes - m0, beatValue * g.chordMult()) && g.stats.chords === 1,
    `a beat with all three chord tones is a Full Chord: the beat pays x${g.chordMult()}`);
  g.chordIdx = 0;
  g.hit(marble(g), a, 100); g.hit(marble(g), b, 100);
  g.endBeat();
  check(!g.drain().some((x) => x.type === 'chord'), 'two of three chord tones is not a Full Chord');
  // Gold and gong resonance.
  g.chordIdx = 0; m0 = g.notes;
  g.hit(marble(g, true), a, 100);
  check(near(g.notes - m0, g.instValue('bell') * g.harmonyMult() * MACHINE.goldValue), `a golden marble pays x${MACHINE.goldValue}`);
  g.endBeat();
  g.movement = 3; e.inst = 'gong'; g.chordIdx = 0;
  g.hit(marble(g), e, 100);
  m0 = g.notes;
  g.hit(marble(g), a, 100);
  check(g.resonance === INSTRUMENTS.gong.resonance && g.drain().some((x) => x.type === 'resonance') && near(g.notes - m0, g.instValue('bell') * g.harmonyMult() * SCORE.resonance),
    'a gong strike starts resonance: hits pay double');
  for (let i = 0; i < INSTRUMENTS.gong.resonance; i++) g.endBeat();
  check(g.resonance === 0, 'resonance fades after its beats');

  // A real marble from a tap lands on a bell and scores.
  g = new Game(3);
  g.recording = true;
  const bell = g.slots.find((x) => x.inst === 'bell' && x.row === Math.min(...START_BELLS.map((rc) => rc[0])));
  check(g.tap(bell.x), 'tapping drops a marble');
  let hitIt = false;
  for (let i = 0; i < 60 && !hitIt; i++) { g.step(0.05); hitIt = g.drain().some((x) => x.type === 'hit' && x.slot === bell.i); }
  check(hitIt, 'a tapped marble falls onto the bell below and plays it');
  while (g.tap(100));
  check(g.tapMarbles() === g.tapMax() && !g.tap(100), `at most ${MACHINE.tapMax} tap marbles at once`);

  // Upgrades.
  g = new Game(4);
  g.notes = 1e12;
  for (const key of ['marble', 'hopper', 'lift', 'harmony', 'chord', 'taps', 'polish_bell']) {
    const c0 = g.upgradeCost(key); const l0 = g.upgrades[key];
    const ok = g.buyUpgrade(key);
    if (!(ok && g.upgrades[key] === l0 + 1 && g.upgradeCost(key) > c0)) { check(false, `upgrade ${key} raises its level and its cost`); break; }
    if (key === 'polish_bell') check(true, 'every upgrade raises its level and its cost');
  }
  check(g.ownedMarbles() === MACHINE.startMarbles + 1 && g.queue === MACHINE.startMarbles + 1, 'Another Marble adds a marble to the hopper');
  check(near(g.instValue('bell'), INSTRUMENTS.bell.value * POLISH_MULT), `Polish multiplies an instrument's value by ${POLISH_MULT}`);
  check(!g.upgradeAvailable('polish_harp') && !g.buyUpgrade('polish_harp'), 'polish for a locked instrument is not for sale');
  g.notes = 0;
  check(!g.canUpgrade('marble') && !g.buyUpgrade('marble'), 'upgrades need Notes');
  g.notes = 1e300;
  for (let i = 0; i < 200; i++) g.buyUpgrade('marble');
  check(g.ownedMarbles() === MACHINE.maxMarbles && !g.upgradeAvailable('marble'), `marbles stop at ${MACHINE.maxMarbles}`);
  for (let i = 0; i < 50; i++) g.buyUpgrade('hopper');
  check(g.upgrades.hopper === UPGRADES.hopper.max, 'upgrades stop at their max level');

  // Encore.
  g = new Game(5);
  g.notes = 1e6;
  g.place(emptySlot(g).i, 'marimba');
  g.buyUpgrade('marble');
  g.perks.ovation = 1;
  g.applause = 3;
  check(!g.canEncore() && g.encore() === 0 && g.movement === 0, 'no Encore before the goal');
  g.earn(g.goal * 4 - g.movementNotes);
  check(g.goalReached && g.canEncore(), 'reaching the goal opens the Encore');
  const want = g.applauseFor();
  check(want > 0 && want > new Game(5).applauseFor(), `the Encore is worth Applause (${want})`);
  check(!g.unlocked('harp'), 'the harp is locked in movement 1');
  const got = g.encore();
  check(got === want && g.applause === 3 + want && g.totalApplause === want && g.perks.ovation === 1, 'the Encore pays Applause and keeps perks');
  check(g.movement === 1 && g.notes === 0 && g.movementNotes === 0 && !g.goalReached, 'the Encore moves on to the next movement with 0 Notes');
  check(Object.values(g.upgrades).every((v) => v === 0) && g.countOf('marimba') === 0 && g.countOf('bell') === START_BELLS.length, 'the Encore resets the board and the upgrades');
  check(g.unlocked('harp') && !g.unlocked('drum'), 'movement 2 unlocks the harp');
  check(g.goal > MOVEMENTS[0].goal && g.def.id === MOVEMENTS[1].id, 'the next movement has a bigger goal');
  check(!g.finished, 'not finished after movement 1');
  for (let k = 1; k < MOVEMENTS.length; k++) { g.earn(g.goal); g.encore(); }
  check(g.finished && g.movement === MOVEMENTS.length && g.unlocked('gong'), 'the Finale Encore finishes the concert');
  check(g.def.id === 'finale' && g.goal === movementGoal(MOVEMENTS.length) && g.goal > MOVEMENTS.at(-1).goal, 'after the Finale it repeats with a bigger goal (endless)');
  g.earn(g.goal); g.encore();
  check(g.finished && g.movement === MOVEMENTS.length + 1, 'endless Encores keep going');

  // Perks.
  g = new Game(6);
  g.applause = 100;
  const pc = g.perkCost('ovation');
  check(g.buyPerk('ovation') && g.applause === 100 - pc && g.perkCost('ovation') > pc && near(g.globalMult(), PERKS.ovation.mult), 'perks cost Applause and get dearer');
  check(!g.autoTune && !g.setAutoTune(true), 'Auto-Tune needs Perfect Pitch');
  check(g.buyPerk('autotune') && g.autoTune, 'Perfect Pitch turns Auto-Tune on');
  const q0 = g.queue;
  check(g.buyPerk('ensemble') && g.ownedMarbles() === MACHINE.startMarbles + PERKS.ensemble.add && g.queue === q0 + PERKS.ensemble.add, 'Ensemble adds marbles at once');
  g.applause = 0;
  check(!g.buyPerk('golden'), 'perks need Applause');

  // Auto-Tune spreads the board over all three chord tones.
  g = new Game(7);
  g.perks.autotune = 1; g.setAutoTune(true);
  for (const sl of emptySlots(g, 25)) { sl.inst = 'marimba'; sl.degree = 6; }
  for (let bar = 0; bar < 8; bar++) {
    g.chordIdx = bar % g.def.chords.length;
    g.runAutoTune();
    const t = g.chord;
    const counts = t.map((q) => g.slots.filter((x) => x.inst && x.degree % 7 === q).length);
    const pitched = g.slots.filter((x) => x.inst).length;
    if (counts.reduce((x, y) => x + y, 0) !== pitched || Math.max(...counts) - Math.min(...counts) > 1) {
      check(false, `Auto-Tune puts every instrument on a chord tone, evenly (bar ${bar}: ${counts})`); break;
    }
    if (bar === 7) check(true, 'Auto-Tune puts every instrument on a chord tone, spread evenly over the three tones');
  }

  // Save and load.
  g = new Game(8);
  g.recording = false;
  g.notes = 1e7;
  for (let i = 0; i < 4; i++) g.place(emptySlot(g).i, 'marimba');
  g.buyUpgrade('marble'); g.buyUpgrade('polish_bell');
  g.retune(g.slots.find((x) => x.inst).i, 2);
  g.applause = 50; g.buyPerk('ovation'); g.buyPerk('autotune');
  for (let i = 0; i < 200; i++) g.step(0.25);
  g.stats.encores = 2;
  const saved = JSON.parse(JSON.stringify(g.save(12345)));
  const h = Game.load(saved);
  const same = (k) => JSON.stringify(h[k]) === JSON.stringify(g[k]);
  check(!!h && ['notes', 'movementNotes', 'lifetimeNotes', 'movementTime', 'applause', 'totalApplause', 'movement', 'finished', 'playTime', 'upgrades', 'perks', 'autoTune', 'stats', 'seed'].every(same),
    'save() -> Game.load() keeps Notes, Applause, movement, upgrades, perks, stats and Auto-Tune');
  check(h.slots.every((x, i) => x.inst === g.slots[i].inst && x.degree === g.slots[i].degree), 'save and load keep every instrument and its tuning');
  check(h.ownedMarbles() === g.ownedMarbles() && h.queue === h.ownedMarbles() && near(h.rate, g.rate), 'a loaded game has all its marbles and its Notes/s');
  check(Game.load(null) === null && Game.load({ v: -1 }) === null, 'a bad save loads as null');
  let ran = true;
  try { for (let i = 0; i < 40; i++) h.step(0.25); } catch { ran = false; }
  check(ran && h.notes > saved.notes, 'a loaded game keeps playing');

  // Offline earnings.
  g = new Game(9);
  g.rate = 10;
  check(g.offlineGain(OFFLINE.minSeconds - 1) === 0, 'no away earnings under a minute');
  check(near(g.offlineGain(3600), 10 * 3600 * OFFLINE.base), `away earnings are ${OFFLINE.base * 100}% of Notes/s`);
  check(near(g.offlineGain(100 * 3600), g.offlineGain(OFFLINE.capHours * 3600)), `away earnings stop at ${OFFLINE.capHours} hours`);
  const base = g.offlineGain(3600);
  g.perks.nightshift = 1;
  check(g.offlineGain(3600) > base, 'Night Shift raises away earnings');
  const r0 = g.rateAcc; const mn = g.movementNotes;
  const gain = g.applyOffline(3600);
  check(gain > 0 && near(g.movementNotes, mn + gain) && g.rateAcc === r0, 'away earnings count toward the goal but not toward Notes/s');

  // Number format.
  const f = [fmt(0), fmt(999), fmt(1500), fmt(2.5e6), fmt(1e15), fmt(2.5), fmt(1e40)];
  console.log(`     fmt: 0=${f[0]} 999=${f[1]} 1500=${f[2]} 2.5e6=${f[3]} 1e15=${f[4]} 2.5=${f[5]} 1e40=${f[6]}`);
  check(f[0] === '0' && f[1] === '999' && f[2] === '1.50K' && f[3] === '2.50M' && f[4] === '1.00Qa' && f[5] === '2.5', 'fmt formats 0, 999, 1500, 2.5e6, 1e15 and 2.5 sanely');
  check(f.every((x) => x.length <= 8) && fmt(-1500) === '-1.50K' && fmt(Infinity) === '∞', 'fmt stays short for huge, negative and infinite numbers');

  // Seeds.
  const trace = (seed) => {
    const x = new Game(seed); x.recording = false;
    for (let i = 0; i < 240; i++) x.step(0.25);
    return `${x.notes.toFixed(3)} ${x.marbles.map((mm) => mm.x.toFixed(2)).join(',')}`;
  };
  check(trace(11) !== trace(12), 'two seeds give different games');
  check(trace(11) === trace(11), 'the same seed gives the same game');

  // Step clamps big frames and substeps.
  g = new Game(10);
  g.step(5);
  check(g.playTime <= 0.25 + 1e-9 && g.playTime >= 0.25 - PHYS.step - 1e-9, `step(dt) clamps dt to 0.25 s (step(5) ran ${g.playTime.toFixed(3)} s)`);
}

// ---------------------------------------------------------------- bot runs
// The bot plays: decide every 0.25 s of game time; after an action it may click again at once.
function runBot({ seed, tune = true, playing = true, maxTime = 7200, stopAt = (g) => g.finished, watch = null }) {
  const g = new Game(seed);
  g.recording = false;
  const bot = new Bot({ seed, tune, playing });
  const res = { g, movements: [], buys: [], firstBuy: null, decideMs: 0, decides: 0, mutated: 0 };
  let mStart = { chords: 0, hits: 0 };
  const hist = []; // movementNotes once a second, for checking Notes/s
  let nextSec = 0;
  while (!stopAt(g) && g.playTime < maxTime) {
    g.step(0.25);
    for (let k = 0; k < 8; k++) {
      const probe = res.decides % 97 === 0;
      const snap = probe ? JSON.stringify([g.save(0), g.slots, g.marbles.map((m) => [m.x, m.y, m.vx, m.vy]), g.queue, g.lifting]) : null;
      const t0 = performance.now();
      const a = bot.decide(g);
      res.decideMs += performance.now() - t0; res.decides++;
      if (probe && snap !== JSON.stringify([g.save(0), g.slots, g.marbles.map((m) => [m.x, m.y, m.vx, m.vy]), g.queue, g.lifting])) res.mutated++;
      if (!a) break;
      const mov = g.movement;
      const before = { time: g.movementTime, rate: g.rate, notes: g.movementNotes, owned: g.ownedMarbles(), insts: g.slots.filter((s) => s.inst).length, counts: countKinds(g), chords: g.stats.chords - mStart.chords };
      const ok = applyAction(g, a);
      if (ok && (a.type === 'place' || a.type === 'upgrade')) {
        res.buys.push({ t: g.playTime, m: g.movement, mt: g.movementTime });
        if (res.firstBuy === null) res.firstBuy = g.playTime;
      }
      if (ok && a.type === 'encore') {
        const ago = hist.length > 30 ? hist[hist.length - 31] : null;
        res.movements.push({ m: mov, ...before, perMin: before.chords / (before.time / 60), real30: ago === null ? null : (before.notes - ago) / 30 });
        mStart = { chords: g.stats.chords };
        hist.length = 0;
      }
      if (a.type === 'tap' || !ok) break;
    }
    if (g.playTime >= nextSec) { nextSec += 1; hist.push(g.movementNotes); }
    if (watch) watch(g);
  }
  return res;
}
function countKinds(g) { const c = {}; for (const s of g.slots) if (s.inst) c[s.inst] = (c[s.inst] || 0) + 1; return c; }
const kinds = (c) => Object.entries(c).map(([k, v]) => `${v} ${k}`).join(', ');

function checkBot() {
  console.log('== bot: a whole concert (seed 1)');
  // Marble watch: lifetimes on the board, conservation, drops per minute.
  const born = new Map(); let worstLife = 0; let lost = 0; let maxId = 0; let minuteDrops = 0; let nextMin = 60; const dropsPerMin = [];
  const watch = (g) => {
    const live = new Set();
    for (const m of g.marbles) {
      live.add(m.id);
      if (!born.has(m.id)) born.set(m.id, g.playTime);
      if (m.id > maxId) { minuteDrops += m.id - maxId; maxId = m.id; }
    }
    for (const [id, t] of born) if (!live.has(id)) { worstLife = Math.max(worstLife, g.playTime - t); born.delete(id); }
    for (const t of born.values()) worstLife = Math.max(worstLife, g.playTime - t);
    let onBoard = 0; for (const m of g.marbles) if (!m.tap) onBoard++;
    if (onBoard + g.lifting.length + g.queue !== g.ownedMarbles()) lost++;
    if (g.playTime >= nextMin) { dropsPerMin.push(minuteDrops); minuteDrops = 0; nextMin += 60; }
  };
  const run = runBot({ seed: 1, watch });
  const { g, movements: mv } = run;
  for (const x of mv) {
    console.log(`     ${MOVEMENTS[Math.min(x.m, 3)].name.padEnd(14)} ${min(x.time).padStart(9)}  Notes/s ${fmt(x.rate).padStart(6)}  Full Chords/min ${x.perMin.toFixed(0).padStart(3)}  marbles ${String(x.owned).padStart(2)}  board: ${kinds(x.counts)}`);
  }
  console.log(`     finished in ${min(g.finishTime)}; ${run.buys.length} purchases; decide() ${(run.decideMs / run.decides * 1000).toFixed(0)} µs avg`);
  check(g.finished && mv.length === MOVEMENTS.length, 'the bot finishes the Finale');
  check(mv[0].time >= 5 * 60 && mv[0].time <= 12 * 60, `movement 1 Encore in 5-12 min (${min(mv[0].time)})`);
  for (const x of mv.slice(1)) check(x.time >= 8 * 60 && x.time <= 25 * 60, `${MOVEMENTS[x.m].name} takes 8-25 min (${min(x.time)})`);
  check(g.finishTime >= 45 * 60 && g.finishTime <= 120 * 60, `the whole concert takes 45-120 min (${min(g.finishTime)})`);
  check(run.firstBuy !== null && run.firstBuy <= 20, `first purchase within 20 s (${run.firstBuy?.toFixed(1)} s)`);
  // Something to buy every 10-40 s: the median gap between purchases, per movement, stays short.
  const gaps = [];
  for (let i = 1; i < run.buys.length; i++) if (run.buys[i].m === run.buys[i - 1].m) gaps.push(run.buys[i].t - run.buys[i - 1].t);
  gaps.sort((x, y) => x - y);
  const p90 = gaps[Math.floor(gaps.length * 0.9)]; const worst = gaps.at(-1);
  console.log(`     gaps between purchases: median ${gaps[gaps.length >> 1].toFixed(1)} s, 90% under ${p90.toFixed(1)} s, longest ${worst.toFixed(0)} s`);
  check(p90 <= 40, `nine purchases in ten come within 40 s of the last (${p90.toFixed(1)} s)`);
  check(worst <= 240, `never more than 4 min without a purchase (${worst.toFixed(0)} s)`);
  for (let k = 0; k < 4; k++) {
    const per = run.buys.filter((b) => b.m === k);
    const half = per.filter((b) => b.mt > mv[k].time / 2).length;
    if (half < 10) { check(false, `${MOVEMENTS[k].name}: still buying in the second half (${half})`); break; }
    if (k === 3) check(true, 'every movement still has purchases in its second half');
  }
  check(mv.every((x) => x.insts >= 25 && x.owned >= 15), 'the board fills up and the marble count grows every movement');
  check(mv.every((x, i) => i === 0 || x.owned >= mv[i - 1].owned), 'each movement ends with at least as many marbles as the last');
  const newInst = ['harp', 'drum', 'gong'];
  check(newInst.every((k, i) => (mv[i + 1].counts[k] || 0) >= 3), `each movement's new instrument is worth buying (${newInst.map((k, i) => `${mv[i + 1].counts[k] || 0} ${k}`).join(', ')})`);
  check(mv.every((x) => x.perMin >= 10), `Full Chords sound regularly (${mv.map((x) => x.perMin.toFixed(0)).join(', ')} per min)`);
  check(mv.every((x) => x.real30 === null || (x.rate > 0 && x.rate / x.real30 > 0.5 && x.rate / x.real30 < 2)), `Notes/s matches what was really earned in the last 30 s (${mv.map((x) => (x.rate / x.real30).toFixed(2)).join(', ')})`);
  check(Number.isFinite(g.lifetimeNotes) && MOVEMENTS.at(-1).goal >= 1e9 && MOVEMENTS.at(-1).goal <= 2e11, `numbers stay sane: Finale goal ${fmt(MOVEMENTS.at(-1).goal)}, lifetime ${fmt(g.lifetimeNotes)}`);
  check(g.perks.autotune === 1 && g.autoTune, 'the bot buys Perfect Pitch and turns Auto-Tune on');
  check(Object.values(g.perks).reduce((a, b) => a + b, 0) >= 8, `the bot spends Applause on perks (${Object.entries(g.perks).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(', ')})`);
  check(lost === 0, 'marbles are never lost: board + lift + hopper = owned');
  check(worstLife < 60, `no marble stays on the board a minute (longest ${worstLife.toFixed(1)} s)`);
  check(dropsPerMin.length > 0 && Math.min(...dropsPerMin) >= 20, `marbles keep cycling: at least 20 drops every minute (min ${Math.min(...dropsPerMin)})`);
  check(run.mutated === 0, 'decide() only reads the game (state unchanged across sampled calls)');
  check(run.decideMs / run.decides < 1, 'decide() is cheap (under 1 ms)');
  return run;
}

function checkTuning() {
  console.log('== tuning: tuned bot vs a bot that never retunes (movement 1, 8 min)');
  let tuned = 0; let flat = 0; let ct = 0; let cf = 0;
  for (const seed of [1, 2, 3]) {
    const stop = (g) => g.movementTime >= 480 || g.movement > 0;
    const a = runBot({ seed, stopAt: stop, maxTime: 480 }).g;
    const b = runBot({ seed, tune: false, stopAt: stop, maxTime: 480 }).g;
    // Neither takes the Encore in 8 min? Compare the movement's Notes either way.
    console.log(`     seed ${seed}: tuned ${fmt(a.lifetimeNotes)} (${a.stats.chords} Full Chords), untuned ${fmt(b.lifetimeNotes)} (${b.stats.chords})`);
    tuned += a.lifetimeNotes; flat += b.lifetimeNotes; ct += a.stats.chords; cf += b.stats.chords;
  }
  const ratio = tuned / flat;
  check(ratio >= 1.3, `tuning pays: tuned earns ${ratio.toFixed(1)}x the untuned bot over movement 1`);
  check(ct > cf, 'tuning sounds more Full Chords');
  return ratio;
}

function checkIdle() {
  console.log('== idle player (never buys, never taps)');
  const { g } = runBot({ seed: 1, playing: false, maxTime: 1800, stopAt: () => false });
  console.log(`     30 min: ${fmt(g.movementNotes)} of ${fmt(g.goal)} (Notes/s ${fmt(g.rate)})`);
  check(g.movementNotes > 0, 'the starting machine plays and earns on its own');
  check(!g.goalReached && g.movementNotes < g.goal, 'an idle player does not reach movement 1\'s goal in 30 min');
  check(g.slots.filter((s) => s.inst).length === START_BELLS.length && g.stats.taps === 0, 'the idle player never acted');
  return g;
}

function checkSeeds(first) {
  console.log('== variance: more seeds');
  const rows = [first];
  for (const seed of [2, 3, 4]) rows.push(runBot({ seed }));
  const totals = rows.map((r) => r.g.finishTime);
  for (const [i, r] of rows.entries()) {
    console.log(`     seed ${[1, 2, 3, 4][i]}: ${r.movements.map((x) => min(x.time).padStart(9)).join(' ')}  total ${min(r.g.finishTime)}`);
  }
  check(rows.every((r) => r.g.finished && r.g.finishTime <= 120 * 60 && r.g.finishTime >= 45 * 60), 'every seed finishes in 45-120 min');
  check(rows.every((r) => r.movements[0].time <= 12 * 60 && r.movements[0].time >= 5 * 60), 'every seed takes the first Encore in 5-12 min');
  check(Math.max(...totals) / Math.min(...totals) < 1.4, `seeds agree within 40% (${min(Math.min(...totals))} to ${min(Math.max(...totals))})`);
  const sameA = runBot({ seed: 7, maxTime: 120, stopAt: () => false }).g;
  const sameB = runBot({ seed: 7, maxTime: 120, stopAt: () => false }).g;
  check(sameA.notes === sameB.notes && sameA.stats.hits === sameB.stats.hits, 'a bot run is deterministic for a seed');
  return rows;
}

checkRules();
const main = checkBot();
const ratio = checkTuning();
const idle = checkIdle();
const rows = checkSeeds(main);

// Balance summary.
console.log('== balance summary (bot, seed 1)');
console.log('     movement        time      end Notes/s  Full Chords/min');
for (const x of main.movements) console.log(`     ${MOVEMENTS[x.m].name.padEnd(14)} ${min(x.time).padStart(9)}  ${fmt(x.rate).padStart(11)}  ${x.perMin.toFixed(0).padStart(15)}`);
const avg = (k) => rows.reduce((a, r) => a + r.movements[k].time, 0) / rows.length;
console.log(`     mean over ${rows.length} seeds: ${[0, 1, 2, 3].map((k) => min(avg(k))).join(' / ')}; total ${min(rows.reduce((a, r) => a + r.g.finishTime, 0) / rows.length)}`);
console.log(`     tuned vs untuned (movement 1): ${ratio.toFixed(1)}x; idle 30 min: ${fmt(idle.movementNotes)} of ${fmt(idle.goal)}`);
console.log(`     playtest time ${((performance.now() - T0) / 1000).toFixed(1)} s`);

if (failures.length) { console.log(`PLAYTEST FAIL (${failures.length})`); for (const f of failures) console.log(`  - ${f}`); process.exit(1); }
console.log('PLAYTEST PASS');
