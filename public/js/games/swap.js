'use strict';

import { palette, font } from '../theme.js';

/**
 * SWAP renderer.
 *
 * Interaction model is identical for both roles: move a cursor along the row,
 * CONFIRM to mark a box, CONFIRM a second box to commit the pair. CANCEL clears
 * the mark. One cursor, two buttons — maps to a gamepad without translation.
 *
 * PRESENTATION FORKS, LOGIC DOES NOT.
 * Everything that differs between the two terminals lives in the STYLE table
 * below and in the palette read out of CSS. There is no `if (team === 'red')`
 * anywhere in the drawing code, because the moment there is, the two designs
 * start drifting apart and every later change has to be made twice.
 */

const STYLE = {
  red: {
    radius: 0,            // a shell does not have rounded corners
    boxLift: 0,
    arcTimer: false,      // raw numbers, no ornament
    glow: 0.32,
    trackId: true,        // slot indices shown as raw octal-ish counters
    label: (s) => font(600, s, true),
    data:  (s) => font(600, s, true),
  },
  blue: {
    radius: 8,
    boxLift: 3,
    arcTimer: true,       // a depleting arc, not a number
    glow: 0,
    trackId: false,
    label: (s) => font(600, s, false),
    data:  (s) => font(600, s, true),
  },
};

const SHAKE_MS = 320;

export class SwapView {
  constructor(canvas, net) {
    this.c = canvas;
    this.ctx = canvas.getContext('2d');
    this.net = net;
    this.s = STYLE[palette.team] || STYLE.red;

    this.cursor = 0;
    this.marked = null;
    this.data = null;

    this.phaseMax = 0;      // for the depleting arc — see setState
    this.shakeAt = 0;
    this.shakePair = null;
    this.prevGuesses = 0;
  }

  setState(payload) {
    const prev = this.data?.view;
    const v = payload.view;
    this.data = payload;

    if (prev?.phase !== v.phase) {
      this.cursor = 0;
      this.marked = null;
      // The first packet of a phase is within one tick of its start, so this is
      // a good enough denominator for the arc. The DETECT clock can also be cut
      // by a penalty, which makes the ring visibly snap shorter — that is
      // feedback worth having, not a bug to smooth over.
      this.phaseMax = v.msLeft || 1;
    }
    if (v.msLeft > this.phaseMax) this.phaseMax = v.msLeft;

    // A wrong accusation shakes the two boxes it named.
    const guesses = v.guesses || [];
    if (guesses.length > this.prevGuesses) {
      const latest = guesses[guesses.length - 1];
      if (!latest.correct) {
        this.shakeAt = performance.now();
        this.shakePair = latest.pair;
      }
    }
    this.prevGuesses = guesses.length;
  }

  /**
   * Returns true if it consumed CANCEL. The shell treats an unconsumed CANCEL
   * on the red terminal as "abort this round", so a view that uses the button
   * for its own purposes has to say so or red would drop out of the game every
   * time they cleared a mark.
   */
  handle(inp) {
    if (!this.data) return false;
    const v = this.data.view;
    const n = v.boxCount;
    if (!this.isInteractive()) return false;

    if (inp.dx) this.cursor = (this.cursor + inp.dx + n) % n;

    let consumedCancel = false;
    if (inp.cancel && this.marked !== null) {
      this.marked = null;
      consumedCancel = true;
    }

    if (inp.confirm) {
      if (this.marked === null) {
        this.marked = this.cursor;
      } else if (this.marked === this.cursor) {
        this.marked = null;
      } else {
        const type = v.phase === 'TAMPER' ? 'commitSwap' : 'accuse';
        this.net.send(type, { i: this.marked, j: this.cursor });
        this.marked = null;
      }
    }

    return consumedCancel;
  }

  isInteractive() {
    const v = this.data?.view;
    if (!v) return false;
    const role = this.data.role;
    return (v.phase === 'TAMPER' && role === 'attacker') ||
           (v.phase === 'DETECT' && role === 'defender');
  }

  // ------------------------------------------------------------ drawing

  draw() {
    const { ctx, c } = this;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth, h = c.clientHeight;
    if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (!this.data) return;
    const v = this.data.view;

    this.drawHeader(w);

    if (!v.items) { this.drawBlind(w, h); return; }

    const n = v.items.length;
    const gap = 12;
    const boxW = Math.min(148, (w - 56 - gap * (n - 1)) / n);
    const boxH = boxW * 1.3;
    const x0 = (w - (n * boxW + (n - 1) * gap)) / 2;
    const y0 = h / 2 - boxH / 2;

    for (let i = 0; i < n; i++) {
      this.drawBox(v.items[i], x0 + i * (boxW + gap), y0, boxW, boxH, i);
    }

    if (v.phase === 'RESOLVE') this.drawResolve(w, h, x0, y0, boxW, gap);
    else this.drawHint(w, h);
  }

