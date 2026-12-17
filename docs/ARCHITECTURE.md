# Architecture: the contract between modules

Change this file together with the code. Modules:

| File | Owns | DOM? |
|---|---|---|
| `game/js/data.js` | every tuning number, instruments, upgrades, perks, movements and their themes | no |
| `game/js/logic.js` | `Game`: physics, scoring, harmony, shop, Encore, save and load, `fmt` | no |
| `game/js/bot.js` | `Bot`: decides one action at a time | no |
| `game/js/scene.js` | `Scene`: draws the board canvas, effects, floaters | canvas only |
| `game/js/audio.js` | `Sound`: WebAudio synth, quantized to the beat | WebAudio only |
| `game/js/ui.js` | builds and refreshes the panels, modals, tooltips, toasts | yes |
| `game/js/main.js` | wiring: loop, input, save, `window.__pw` | yes |

## Game (logic.js)
`new Game(seed)`. Run with `game.step(dt)` (any dt up to 0.25 s; it substeps at `PHYS.step` = 1/120 s). Long Node sims call `step` in a loop.

State read by others:
- `notes`, `movementNotes`, `lifetimeNotes`, `rate` (Notes/s, 30 s average), `applause`, `totalApplause`
- `movement` (0..3, then 4+ = endless Finale), `def` (the movement from `MOVEMENTS`, with `theme`), `goal`, `goalReached`, `finished`, `playTime`, `movementTime`
- `slots[]`: `{i, row, col, x, y, inst: null|'bell'|'marimba'|'harp'|'drum'|'gong', degree: 0..13, tilt: ±1, flash: 0..1}`
- `marbles[]`: `{id, x, y, vx, vy, tap, gold}`; `queue` (waiting in the hopper), `lifting[]` (seconds left on the lift), `hopperX`, `dropTimer`, `ownedMarbles()`
- music: `beat`, `bar`, `chordIdx`, `chord` (3 pitch classes 0..6), `beatPhase` (0..1), `beatLen`, `resonance` (beats left), `midi(degree)`
- `upgrades{key: level}`, `perks{key: level}`, `autoTune`, `stats{hits, chords, encores, bestBeat, golden, taps}`

Actions (each returns true/false or a number, and pushes events):
- `tap(x)` drop a tap marble at world x
- `place(slot, kind)`, `canPlace(slot, kind)`, `instCost(kind)`, `unlocked(kind)`, `countOf(kind)`
- `sell(slot)`, `sellValue(slot)`, `retune(slot, ±1)`, `setDegree(slot, d)`
- `buyUpgrade(key)`, `canUpgrade(key)`, `upgradeCost(key)`, `upgradeAvailable(key)`
- `canEncore()`, `applauseFor()`, `encore()`
- `buyPerk(key)`, `canPerk(key)`, `perkCost(key)`, `setAutoTune(on)`
- `save()` -> plain object, `Game.load(obj)` -> Game or null, `offlineGain(seconds)`, `applyOffline(seconds)`
- helpers exported: `fmt(n)`, `midiOf(m, degree)`, `chordTones(m, idx)`, `movementDef(m)`, `movementGoal(m)`, `makeSlots()`

## Events
`game.drain()` returns the events since the last drain and clears them. `main.js` drains once per frame and hands the same array to `scene.handle(ev)`, `sound.handle(ev, game)` and `ui.handle(ev)`. Set `game.recording = false` in Node sims to skip events.

