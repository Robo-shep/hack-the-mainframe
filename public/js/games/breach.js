'use strict';

import { palette, font } from '../theme.js';
import { makeSmoother } from '../smooth.js';
/**
 * BREACH renderer.
 *
 * Red steers continuously with the stick and sends direction only — the server
 * owns the position. Blue moves a cursor over the wall slots and confirms; the
 * slot grid is discrete, so it uses the rate-limited dx/dy rather than the raw
 * axis, which is exactly the split input.js exists to provide.
 *
 * There is no prediction and no rollback here — the client never simulates
 * anything, so there is nothing to mispredict or replay. The drawn position is
 * eased toward the server's rather than snapped to it (see smooth.js), which
 * costs a few tens of milliseconds of visual lag and buys a picture that stays
 * readable when packets arrive slowly instead of lurching between them.
 */

/**
 * Steering is sent at most every SEND_MS, but the newest intent is never
 * dropped — it waits and goes out on the next eligible frame. Firing on every
 * change let a stick sitting on the deadzone boundary spam the socket, and each
 * one used to trigger a full broadcast to both clients.
 */
const SEND_MS = 40;

const STYLE = {
  red:  { radius: 0, arcTimer: false, label: (s) => font(600, s, true) },
  blue: { radius: 5, arcTimer: true,  label: (s) => font(600, s, false) },
};

export class BreachView {
  constructor(canvas, net) {
    this.c = canvas;
    this.ctx = canvas.getContext('2d');
    this.net = net;
    this.s = STYLE[palette.team] || STYLE.red;

    this.data = null;
    this.phaseMax = 1;
    this.lastIntent = { x: 0, y: 0 };
    this.pendingIntent = null;
    this.lastSendAt = 0;
    this.lastFrame = 0;
    this.smoothRed = makeSmoother();
    this.layer = 0;
    this.lane = 1;
    this.t = 0;
    this.view = { scale: 1, ox: 0, oy: 0 };
  }

  setState(payload) {
    const prev = this.data?.view.phase;
    this.data = payload;
    if (prev !== payload.view.phase) this.phaseMax = payload.view.msLeft || 1;
    if (payload.view.msLeft > this.phaseMax) this.phaseMax = payload.view.msLeft;
  }

  handle(inp) {
    if (!this.data) return false;
    const v = this.data.view;
    if (v.phase !== 'RUN') return false;

    if (this.data.role === 'attacker') {
      // Direction only. Red never asserts a position.
      if (inp.rx !== this.lastIntent.x || inp.ry !== this.lastIntent.y) {
        this.lastIntent = { x: inp.rx, y: inp.ry };
        this.pendingIntent = { x: inp.rx, y: inp.ry };
      }
      const now = performance.now();
      if (this.pendingIntent && now - this.lastSendAt >= SEND_MS) {
        this.net.send('move', this.pendingIntent);
        this.pendingIntent = null;
        this.lastSendAt = now;
      }
      return false;
    }

    const layers = v.map.slots.reduce((n, s) => Math.max(n, s.layer + 1), 0);
    const lanes = v.map.slots.reduce((n, s) => Math.max(n, s.lane + 1), 0);
    if (inp.dx) this.layer = (this.layer + inp.dx + layers) % layers;
    if (inp.dy) this.lane = (this.lane + inp.dy + lanes) % lanes;
    if (inp.confirm) this.net.send('placeWall', { slotId: `${this.layer}-${this.lane}` });
    return false;
  }

  // ------------------------------------------------------------ drawing

  draw() {
    const { ctx, c } = this;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth, h = c.clientHeight;
    if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const now = performance.now();
    const dt = this.lastFrame ? Math.min(0.1, (now - this.lastFrame) / 1000) : 1 / 60;
    this.lastFrame = now;
    this.t += dt;

    if (!this.data) return;
    const v = this.data.view;
    if (!v.map) return;
    this.dt = dt;

    const top = 84;
    const scale = Math.min((w - 56) / v.map.w, (h - top - 56) / v.map.h);
    this.view = {
      scale,
      ox: (w - v.map.w * scale) / 2,
      oy: top + (h - top - 40 - v.map.h * scale) / 2,
    };

    this.drawArena(v);
    this.drawSlots(v);
    this.drawEndpoints(v);
    this.drawWalls(v);
    this.drawRed(v);
    this.drawHud(w, h, v);
  }

