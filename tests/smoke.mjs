// Browser smoke test: serves the game, lets the playtest bot (game/js/bot.js) play through the
// first movement by CLICKING the real interface, takes the Encore and buys a perk by clicks,
// checks the save and the narrow layout, fails on any script error, and saves screenshots.
// Run: node tests/smoke.mjs [dir]   (dir defaults to game/; verify.sh passes build/web)
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { serve } from '../tools/serve.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const dir = process.argv[2] || 'game';
const OUT = 'build/screens';
const CAP_MS = 4 * 60 * 1000; // hard cap on real time for the bot's run
fs.mkdirSync(OUT, { recursive: true });

const server = await serve(dir);
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('requestfailed', (r) => errors.push(`request failed: ${r.url()}`));
const failures = [];
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what); };
const shot = (name) => page.screenshot({ path: `${OUT}/${name}` });
const st = () => page.evaluate(() => {
  const g = window.__pw.game();
  return {
    movement: g.movement, notes: g.notes, movementNotes: g.movementNotes, goal: g.goal, encores: g.stats.encores,
    perks: Object.values(g.perks).reduce((a, b) => a + b, 0), placed: g.slots.filter((s) => s.inst).length,
    modal: window.__pw.state.modal, tool: window.__pw.state.ui.tool, selected: window.__pw.state.ui.selected, autoTune: g.autoTune, playTime: g.playTime,
  };
});
const CLICK = { timeout: 3000 };

// Page coordinates of a world point on the board, from scene.view and the canvas rectangle.
async function worldToPage(x, y) {
  return page.evaluate(([wx, wy]) => {
    const r = document.getElementById('scene').getBoundingClientRect(); const v = window.__pw.scene.view;
    return { x: r.left + v.ox + wx * v.scale, y: r.top + v.oy + wy * v.scale };
  }, [x, y]);
}

// Performs one bot action by clicking the interface, the way a player would.
const counts = {};
async function perform(a, s) {
  counts[a.type] = (counts[a.type] || 0) + 1;
  // A modal covers the board: only the Encore modal's perks can be bought from it.
  if (s.modal && !(a.type === 'perk' && ['encore', 'done', 'perks'].includes(s.modal))) {
    await page.click('#modal.on [data-act="close"]', CLICK);
    s.modal = null;
  }
  switch (a.type) {
    case 'tap': {
      const topRow = await page.evaluate(() => window.__pw.game().slots[0].y);
      const p = await worldToPage(a.x, topRow * 0.55);
      await page.mouse.click(p.x, p.y);
      break;
    }
    case 'place':
      if (s.tool !== a.kind) await page.click(`[data-inst="${a.kind}"]`, CLICK);
      await page.click(`[data-slot="${a.slot}"]`, CLICK);
      break;
    case 'sell':
    case 'retune':
      if (s.tool) await page.click(`[data-inst="${s.tool}"]`, CLICK); // put the tool down
      if (s.selected !== a.slot) await page.click(`[data-slot="${a.slot}"]`, CLICK);
      if (a.type === 'sell') await page.click('#tuner [data-act="sell"]', CLICK);
      else for (let i = 0; i < Math.abs(a.delta); i++) await page.click(`[data-act="${a.delta > 0 ? 'tune-up' : 'tune-down'}"]`, CLICK);
      break;
    case 'upgrade':
      await page.click(`[data-up="${a.key}"]`, CLICK);
      break;
    case 'encore': {
      await page.click('[data-act="encore"]', CLICK);
      await page.waitForSelector('#modal.on [data-act="encore-confirm"]', CLICK);
      await page.waitForTimeout(350);
      if (!counts.encoreShot) { await shot('4-encore.png'); counts.encoreShot = 1; }
      await page.click('[data-act="encore-confirm"]', CLICK);
      break;
    }
    case 'perk':
      if (!s.modal) await page.click('[data-act="perks"]', CLICK);
      await page.click(`#modal.on [data-perk="${a.key}"]`, CLICK);
      break;
    case 'autotune':
      if (s.autoTune !== a.on) await page.click('[data-act="autotune"]', CLICK);
      break;
    default:
      console.log(`unknown bot action ${JSON.stringify(a)}`);
  }
}