| type | fields | meaning |
|---|---|---|
| `drop` | x, y, tap, gold, id | a marble leaves the hopper (or a tap marble appears) |
| `hit` | slot, kind, degree, midi (null for percussion), x, y (instrument), mx, my (marble), value, inChord, gold, speed, id | a marble strikes an instrument and earns `value` |
| `pin` | slot, x, y, speed | a marble bounces off an empty-slot pin (no value) |
| `collect` | x, tap, id | a marble reaches the collector |
| `beat` | beat, bar, downbeat, chordIdx, root | a beat starts; `downbeat` = new bar, maybe a new chord |
| `chord` | value (bonus), total, tones, chordIdx | the beat that just ended sounded all three chord tones |
| `resonance` | beats | a gong strike: hits pay x2 for this many beats |
| `goal` | | the movement goal was reached: the Encore is open |
| `place` / `sell` | slot, kind, x, y | |
| `retune` | slot, degree, midi, x, y | |
| `autotune` | | Perfect Pitch retuned the board |
| `upgrade` | key, level | |
| `perk` | key, level | |
| `encore` | applause, movement (the new one), finale (bool) | the board was reset for the next movement |

## Scene (scene.js)
`new Scene(canvas, floatersEl)`.
- `resize(cssW, cssH, dpr)`: sets the backing store to device pixels. The board (WORLD 360x560) is fitted inside, centred; the rest of the canvas is venue decor.
- `view` = `{scale, ox, oy}`: world to CSS pixels inside the canvas element: `cssX = ox + x * scale`. The UI uses it to place the slot buttons over the canvas.
- `toWorld(cssX, cssY)` -> `{x, y}`.
- `handle(events)`, `update(dt)`, `draw(game)`.
- `ui` = `{tool: kind|null, selected: slot|null, hover: slot|null}`: set by main.js, drawn as highlights (ghost instrument on the hovered empty slot, a ring on the selected one).
- Floating numbers and note glyphs are DOM elements in `floatersEl` (crisp text).

## Sound (audio.js)
`new Sound()`. Silent until `unlock()` is called from a user gesture (creates the AudioContext).
- `handle(events, game)`: plays hits (quantized to the next 16th of the game's beat), pins, chord flourishes, gong, encore fanfare. Keeps the pad and bass on the chord progression from `beat` events.
- `setVolume(0..1)`, `volume`, `setMuted(bool)`, `muted`. Caps polyphony and uses a compressor so 60 marbles never clip.

## UI (ui.js, main.js, index.html)
Every clickable thing carries a data attribute so the bot and the smoke test can click it:
- `[data-inst="bell"]` palette card (selects the tool; click again to clear)
- `[data-slot="12"]` invisible button over each slot, positioned from `scene.view`. With a tool: place. Without: select (opens the tuner).
- `[data-act="tune-up"]`, `[data-act="tune-down"]`, `[data-act="sell"]` in the tuner
- `[data-act="tap"]` the board area outside slots: a click drops a tap marble at that x
- `[data-up="marble"]` upgrade buttons, `[data-perk="ovation"]` perk buttons
- `[data-act="encore"]` the Encore button, `[data-act="encore-confirm"]` in the Encore modal, `[data-act="close"]` closes a modal
- `[data-act="start"]` the title screen button, `[data-act="mute"]`, `[data-act="autotune"]`
- URL params: `?seed=N` fixed seed, `?fresh=1` ignore the save, `?speed=N` run the sim N times faster (tests only).
- `window.__pw = { state, game(), act(action), ... }` where `act` performs a bot action object directly (for debugging; the smoke test clicks instead).

## Bot actions (bot.js)
`bot.decide(game)` returns one of, or null:
`{type:'tap', x}`, `{type:'place', slot, kind}`, `{type:'sell', slot}`, `{type:'retune', slot, delta}`, `{type:'upgrade', key}`, `{type:'encore'}`, `{type:'perk', key}`, `{type:'autotune', on}`.
`sell` is how the bot swaps a weak instrument for a stronger one once the board is full: it sells the slot, and its next decision places the new instrument there (UI: click `[data-slot]` with no tool, then `[data-act="sell"]`).
`decide` is cheap (a scan of the marbles and slots); call it a few times per game-second. In Node, after an action call it again at once to let it chain clicks (it paces its own taps to about 3 a second).
`applyAction(game, action)` (exported from bot.js) performs one on a Game in Node.
