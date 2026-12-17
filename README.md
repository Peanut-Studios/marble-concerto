# Marble Concerto

An idle marble machine that composes music while it earns: place instruments on a pegboard, tune them to the chords, and let the marbles play. Design and scope: `GAME.md`. Module contract: `docs/ARCHITECTURE.md`.

Plain JavaScript ES modules, HTML and CSS, no build step. `game/` is the web build.

## Commands
```bash
npm run dev               # serve game/ on http://127.0.0.1:8080/
node tests/playtest.mjs   # rule checks + the bot plays whole runs in Node
node tests/smoke.mjs      # the bot plays movement 1 in Chromium by clicking; screenshots to build/screens
tools/verify.sh           # syntax, playtest, web build (build/web), smoke test
node tools/cover.mjs      # itch.io cover to itch/cover.png, from tools/cover.html
tools/ship.sh             # butler push build/web to itch.io (CI does this from main)
```
Playwright: `npm ci && npx playwright install chromium` (CI does this).

URL options: `?seed=N` fixed seed, `?fresh=1` ignore the save, `?speed=N` run the simulation N times faster (tests).
Saves live in `localStorage` (`marble-concerto.save`, `marble-concerto.audio`).

## Layout
- `game/index.html`, `game/css/style.css` (colors in `:root`; each movement's theme tints them from `data.js`)
- `game/js/`: `data.js` content and tuning, `logic.js` rules, `bot.js` playtest bot, `scene.js` board canvas, `audio.js` WebAudio synth, `ui.js` panels and modals, `main.js` loop, input and saves
- `tests/`: `playtest.mjs` (Node) and `smoke.mjs` (Chromium)
- `itch/`: `page.json` store page, `embed.json` embed size (1280x720), `cover.png`

Branches named `claude/*` ship themselves when CI passes (`.github/workflows/automerge.yml`); `main` ships to itch.io.
