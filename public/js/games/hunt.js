'use strict';

import { palette, font } from '../theme.js';
import { makeSmoother, makeAngleSmoother } from '../smooth.js';
/**
 * HUNT renderer.
 *
 * Red: a free crosshair during PLACE, then nothing to do but watch blue's cone
 * sweep the map — which is the point. Blue: walk, and hold CONFIRM at close
 * range to inspect.
 *
 * The client draws only what the server sent it. Blue's marker list already
 * arrives filtered to the vision cone, so there is nothing here that could leak
 * a hidden position even if somebody read this file.
 */

/**
 * Steering is sent at most every SEND_MS, but the newest intent is never
 * dropped — it waits and goes out on the next eligible frame. Firing on every
 * change let a stick sitting on the deadzone boundary spam the socket, and each
 * one used to trigger a full broadcast to both clients.
 */
const SEND_MS = 40;

const STYLE = {
  red:  { radius: 0, arcTimer: false, grid: 34, label: (s) => font(600, s, true) },
  blue: { radius: 6, arcTimer: true,  grid: 44, label: (s) => font(600, s, false) },
};

const CURSOR_SPEED = 380;   // world units/sec

export class HuntView {
  constructor(canvas, net) {
    this.c = canvas;
    this.ctx = canvas.getContext('2d');
    this.net = net;
    this.s = STYLE[palette.team] || STYLE.red;

    this.data = null;
    this.phaseMax = 1;
    this.cur = null;            // red's crosshair, world coords
    this.lastIntent = { x: 0, y: 0 };
    this.pendingIntent = null;
    this.lastSendAt = 0;
    this.lastFrame = 0;
    this.smoothBlue = makeSmoother();
    this.smoothFacing = makeAngleSmoother();
    this.lastHold = false;
    this.t = 0;
    this.view = { scale: 1, ox: 0, oy: 0 };
  }

  setState(payload) {
    const prev = this.data?.view.phase;
    this.data = payload;
    if (prev !== payload.view.phase) {
      this.lastIntent = { x: 0, y: 0 };
      this.lastHold = false;
      // Denominator for the arc. Taken from the first packet of the phase
      // rather than a hardcoded duration, so retuning CONFIG cannot desync the
      // display from the clock it is drawing.
      this.phaseMax = payload.view.msLeft || 1;
    }
    if (payload.view.msLeft > this.phaseMax) this.phaseMax = payload.view.msLeft;
    if (!this.cur && payload.view.map) {
      this.cur = { x: payload.view.map.w / 2, y: payload.view.map.h / 2 };
    }
  }

  handle(inp) {
    if (!this.data) return false;
    const v = this.data.view;
    const role = this.data.role;

    if (v.phase === 'PLACE' && role === 'attacker') {
      // Last frame's delta: handle() runs just before draw(). Using a fixed
      // 1/60 made the crosshair crawl whenever the frame rate dropped, which is
      // exactly when the machine is already struggling.
      const dt = this.dt || 1 / 60;
      const m = v.map;
      this.cur.x = clamp(this.cur.x + inp.rx * CURSOR_SPEED * dt, 0, m.w);
      this.cur.y = clamp(this.cur.y + inp.ry * CURSOR_SPEED * dt, 0, m.h);
      if (inp.confirm && this.legal(this.cur.x, this.cur.y)) {
        this.net.send('place', { x: this.cur.x, y: this.cur.y });
      }
      return false;
    }

    if (v.phase === 'HUNT' && role === 'defender') {
      // Direction only, and only when it changes. The server integrates the
      // position; the client never asserts one.
      const ix = inp.rx, iy = inp.ry;
      if (ix !== this.lastIntent.x || iy !== this.lastIntent.y) {
        this.lastIntent = { x: ix, y: iy };
        this.pendingIntent = { x: ix, y: iy };
      }
      const now = performance.now();
      if (this.pendingIntent && now - this.lastSendAt >= SEND_MS) {
        this.net.send('move', this.pendingIntent);
        this.pendingIntent = null;
        this.lastSendAt = now;
      }
      if (inp.confirmHeld !== this.lastHold) {
        this.lastHold = inp.confirmHeld;
        this.net.send('inspect', { down: inp.confirmHeld });
      }
      return false;
    }

    return false;
  }