  wx(x) { return this.view.ox + x * this.view.scale; }
  wy(y) { return this.view.oy + y * this.view.scale; }
  ws(n) { return n * this.view.scale; }

  drawArena(v) {
    const { ctx, s } = this;
    ctx.fillStyle = palette.bg2;
    roundRect(ctx, this.wx(0), this.wy(0), this.ws(v.map.w), this.ws(v.map.h), s.radius);
    ctx.fill();

    for (const b of v.map.solid) {
      ctx.fillStyle = palette.line;
      roundRect(ctx, this.wx(b.x), this.wy(b.y), this.ws(b.w), this.ws(b.h), s.radius ? 2 : 0);
      ctx.fill();
    }
  }

  /** Blue sees where walls may go; red sees nothing but the maze. */
  drawSlots(v) {
    if (this.data.role !== 'defender') return;
    const { ctx, s } = this;
    const live = new Set((v.walls || []).map((w) => w.id));

    for (const sl of v.map.slots) {
      if (live.has(sl.id)) continue;
      const cooling = (v.cooling || {})[sl.id];
      const isCursor = sl.layer === this.layer && sl.lane === this.lane;

      ctx.setLineDash([4, 5]);
      ctx.lineWidth = isCursor ? 2 : 1;
      ctx.strokeStyle = cooling ? palette.dim : isCursor ? palette.accent : palette.line;
      roundRect(ctx, this.wx(sl.x), this.wy(sl.y), this.ws(sl.w), this.ws(sl.h), s.radius ? 2 : 0);
      ctx.stroke();
      ctx.setLineDash([]);

      if (cooling) {
        ctx.fillStyle = palette.dim;
        ctx.font = font(600, 10, true);
        ctx.textAlign = 'center';
        ctx.fillText((cooling / 1000).toFixed(1),
                     this.wx(sl.x + sl.w / 2), this.wy(sl.y + sl.h / 2));
      }
    }
  }

