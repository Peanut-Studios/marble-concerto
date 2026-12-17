// All tuning numbers and content for Marble Concerto. Pure data, no logic.
// docs/ARCHITECTURE.md describes how logic.js, scene.js, audio.js and the UI use it.

// The board, in world units. scene.js scales it to fit the stage.
export const WORLD = { w: 360, h: 560 };

export const BOARD = {
  rows: 8,
  cols: 7, // even rows have 7 slots, odd rows 6 (staggered like a pachinko board)
  x0: 36, dx: 48, // slot x = x0 + col*dx (+ dx/2 on odd rows)
  y0: 100, dy: 52, // slot y = y0 + row*dy
  wallL: 8, wallR: 352,
  hopperY: 34, // marbles drop from here
  collectY: 532, // below this a marble falls into the collector and rides the lift back up
  pinR: 3, // empty slots hold a small brass pin
};

export const PHYS = {
  step: 1 / 120,
  gravity: 520,
  marbleR: 5,
  maxSpeed: 420,
  pinBounce: 0.45,
  wallBounce: 0.5,
  friction: 0.985, // tangential speed kept on a bounce
  rehit: 0.18, // seconds before the same marble can score on the same instrument again
  stuckSpeed: 8, stuckTime: 1.5, // a marble this slow for this long gets nudged
  maxKicks: 3, // drums throw a marble back up at most this many times per trip down the board
};

// The machine: hopper sweep, drop rate, lift, tap marbles.
export const MACHINE = {
  sweepPeriod: 9, // seconds for the hopper to cross the board and back
  sweepMargin: 40,
  dropInterval: 0.5, // seconds between drops from the hopper (short, so every marble bought keeps cycling)
  liftTime: 2.4, // seconds from the collector back to the hopper
  startMarbles: 2,
  maxMarbles: 60,
  tapMax: 3, // tap marbles (clicked in) that can be on the board at once
  goldValue: 5, // a golden marble scores this many times more
};

// Instruments the player places in slots. shape: circle | bar (capsule) | sensor (no bounce).
// pitched: false = percussion (always in harmony, never a chord tone).
export const INSTRUMENTS = {
  bell: {
    name: 'Bell', unlock: 0, cost: 4, growth: 1.6, value: 1, pitched: true,
    shape: 'circle', r: 8, bounce: 0.6, tip: 'A brass bell. Cheap and bright.',
  },
  marimba: {
    name: 'Marimba', unlock: 0, cost: 150, growth: 1.8, value: 7, pitched: true,
    shape: 'bar', half: 14, r: 4, tilt: 0.32, bounce: 0.42, tip: 'A tilted rosewood bar. Marbles roll along it and change lanes.',
  },
  harp: {
    name: 'Harp', unlock: 1, cost: 4000, growth: 1.55, value: 45, pitched: true,
    shape: 'sensor', r: 11, bounce: 0, tip: 'Strings that marbles fall through. Plucked, never bounced.',
  },
  drum: {
    name: 'Drum', unlock: 2, cost: 9e4, growth: 1.6, value: 160, pitched: false,
    shape: 'circle', r: 11, bounce: 1.0, kick: 240, tip: 'A timpani that throws marbles back up. Percussion is always in harmony.',
  },
  gong: {
    name: 'Gong', unlock: 3, cost: 2.5e6, growth: 1.7, value: 1500, pitched: false,
    shape: 'circle', r: 14, bounce: 0.5, resonance: 4, tip: 'A great gong. Each strike doubles every hit for the next 4 beats.',
  },
};
export const INSTRUMENT_ORDER = ['bell', 'marimba', 'harp', 'drum', 'gong'];
export const SELL_REFUND = 0.5;

// Upgrades bought with Notes. They reset at each Encore.
// kind: what it changes in logic.js. cost = base * growth^level.
export const UPGRADES = {
  marble: { name: 'Another Marble', kind: 'marble', base: 15, growth: 1.7, max: 58, tip: 'One more marble in the machine.' },
  hopper: { name: 'Quick Hopper', kind: 'hopper', base: 60, growth: 3, max: 8, mult: 0.84, tip: 'Marbles drop 16% more often.' },
  lift: { name: 'Steam Lift', kind: 'lift', base: 90, growth: 3, max: 6, mult: 0.78, tip: 'The lift brings marbles back 22% faster.' },
  harmony: { name: 'Harmony', kind: 'harmony', base: 1000, growth: 6, max: 6, add: 0.5, tip: 'Notes in the current chord pay +0.5x more.' },
  chord: { name: 'Full Chord', kind: 'chord', base: 5000, growth: 8, max: 6, add: 1, tip: 'A beat that sounds all three chord tones pays +1x more.' },
  taps: { name: 'Nimble Fingers', kind: 'taps', base: 200, growth: 3, max: 5, add: 2, tip: 'Two more tap marbles on the board at once.' },
  polish_bell: { name: 'Polish Bells', kind: 'polish', inst: 'bell', base: 80, growth: 2, max: 60, tip: 'Bells pay 25% more (stacks).' },
  polish_marimba: { name: 'Polish Marimbas', kind: 'polish', inst: 'marimba', base: 1200, growth: 2, max: 60, tip: 'Marimbas pay 25% more (stacks).' },
  polish_harp: { name: 'Polish Harps', kind: 'polish', inst: 'harp', base: 3e4, growth: 2, max: 60, tip: 'Harps pay 25% more (stacks).' },
  polish_drum: { name: 'Polish Drums', kind: 'polish', inst: 'drum', base: 7e5, growth: 2, max: 60, tip: 'Drums pay 25% more (stacks).' },
  polish_gong: { name: 'Polish Gongs', kind: 'polish', inst: 'gong', base: 2e7, growth: 2, max: 60, tip: 'Gongs pay 25% more (stacks).' },
};
export const POLISH_MULT = 1.25;