  /** Mirrors the server's placement rules so the crosshair can show intent. */
  legal(x, y) {
    const v = this.data.view;
    const m = v.map, c = v.cfg, r = c.markerRadius;
    if (x < r || y < r || x > m.w - r || y > m.h - r) return false;
    if (m.walls.some((w) =>
      x > w.x - r && x < w.x + w.w + r && y > w.y - r && y < w.y + w.h + r)) return false;
    if (Math.hypot(x - m.spawn.x, y - m.spawn.y) < c.minSpawnDistance) return false;
    return (v.markers || []).every((k) => Math.hypot(x - k.x, y - k.y) >= c.minSeparation);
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

    // One smoothed reading per frame, shared by the cone and the walker so they
    // can never be drawn a step apart from each other.
    this.blueAt = v.blue
      ? { ...this.smoothBlue(v.blue, dt), facing: this.smoothFacing(v.blue.facing, dt) }
      : null;

    // Letterbox the arena into whatever the window is, leaving room for the HUD.
    const top = 84;
    const scale = Math.min((w - 56) / v.map.w, (h - top - 56) / v.map.h);
    this.view = {
      scale,
      ox: (w - v.map.w * scale) / 2,
      oy: top + (h - top - 40 - v.map.h * scale) / 2,
    };

    this.drawArena(v);
    if (v.phase === 'HUNT' || v.phase === 'RESOLVE') this.drawCone(v);
    this.drawMarkers(v);
    if (v.blue) this.drawBlue(v);
    if (v.phase === 'PLACE' && this.data.role === 'attacker') this.drawCrosshair(v);

    this.drawHud(w, h, v);
  }

  wx(x) { return this.view.ox + x * this.view.scale; }
  wy(y) { return this.view.oy + y * this.view.scale; }
  ws(n) { return n * this.view.scale; }