  drawEndpoints(v) {
    const { ctx } = this;
    for (const [name, p] of Object.entries(v.map.endpoints)) {
      const isGoal = name === v.goal;
      const r = this.ws(v.cfg.goalRadius);
      ctx.strokeStyle = isGoal ? palette.warn : palette.dim;
      ctx.lineWidth = isGoal ? 3 : 1.5;
      ctx.beginPath();
      ctx.arc(this.wx(p.x), this.wy(p.y), isGoal ? r + Math.sin(this.t * 4) * 3 : r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = isGoal ? palette.warn : palette.dim;
      ctx.font = font(600, 15, true);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(name, this.wx(p.x), this.wy(p.y));
      ctx.textBaseline = 'top';
    }
  }

  drawWalls(v) {
    const { ctx, s } = this;
    for (const w of v.walls || []) {
      // Fading a wall out as it expires is the only cue either side gets about
      // when the route reopens, and both sides need it to plan.
      const frac = Math.max(0, Math.min(1, w.msLeft / v.cfg.wallLifeMs));
      ctx.globalAlpha = 0.35 + frac * 0.65;
      ctx.fillStyle = palette.alert;
      roundRect(ctx, this.wx(w.x), this.wy(w.y), this.ws(w.w), this.ws(w.h), s.radius ? 2 : 0);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  drawRed(v) {
    const { ctx } = this;
    const r = this.ws(v.cfg.redRadius);
    const p = this.smoothRed(v.red, this.dt);
    ctx.fillStyle = palette.team === 'red' ? palette.accent : palette.alert;
    ctx.beginPath();
    ctx.arc(this.wx(p.x), this.wy(p.y), r, 0, Math.PI * 2);
    ctx.fill();

    // Red's idle meter. Being teleported without warning reads as a bug.
    if (v.idleFrac > 0.15) {
      ctx.strokeStyle = v.idleFrac > 0.7 ? palette.alert : palette.warn;
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(this.wx(p.x), this.wy(p.y), r + 7,
              -Math.PI / 2, -Math.PI / 2 + v.idleFrac * Math.PI * 2);
      ctx.stroke();
      ctx.lineCap = 'butt';
    }
  }

  // ------------------------------------------------------------ hud

  drawHud(w, h, v) {
    const { ctx, s } = this;
    const d = this.data;

    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.font = s.label(15);
    ctx.fillStyle = palette.accent;
    ctx.fillText(d.role === 'attacker' ? 'RED TEAM — BREACH' : 'BLUE TEAM — CONTAIN', 28, 22);

    ctx.font = font(600, 13, true);
    ctx.fillStyle = palette.dim;
    ctx.fillText(`ROUND ${d.rounds + 1}   RED ${d.score.red}   BLUE ${d.score.blue}`, 28, 46);

    ctx.font = font(600, 17, true);
    ctx.fillStyle = palette.ink;
    ctx.fillText(`${v.breaches} / ${v.cfg.breaches}`, 28, 66);
    ctx.font = font(600, 11, true);
    ctx.fillStyle = palette.dim;
    ctx.fillText('BREACHES', 96, 70);

    if (d.role === 'attacker' && v.respawns) {
      ctx.fillStyle = palette.warn;
      ctx.fillText(`${v.respawns} RESET(S)`, 178, 70);
    }

    if (d.role === 'defender') this.drawCharges(v);

    if (s.arcTimer) {
      const cx = w - 62, cy = 46, rr = 26;
      const frac = Math.max(0, Math.min(1, v.msLeft / this.phaseMax));
      const low = v.msLeft < 15000;
      ctx.lineWidth = 4;
      ctx.strokeStyle = palette.line;
      ctx.beginPath(); ctx.arc(cx, cy, rr, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = low ? palette.warn : palette.accent;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy, rr, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2);
      ctx.stroke();
      ctx.lineCap = 'butt';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = font(600, 15, true);
      ctx.fillStyle = low ? palette.warn : palette.ink;
      ctx.fillText(Math.ceil(v.msLeft / 1000), cx, cy + 1);
      ctx.textBaseline = 'top';
    } else {
      ctx.textAlign = 'right';
      ctx.fillStyle = v.msLeft < 15000 ? palette.warn : palette.mute;
      ctx.font = font(600, 34, true);
      ctx.fillText((v.msLeft / 1000).toFixed(1), w - 28, 18);
    }

    ctx.textAlign = 'center';
    ctx.font = s.label(14);
    ctx.fillStyle = palette.dim;
    ctx.fillText(this.hint(v), w / 2, h - 30);
  }

  /** Charge pips. Cooldown runs from placement, so a pip can refill while its wall is still up. */
  drawCharges(v) {
    const { ctx } = this;
    let x = 28;
    const y = 96;
    for (const c of v.charges || []) {
      ctx.fillStyle = c.ready ? palette.accent : palette.line;
      roundRect(ctx, x, y, 46, 8, 4);
      ctx.fill();
      if (!c.ready) {
        const frac = 1 - c.cooldownMs / v.cfg.wallCooldownMs;
        ctx.fillStyle = palette.dim;
        roundRect(ctx, x, y, 46 * Math.max(0, frac), 8, 4);
        ctx.fill();
      }
      x += 54;
    }
    ctx.fillStyle = palette.dim;
    ctx.font = font(600, 11, true);
    ctx.textAlign = 'left';
    ctx.fillText('WALLS', x + 4, y - 2);
  }

  hint(v) {
    if (this.data.role === 'attacker') {
      return v.over
        ? (v.winner === 'attacker' ? 'PERIMETER BREACHED' : 'CONTAINED')
        : `MOVE to the pulsing endpoint · standing still for ${(v.cfg.idleMs / 1000).toFixed(1)}s resets you to the last one`;
    }
    return v.over
      ? (v.winner === 'defender' ? 'INTRUSION CONTAINED' : 'PERIMETER LOST')
      : 'MOVE the cursor over a gate · CONFIRM to drop a wall · walls last 3s, cooldown starts on placement';
  }
}

// ---------------------------------------------------------------- primitives

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (!r) { ctx.rect(x, y, w, h); return; }
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
