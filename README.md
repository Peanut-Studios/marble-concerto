# Web game template

The studio template for small web games: a crisp HTML/CSS interface around a small pixel-art canvas, a bot that playtests every change, branches that ship themselves when CI passes, and `main` shipping to itch.io. A game is about 0.5 MB, with no engine and no build step.

It ships a tiny sample game, "Slime Smack", so everything runs from the first commit. The full reference game is `MiBingy/pocket-warband`.

## New game
1. `tools/new_game.sh <repo-name>` (or GitHub "Use this template"). Then add the repo secret `BUTLER_API_KEY`. The itch.io slug defaults to the repo name; set the repo variable `ITCH_GAME` if it differs.
2. Nothing to do on itch.io. Within 15 minutes the itch-covers job on the studio PC (TELETRAAN1) creates the page as a Draft (Kind: HTML, title and tagline from the repo description "Title: tagline") and re-runs the build so it ships there.
3. Fill in `GAME.md`. Replace everything marked `SAMPLE` (see `CLAUDE.md`).
4. Nothing to do on the itch.io page by hand. After the first push from `main`, the itch-covers job on the studio PC (TELETRAAN1, every 15 minutes) uploads `itch/cover.png` (630x500) as the cover, ticks "This file will be played in the browser" on the `html5` upload, and sets the embed from `itch/embed.json`: 1280x720, fullscreen button, mobile friendly, landscape. Change that file if a game needs another size. The store page (tagline, genre, tags, description) comes from `itch/page.json` the same way. Never leave the embed on "Auto-detect size": it only works for Unity, and the page then shows "No dimensions provided or detected".

## Commands
```bash
npm run dev               # serve game/ on http://127.0.0.1:8080/ (add ?seed=123 for a fixed game)
node tests/playtest.mjs   # rule checks + the bot plays whole games
node tests/smoke.mjs      # the bot plays a whole game in Chromium by clicking; screenshots to build/screens
tools/verify.sh           # everything above + the web build in build/web
node tools/cover.mjs      # itch.io cover to itch/cover.png, from tools/cover.html
python3 tools/atlas_sheet.py slime bat   # contact sheet of art_sources/atlas folders, to pick sprites
python3 tools/import_art.py              # copy the picks into game/assets/sprites
tools/ship.sh             # butler push build/web to itch.io (CI does this from main)
```
Playwright: `npm ci && npx playwright install chromium` (CI does this).

## Layout
- `game/`: the web build. `index.html`, `css/style.css` (all colors in `:root`), `js/` (`data.js` content, `logic.js` rules, `scene.js` canvas, `main.js` wiring, `bot.js` playtest bot, `rng.js` seeded RNG), `assets/` sprites and fonts.
- `tests/`: `playtest.mjs` (Node) and `smoke.mjs` (Chromium).
- `tools/`: verify, ship, cover, art import, dev server, new game.
- `art_sources/atlas/`: 413 CC0 16x16 sprites to pick from (not shipped).

## Auto-merge
Pushing a `claude/*` branch is enough: `build` runs on the push, and when it passes `.github/workflows/automerge.yml` merges the branch's PR, or opens one itself, or (if Actions may not open PRs) merges the branch into main directly. Then the main build ships to itch.io. A sweep every 15 minutes starts the build of recent `claude/*` branches that have neither a PR nor a build. Open the branch as a draft PR, or label its PR `hold`, to stop it shipping.