  drawHeader(w) {
    const { ctx, s } = this;
    const d = this.data, v = d.view;

    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';

    ctx.font = s.label(15);
    ctx.fillStyle = palette.accent;
    if (s.glow) { ctx.shadowColor = palette.accent; ctx.shadowBlur = 10 * s.glow; }
    ctx.fillText(d.role === 'attacker' ? 'RED TEAM — TAMPER' : 'BLUE TEAM — AUDIT', 28, 22);
    ctx.shadowBlur = 0;

    ctx.font = s.data(13);
    ctx.fillStyle = palette.dim;
    ctx.fillText(`ROUND ${d.rounds + 1}   RED ${d.score.red}   BLUE ${d.score.blue}`, 28, 46);

    if (v.phase === 'TAMPER' && d.role === 'attacker') {
      ctx.fillStyle = palette.accent;
      ctx.fillText(`SWAPS LEFT ${v.swapsLeft}`, 28, 66);
    }

    if (s.arcTimer) this.drawArc(w - 62, 46, v);
    else this.drawDigits(w - 28, v);
  }

  /** Red: the raw number, because a shell prints numbers. */
  drawDigits(x, v) {
    const { ctx, s } = this;
    const low = v.msLeft < 5000;
    ctx.textAlign = 'right';
    ctx.fillStyle = low ? palette.warn : palette.mute;
    ctx.font = s.data(34);
    ctx.fillText((v.msLeft / 1000).toFixed(1), x, 18);
    ctx.font = s.data(12);
    ctx.fillStyle = palette.dim;
    ctx.fillText(v.phase, x, 58);
  }

  /** Blue: a depleting arc, because the dashboard never shows you the raw thing. */
  drawArc(cx, cy, v) {
    const { ctx, s } = this;
    const r = 26;
    const frac = Math.max(0, Math.min(1, v.msLeft / this.phaseMax));
    const low = v.msLeft < 5000;

    ctx.lineWidth = 4;
    ctx.strokeStyle = palette.line;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = low ? palette.warn : palette.accent;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2);
    ctx.stroke();
    ctx.lineCap = 'butt';

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = s.data(15);
    ctx.fillStyle = low ? palette.warn : palette.ink;
    ctx.fillText(Math.ceil(v.msLeft / 1000), cx, cy + 1);

    ctx.textBaseline = 'top';
    ctx.font = s.label(11);
    ctx.fillStyle = palette.dim;
    ctx.fillText(v.phase, cx, cy + r + 8);
  }

  drawBox(item, x, y, w, h, idx) {
    const { ctx, s } = this;
    const v = this.data.view;
    const isCursor = this.isInteractive() && idx === this.cursor;
    const isMarked = idx === this.marked;

    // Wrong-guess shake, applied to the two boxes that were named.
    const age = performance.now() - this.shakeAt;
    if (this.shakePair?.includes(idx) && age < SHAKE_MS) {
      x += Math.sin(age / SHAKE_MS * Math.PI * 6) * 7 * (1 - age / SHAKE_MS);
    }

    const lift = isCursor ? s.boxLift : 0;
    ctx.fillStyle = palette.bg2;
    ctx.strokeStyle = isMarked ? palette.warn : isCursor ? palette.accent : palette.line;
    ctx.lineWidth = (isMarked || isCursor) ? 2 : 1;
    roundRect(ctx, x, y - lift, w, h, s.radius);
    ctx.fill();
    ctx.stroke();

    const cx = x + w / 2, cy = y - lift + h / 2 - 9;
    ctx.fillStyle = item.color;
    drawShape(ctx, item.shape, cx, cy, w * 0.25, palette.bg);

    // The hex id is the only thing separating a confusable pair, so it is
    // always mono and always legible regardless of team.
    ctx.font = s.data(13);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = palette.mute;
    ctx.fillText(item.id, cx, y - lift + h - 13);

    ctx.font = s.data(10);
    ctx.fillStyle = palette.dim;
    ctx.fillText(s.trackId ? String(idx + 1).padStart(2, '0') : String(idx + 1),
                 cx, y - lift + 16);
    ctx.textBaseline = 'top';

    if (v.phase === 'DETECT' || v.phase === 'RESOLVE') {
      const g = (v.guesses || []).find((q) => q.pair.includes(idx));
      if (g) {
        ctx.strokeStyle = g.correct ? palette.ok : palette.alert;
        ctx.lineWidth = 2;
        roundRect(ctx, x - 4, y - lift - 4, w + 8, h + 8, s.radius ? s.radius + 3 : 0);
        ctx.stroke();
      }
    }
  }

  drawBlind(w, h) {
    const { ctx, s } = this;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = palette.mute;
    ctx.font = s.label(17);
    ctx.fillText('BUS LOCKED — RED TEAM HAS CONTROL', w / 2, h / 2 - 12);
    ctx.fillStyle = palette.dim;
    ctx.font = s.label(14);
    ctx.fillText('you will not be told how many packets were moved', w / 2, h / 2 + 14);
    ctx.textBaseline = 'top';
  }

  drawHint(w, h) {
    const { ctx, s } = this;
    const v = this.data.view, role = this.data.role;
    let msg = '';
    if (v.phase === 'MEMORISE') msg = 'MEMORISE THE BUS — position, glyph, and hex id';
    else if (v.phase === 'TAMPER') msg = role === 'attacker'
      ? 'CONFIRM on two boxes to swap them · a box may only be swapped once'
      : '';
    else if (v.phase === 'DETECT') msg = role === 'defender'
      ? 'CONFIRM on two boxes to accuse a swap · wrong costs 4 seconds'
      : 'watching the audit';

    ctx.textAlign = 'center';
    ctx.fillStyle = palette.dim;
    ctx.font = s.label(14);
    ctx.fillText(msg, w / 2, h - 44);
  }

  drawResolve(w, h, x0, y0, boxW, gap) {
    const { ctx, s } = this;
    const v = this.data.view;

    for (const [i, j] of v.swaps) {
      const xi = x0 + i * (boxW + gap) + boxW / 2;
      const xj = x0 + j * (boxW + gap) + boxW / 2;
      const yTop = y0 - 16;
      ctx.strokeStyle = palette.warn;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(xi, yTop);
      ctx.quadraticCurveTo((xi + xj) / 2, yTop - 50, xj, yTop);
      ctx.stroke();
    }

    ctx.textAlign = 'center';
    ctx.font = s.label(19);
    ctx.fillStyle = v.winner === 'attacker' ? palette.alert
                  : v.winner === 'defender' ? palette.accent : palette.mute;
    ctx.fillText(
      v.winner === 'draw' ? 'SPLIT'
      : v.winner === 'attacker' ? 'RED TEAM SLIPPED THROUGH' : 'BLUE TEAM CAUGHT IT',
      w / 2, h - 74
    );

    ctx.font = s.data(14);
    ctx.fillStyle = palette.mute;
    ctx.fillText(
      `${v.swaps.length} swap(s) · ${v.found.length} caught · red +${v.score.attacker} blue +${v.score.defender}`,
      w / 2, h - 46
    );
  }
}