  drawArena(v) {
    const { ctx, s } = this;
    const m = v.map;

    ctx.fillStyle = palette.bg2;
    roundRect(ctx, this.wx(0), this.wy(0), this.ws(m.w), this.ws(m.h), s.radius);
    ctx.fill();

    ctx.strokeStyle = palette.line;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.5;
    for (let x = s.grid; x < m.w; x += s.grid) {
      ctx.beginPath();
      ctx.moveTo(this.wx(x), this.wy(0));
      ctx.lineTo(this.wx(x), this.wy(m.h));
      ctx.stroke();
    }
    for (let y = s.grid; y < m.h; y += s.grid) {
      ctx.beginPath();
      ctx.moveTo(this.wx(0), this.wy(y));
      ctx.lineTo(this.wx(m.w), this.wy(y));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    ctx.strokeStyle = palette.line;
    ctx.lineWidth = 1.5;
    roundRect(ctx, this.wx(0), this.wy(0), this.ws(m.w), this.ws(m.h), s.radius);
    ctx.stroke();

    // Walls block movement, never sight. See the server module header.
    for (const w of m.walls) {
      ctx.fillStyle = palette.line;
      roundRect(ctx, this.wx(w.x), this.wy(w.y), this.ws(w.w), this.ws(w.h), s.radius ? 3 : 0);
      ctx.fill();
    }
  }

  drawCone(v) {
    const { ctx } = this;
    const b = this.blueAt || v.blue, c = v.cfg;
    const g = ctx.createRadialGradient(
      this.wx(b.x), this.wy(b.y), 0,
      this.wx(b.x), this.wy(b.y), this.ws(c.coneRange)
    );
    g.addColorStop(0, hexA(palette.accent, 0.22));
    g.addColorStop(1, hexA(palette.accent, 0.02));

    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(this.wx(b.x), this.wy(b.y));
    ctx.arc(this.wx(b.x), this.wy(b.y), this.ws(c.coneRange),
            b.facing - c.coneAngle / 2, b.facing + c.coneAngle / 2);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = hexA(palette.accent, 0.3);
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  drawMarkers(v) {
    const { ctx, s } = this;
    const reveal = v.phase === 'RESOLVE';
    const r = this.ws(v.cfg.markerRadius);

    for (const m of v.markers || []) {
      const isReal = m.real === true;
      const known = reveal || (isReal && this.data.role === 'attacker');

      ctx.globalAlpha = m.cleared && !reveal ? 0.3 : 1;
      ctx.fillStyle = known ? palette.warn : palette.mute;
      ctx.beginPath();
      ctx.arc(this.wx(m.x), this.wy(m.y), r, 0, Math.PI * 2);
      ctx.fill();

      if (known) {
        ctx.strokeStyle = palette.warn;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(this.wx(m.x), this.wy(m.y), r + 6 + Math.sin(this.t * 4) * 2, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (m.cleared) {
        ctx.strokeStyle = reveal && isReal ? palette.ok : palette.alert;
        ctx.lineWidth = 2;
        const d = r * 0.7;
        ctx.beginPath();
        ctx.moveTo(this.wx(m.x) - d, this.wy(m.y) - d);
        ctx.lineTo(this.wx(m.x) + d, this.wy(m.y) + d);
        ctx.moveTo(this.wx(m.x) + d, this.wy(m.y) - d);
        ctx.lineTo(this.wx(m.x) - d, this.wy(m.y) + d);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // Inspection progress ring, drawn on the marker being inspected.
      const insp = v.inspecting;
      if (insp && insp.target === m.i && insp.progress > 0) {
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(this.wx(m.x), this.wy(m.y), r + 10,
                -Math.PI / 2, -Math.PI / 2 + insp.progress * Math.PI * 2);
        ctx.stroke();
        ctx.lineCap = 'butt';
      }
    }
    ctx.globalAlpha = 1;
  }

  drawBlue(v) {
    const { ctx } = this;
    const b = this.blueAt || v.blue;
    const r = this.ws(v.cfg.markerRadius);

    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(this.wx(b.x), this.wy(b.y), r, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = palette.bg;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(this.wx(b.x), this.wy(b.y));
    ctx.lineTo(this.wx(b.x) + Math.cos(b.facing) * r * 1.5,
               this.wy(b.y) + Math.sin(b.facing) * r * 1.5);
    ctx.stroke();
  }

  drawCrosshair(v) {
    const { ctx } = this;
    const ok = this.legal(this.cur.x, this.cur.y);
    const x = this.wx(this.cur.x), y = this.wy(this.cur.y);
    const r = this.ws(v.cfg.markerRadius);

    ctx.strokeStyle = ok ? palette.accent : palette.dim;
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(x, y, r + 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.moveTo(x - r - 12, y); ctx.lineTo(x - r - 4, y);
    ctx.moveTo(x + r + 4, y);  ctx.lineTo(x + r + 12, y);
    ctx.moveTo(x, y - r - 12); ctx.lineTo(x, y - r - 4);
    ctx.moveTo(x, y + r + 4);  ctx.lineTo(x, y + r + 12);
    ctx.stroke();
  }

  // ------------------------------------------------------------ hud

  drawHud(w, h, v) {
    const { ctx, s } = this;
    const d = this.data;

    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.font = s.label(15);
    ctx.fillStyle = palette.accent;
    ctx.fillText(d.role === 'attacker' ? 'RED TEAM — EVASION' : 'BLUE TEAM — SWEEP', 28, 22);

    ctx.font = font(600, 13, true);
    ctx.fillStyle = palette.dim;
    ctx.fillText(`ROUND ${d.rounds + 1}   RED ${d.score.red}   BLUE ${d.score.blue}`, 28, 46);

    if (v.phase === 'PLACE') {
      ctx.fillStyle = palette.accent;
      ctx.fillText(`PLACED ${v.placed}/${v.cfg.toPlace}`, 28, 66);
    } else if (v.wrongInspects !== undefined) {
      ctx.fillStyle = v.wrongInspects ? palette.alert : palette.dim;
      ctx.fillText(`FALSE POSITIVES ${v.wrongInspects}`, 28, 66);
    }

    // Timer: raw digits on red, a depleting arc on blue.
    if (s.arcTimer) {
      const cx = w - 62, cy = 46, rr = 26;
      const frac = clamp(v.msLeft / this.phaseMax, 0, 1);
      const low = v.msLeft < 10000;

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
      ctx.font = s.label(11);
      ctx.fillStyle = palette.dim;
      ctx.fillText(v.phase, cx, cy + rr + 8);
    } else {
      ctx.textAlign = 'right';
      ctx.fillStyle = v.msLeft < 10000 ? palette.warn : palette.mute;
      ctx.font = font(600, 34, true);
      ctx.fillText((v.msLeft / 1000).toFixed(1), w - 28, 18);
      ctx.font = font(600, 12, true);
      ctx.fillStyle = palette.dim;
      ctx.fillText(v.phase, w - 28, 58);
    }

    ctx.textAlign = 'center';
    ctx.font = s.label(14);
    ctx.fillStyle = palette.dim;
    ctx.fillText(this.hint(v), w / 2, h - 30);
  }

  hint(v) {
    const role = this.data.role;
    if (v.phase === 'PLACE') {
      return role === 'attacker'
        ? 'MOVE the crosshair · CONFIRM to drop · the first marker you place is you'
        : 'RED IS PLACING — you will not be told which one is real';
    }
    if (v.phase === 'HUNT') {
      return role === 'defender'
        ? 'MOVE to sweep · stand still and HOLD CONFIRM at close range to inspect · wrong costs 8s'
        : 'hold still — blue is sweeping';
    }
    if (v.phase === 'RESOLVE') {
      return v.winner === 'defender'
        ? `BLUE IDENTIFIED THE TARGET IN ${(v.foundAtMs / 1000).toFixed(1)}s`
        : 'RED SURVIVED THE SWEEP';
    }
    return '';
  }
}

// ---------------------------------------------------------------- helpers

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (!r) { ctx.rect(x, y, w, h); return; }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** CSS custom properties come back as hex; canvas gradients want rgba. */
function hexA(hex, a) {
  const h = hex.replace('#', '').trim();
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}