// Applause perks: bought with Applause at an Encore, kept forever.
export const PERKS = {
  ensemble: { name: 'Ensemble', base: 1, growth: 1.6, max: 10, add: 2, tip: 'Start every movement with 2 more marbles.' },
  ovation: { name: 'Ovation', base: 2, growth: 1.7, max: 30, mult: 1.5, tip: 'Everything pays 1.5x more (stacks).' },
  baton: { name: 'Conductor\'s Baton', base: 2, growth: 2, max: 6, mult: 0.9, tip: 'The hopper drops 10% faster.' },
  golden: { name: 'Golden Marbles', base: 3, growth: 2, max: 5, add: 0.03, tip: '+3% of drops are golden and pay 5x.' },
  autotune: { name: 'Perfect Pitch', base: 6, growth: 1, max: 1, tip: 'Unlocks Auto-Tune: instruments retune to the current chord every bar.' },
  nightshift: { name: 'Night Shift', base: 2, growth: 2.2, max: 4, add: 0.125, tip: 'Earn +12.5% more while away (base 50%).' },
  repertoire: { name: 'Repertoire', base: 3, growth: 2.5, max: 6, mult: 0.85, tip: 'Instruments cost 15% less.' },
};
export const OFFLINE = { base: 0.5, capHours: 8, minSeconds: 60 };

// Music. Scale degrees are 0..13 (two octaves). Notes are midi numbers.
export const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
};
export const DEGREES = 14;
export const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
export const BEATS_PER_BAR = 4;

// The four movements: each one is a key, a tempo, a chord progression and a venue.
// chords: roots as scale degrees (0 = I). A chord is root, root+2, root+4 (a triad in the scale).
// goal: Notes earned in the movement before the Encore opens.
export const MOVEMENTS = [
  {
    id: 'prelude', name: 'I. Prelude', venue: 'The Music Box', key: 60, scale: 'major', bpm: 92,
    chords: [0, 4, 5, 3], goal: 3e6,
    theme: { bg: ['#1a1410', '#2b1d14', '#3a2718'], wood: '#5a3a22', wood2: '#3b2414', brass: '#d9a93f', brass2: '#8a6420', ivory: '#f3e6c8', accent: '#c8553d', glow: '#ffd98a' },
  },
  {
    id: 'nocturne', name: 'II. Nocturne', venue: 'The Moonlit Conservatory', key: 57, scale: 'minor', bpm: 74,
    chords: [0, 5, 2, 6], goal: 5e8,
    theme: { bg: ['#0b1426', '#12203a', '#1b2d4d'], wood: '#24324f', wood2: '#141e33', brass: '#c9b27a', brass2: '#6f6240', ivory: '#e6e9f2', accent: '#7fa7e0', glow: '#bcd4ff' },
  },
  {
    id: 'scherzo', name: 'III. Scherzo', venue: 'The Grand Ballroom', key: 55, scale: 'major', bpm: 118,
    chords: [0, 5, 1, 4], goal: 7e9,
    theme: { bg: ['#1c0c14', '#2e1220', '#45182c'], wood: '#5c1e33', wood2: '#35101e', brass: '#e8c060', brass2: '#94701e', ivory: '#fbeedd', accent: '#e8496a', glow: '#ffc9a8' },
  },
  {
    id: 'finale', name: 'IV. Finale', venue: 'The Celestial Opera', key: 62, scale: 'major', bpm: 104,
    chords: [0, 3, 5, 4], goal: 1.5e11,
    theme: { bg: ['#070a14', '#0e1328', '#1a1640'], wood: '#1e1a3c', wood2: '#100e22', brass: '#f0d27a', brass2: '#9c7d2a', ivory: '#fff7e6', accent: '#b98cff', glow: '#fff0b8' },
  },
];
// After the Finale the concert goes on: each further Encore replays the Finale with a bigger goal.
export const ENDLESS_GOAL_MULT = 20;

// Applause earned at an Encore: base * sqrt(movementNotes / goal), at least base.
export const APPLAUSE = { base: 6, perMovement: 4 };

// Scoring.
export const SCORE = {
  harmony: 2, // a note in the current chord pays this much (plus Harmony upgrades)
  chord: 3, // a beat that sounds all three chord tones pays this many times its hits (plus Full Chord upgrades)
  resonance: 2, // gong resonance multiplier
};

// Starting board: these slots hold a bell when a movement begins. [row, col]
export const START_BELLS = [[1, 2], [1, 3], [2, 2], [2, 3], [3, 3]];

// Default tuning of a slot: higher rows sound higher. Players retune by clicking an instrument.
export function defaultDegree(row, col) {
  const base = (BOARD.rows - 1 - row) + 3; // 3..10
  return Math.max(0, Math.min(DEGREES - 1, base + ((col % 3) - 1) * 2));
}