// ---------------------------------------------------------------- primitives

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

/**
 * Glyphs are the anchor blue memorises, so they have to survive being read at a
 * glance from three feet away. Two things matter more than detail:
 *
 *   SILHOUETTE — the five shapes differ in outline, not in ornament. The old
 *   set paired square with diamond (one outline rotated) and circle with hex
 *   (identical once small), so two glyphs carried no information.
 *
 *   OPTICAL SIZE — a triangle inscribed in radius r covers well under half the
 *   area of a square at the same r, so drawing them at a shared radius makes
 *   some glyphs read as small rather than as different. Each shape is scaled to
 *   land at roughly the same visual weight.
 *
 * Must stay in sync with SHAPES in server/games/swap.js.
 */
/* Solved by rasterising the shapes and counting filled pixels, not by eye.
   Matching areas exactly would push the triangle and star to ~1.53 and make
   their bounding boxes half again as wide as the circle's, which reads as
   oversized rather than equal — perceived size follows both area and extent.
   These sit about 80% of the way there. */
const GLYPH_SCALE = {
  circle: 1,
  square: 0.9,
  triangle: 1.40,
  cross: 1.15,
  star: 1.42,
};

function drawShape(ctx, shape, cx, cy, r0, rim) {
  const r = r0 * (GLYPH_SCALE[shape] ?? 1);
  ctx.beginPath();

  if (shape === 'square') {
    ctx.rect(cx - r, cy - r, r * 2, r * 2);

  } else if (shape === 'triangle') {
    // Vertices on the circumcircle, so the centroid sits on (cx, cy) instead of
    // the shape hanging below its box like an isoceles drawn corner-to-corner.
    for (let k = 0; k < 3; k++) {
      const a = -Math.PI / 2 + k * (Math.PI * 2 / 3);
      const px = cx + r * Math.cos(a), py = cy + r * Math.sin(a);
      k ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    }

  } else if (shape === 'cross') {
    const t = r * 0.38;                 // arm half-width
    const pts = [
      [-t, -r], [t, -r], [t, -t], [r, -t], [r, t], [t, t],
      [t, r], [-t, r], [-t, t], [-r, t], [-r, -t], [-t, -t],
    ];
    pts.forEach(([px, py], k) =>
      k ? ctx.lineTo(cx + px, cy + py) : ctx.moveTo(cx + px, cy + py));

  } else if (shape === 'star') {
    const inner = r * 0.53;
    for (let k = 0; k < 10; k++) {
      const a = -Math.PI / 2 + k * Math.PI / 5;
      const rad = k % 2 ? inner : r;
      const px = cx + rad * Math.cos(a), py = cy + rad * Math.sin(a);
      k ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    }

  } else {
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
  }

  ctx.closePath();
  ctx.fill();

  // A rim in the page background separates the glyph from the box fill, which
  // matters most for the darker colours on the red terminal.
  if (rim) {
    ctx.strokeStyle = rim;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}
