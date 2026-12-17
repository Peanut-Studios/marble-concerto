// STUB scene (replaced by the scene builder). Draws the board plainly so the UI can be wired.
import { WORLD, INSTRUMENTS } from './data.js';

export class Scene {
  constructor(canvas, floatersEl) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.floatersEl = floatersEl;
    this.view = { scale: 1, ox: 0, oy: 0 }; this.ui = { tool: null, selected: null, hover: null };
    this.cssW = canvas.width; this.cssH = canvas.height; this.dpr = 1;
  }
  resize(cssW, cssH, dpr = 1) {
    this.cssW = cssW; this.cssH = cssH; this.dpr = dpr;
    this.canvas.width = Math.round(cssW * dpr); this.canvas.height = Math.round(cssH * dpr);
    const scale = Math.min(cssW / WORLD.w, cssH / WORLD.h);
    this.view = { scale, ox: (cssW - WORLD.w * scale) / 2, oy: (cssH - WORLD.h * scale) / 2 };
  }
  toWorld(cx, cy) { return { x: (cx - this.view.ox) / this.view.scale, y: (cy - this.view.oy) / this.view.scale }; }
  handle() {}
  update() {}
  draw(game) {
    const c = this.ctx; const { scale, ox, oy } = this.view;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.fillStyle = '#1a1410'; c.fillRect(0, 0, this.cssW, this.cssH);
    c.translate(ox, oy); c.scale(scale, scale);
    c.fillStyle = '#2b1d14'; c.fillRect(0, 0, WORLD.w, WORLD.h);
    for (const s of game.slots) {
      c.fillStyle = s.inst ? '#d9a93f' : '#8a6420';
      c.beginPath(); c.arc(s.x, s.y, s.inst ? INSTRUMENTS[s.inst].r + 2 : 3, 0, 7); c.fill();
    }
    c.fillStyle = '#f3e6c8';
    for (const m of game.marbles) { c.beginPath(); c.arc(m.x, m.y, 5, 0, 7); c.fill(); }
  }
}