try {
  await page.goto(`${base}?seed=4242&fresh=1&speed=12`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 15000 });
  await page.waitForTimeout(500);
  await shot('1-title.png');
  check(await page.isVisible('#modal.on [data-act="start"]'), 'the title screen offers PLAY');
  await page.click('[data-act="start"]');
  await page.evaluate(async () => { const m = await import('./js/bot.js'); window.__bot = new m.Bot({ seed: 4242 }); });

  const t0 = Date.now();
  let early = false; let mid = false; let encoreClicked = false; let failedClicks = 0;
  let s = await st();
  while (Date.now() - t0 < CAP_MS) {
    s = await st();
    if (s.encores >= 1 && s.perks >= 1) break;
    if (!early && s.playTime > 25) { await shot('2-early.png'); early = true; }
    if (!mid && s.movement === 0 && s.movementNotes > s.goal * 0.6) { await shot('3-mid.png'); mid = true; }
    const a = await page.evaluate(() => window.__bot.decide(window.__pw.game()));
    if (!a) { await page.waitForTimeout(40); continue; }
    try {
      await perform(a, s);
      if (a.type === 'encore') encoreClicked = true;
    } catch (e) {
      failedClicks += 1;
      console.log(`click failed for ${JSON.stringify(a)}: ${String(e).split('\n')[0]}`);
      if (failedClicks > 20) throw new Error('too many failed clicks');
    }
  }
  s = await st();
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  console.log(`smoke: ${secs}s real, ${Math.round(s.playTime)}s game, movement ${s.movement}, encores ${s.encores}, perks ${s.perks}, instruments ${s.placed}, actions ${JSON.stringify(counts)}`);
  check(encoreClicked && s.encores >= 1, 'the bot took the Encore by clicking [data-act=encore] and [data-act=encore-confirm]');
  check(s.perks >= 1, 'the bot bought a perk by clicking [data-perk]');
  check(s.movement === 1, 'the movement advanced to II. Nocturne');
  check((counts.place || 0) >= 3 && (counts.tap || 0) >= 1, 'the bot placed instruments and tapped through the real interface');

  // Back to the music: the next movement.
  if (s.modal) await page.click('#modal.on [data-act="close"]', CLICK);
  for (let i = 0; i < 60; i++) {
    const a = await page.evaluate(() => window.__bot.decide(window.__pw.game()));
    if (a) { try { await perform(a, await st()); } catch { /* keep going */ } } else await page.waitForTimeout(50);
  }
  await page.waitForTimeout(400);
  await shot('5-next.png');
  check(await page.evaluate(() => document.getElementById('mvName').textContent.includes('Nocturne')), 'the top bar shows the new movement');

  // Save and reload.
  await page.evaluate(() => window.__pw.save());
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('marble-concerto.save') || 'null'));
  check(!!saved && saved.movement === 1, 'a save exists in localStorage');
  await page.goto(`${base}?seed=4242&speed=12`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 15000 });
  const cont = await page.textContent('#modal.on [data-act="start"]');
  check(/continue/i.test(cont || ''), 'the title offers CONTINUE when a save exists');
  await page.click('[data-act="start"]');
  await page.waitForTimeout(300);
  if (await page.isVisible('#modal.on [data-act="close"]')) await page.click('#modal.on [data-act="close"]');
  check((await page.evaluate(() => window.__pw.game().movement)) === 1, 'reloading restores the movement');

  // Narrow screen.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(600);
  await shot('6-narrow.png');
  const narrowOk = await page.evaluate(() => {
    const st = document.getElementById('stageWrap').getBoundingClientRect(); const pal = document.getElementById('palette').getBoundingClientRect();
    return st.height > 300 && st.top < pal.top && document.documentElement.scrollWidth <= window.innerWidth + 1;
  });
  check(narrowOk, 'narrow layout: the stage is on top and nothing overflows sideways');
} catch (e) {
  failures.push(String(e));
  console.log(`FAIL ${e}`);
  await shot('error.png').catch(() => {});
}
check(errors.length === 0, `no script errors${errors.length ? `: ${errors.slice(0, 5).join(' | ')}` : ''}`);
await browser.close();
server.close();
if (failures.length) { console.log('SMOKE FAIL'); process.exit(1); }
console.log(`SMOKE PASS (screenshots in ${OUT}/)`);
