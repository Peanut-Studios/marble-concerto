# Game repo rules

This repo is one small game made from the studio web template (`MiBingy/web-game-template`). Read `GAME.md` first: it is the design and the scope.

## Scope (jam rules)
- One core mechanic, one screen, a 1 to 3 minute loop. Ship in 2 to 4 days.
- Cut features before cutting polish. If it is not in `GAME.md`, it is out of scope.

## Stack and layout
- Plain JavaScript ES modules, HTML and CSS. No bundler, no framework, no build step: `game/` is the web build.
- `game/index.html` the page, `game/css/style.css` the interface, `game/js/` code, `game/assets/` sprites and fonts, `tests/` the playtest, `tools/` scripts.
- Keep the rules pure and runnable in Node (`data.js`, `logic.js`: no DOM). Drawing lives in `scene.js`, the page in `index.html` and `main.js`. Split `main.js` (for example a `ui.js`) once it grows past ~300 lines.
- `window.__pw` exposes the game for the browser smoke test. Keep it working.

## Look (the bar is the Relic Road artifact)
- The interface is crisp HTML and CSS at full resolution: Press Start 2P for headings and buttons, VT323 for body text, dark panels with 2px borders, inset-shadow buttons, toasts, tooltips, modals, small animations.
- Only the play area is pixel art: a 320x180 canvas scaled by whole numbers with `image-rendering: pixelated`. Sprites are 16x16 drawn at 2x (big things 3x or 4x).
- Colors: the `:root` variables in `style.css`, plus the canvas theme in `data.js`. Imported art packs keep their own colors.
- Every asset not made in this repo gets a line in `CREDITS.md` with its source and license. No asset without a known license.

## Done means
- `tools/verify.sh` passes: syntax check, the playtest (rules and bot runs), the web build (under 10 MB) and the browser smoke test, where the bot plays a whole run by clicking the real interface with no script errors.
- Look at the screenshots in `build/screens/` before calling a visual change done.
- The playtest bot (`game/js/bot.js`) still plays the real mechanic. When the mechanic changes, update the bot and keep (or add) checks. Never delete a check to get green.
- `itch/cover.png` (630x500) is up to date: run `node tools/cover.mjs` after art changes. The studio PC uploads it to itch.io by itself within 15 minutes of the change reaching `main`, so never ask the person to upload it.
- `itch/embed.json` holds the itch.io embed size (default 1280x720). Keep it matching the game's layout; the studio PC applies it to the itch.io page automatically.
- `itch/page.json` is the itch.io store page: `tagline`, `genre` (action, adventure, puzzle, platformer, shooter, simulation, strategy, survival, rpg, other, ...), up to 10 `tags` (itch.io tag slugs people search, such as `roguelite` or `pixel-art`; not the genre or platform) and `description` (blank lines split paragraphs, `## ` starts a heading, `- ` lines make a list). Write it from `GAME.md` and replace the SAMPLE text. The studio PC applies it automatically.
- `itch/devlog/YYYY-MM-DD-short-name.md` tells players about an update. Add one in the same change whenever the game is public on itch.io and a player would notice what is new or fixed. Leave it out for internal, docs or store page work and before the game is public. The studio PC publishes it as an itch.io devlog by itself once that build is live, so never post by hand. The file starts with a `---` line, `title: ...`, `type: general` (`major` only for real new content, never for fixes) and another `---` line, then the text (same markup as the `page.json` description, plus `**bold**`). Keep it short and in plain words for players: what changed and what they had complained about. Only claim what this update contains and you have checked, and name known problems that are still open. One file per update; a posted file is never posted again.
- Work on a `claude/*` branch and push it. A green build of the branch ships it: `automerge.yml` merges its PR, or opens one itself (or merges the branch straight into main) when none is open, and `main` auto-ships to itch.io. Open a PR when your session can; it is fine if it cannot. Never ask the person to click or merge. To keep a branch from shipping, open it as a draft PR or label its PR `hold`.

## Git
- Small commits with plain messages. PR description: what changed, how it was verified (paste the playtest output).

## Starting a new game from this template
- This game replaced the template's sample game. `tools/check_sample.mjs` (the first step of `verify.sh`) fails the build if the sample's name or a `SAMPLE` marker comes back.
- Keep the frame: top bar, stage panel, modal, tooltip, toasts, `style.css` base styles, `window.__pw`, `serve.mjs`, `verify.sh`, `ship.sh`, the workflows.
- Pick sprites from `art_sources/atlas` (`tools/atlas_sheet.py` makes a contact sheet), list them in `tools/import_art.py`, and credit them.
- Atlas sprites face all sorts of ways. Declare each character's `FACING` in `data.js` (check it by eye on the contact sheet) and draw with `drawSprite(..., want)` so every character looks at what it fights, in the scene, the UI (CSS `scaleX(-1)`) and the cover. The playtest checks every character declares it. Facing is easy to misread: a knight's plume trails behind it, and a face reads stronger than a weapon. Always confirm by eye in a battle screenshot and on the cover; if a sprite is ambiguous, pick another from the atlas.
- Pocket Warband (`MiBingy/pocket-warband`) is the full reference game: shop, synergies, battle scene with projectiles and bosses, modals.
