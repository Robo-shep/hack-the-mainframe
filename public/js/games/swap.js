'use strict';

/**
 * SWAP renderer.
 *
 * Interaction model is identical for both roles: move a cursor along the row,
 * CONFIRM to mark a box, CONFIRM a second box to commit the pair. CANCEL clears
 * the mark. One cursor, two buttons — maps to a gamepad without translation.
 */

export class SwapView {
  constructor(canvas, net) {
    this.c = canvas;
    this.ctx = canvas.getContext('2d');
    this.net = net;
    this.cursor = 0;
    this.marked = null;
    this.data = null;
    this.flash = null;
  }

  setState(payload) {
    const prevPhase = this.data?.view.phase;
    this.data = payload;
    if (prevPhase !== payload.view.phase) {
      this.cursor = 0;
      this.marked = null;
    }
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
    const role = this.data.role;
    const n = v.boxCount;

    const interactive =
      (v.phase === 'TAMPER' && role === 'attacker') ||
      (v.phase === 'DETECT' && role === 'defender');
    if (!interactive) return false;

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
        this.flash = { at: performance.now(), pair: [this.marked, this.cursor] };
        this.marked = null;
      }
    }

    return consumedCancel;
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

    this.drawHeader(w, h);

    if (!v.items) {
      this.drawBlind(w, h);
      return;
    }

    const n = v.items.length;
    const pad = 24;
    const gap = 10;
    const boxW = Math.min(96, (w - pad * 2 - gap * (n - 1)) / n);
    const boxH = boxW * 1.25;
    const totalW = n * boxW + (n - 1) * gap;
    const x0 = (w - totalW) / 2;
    const y0 = h / 2 - boxH / 2;

    for (let i = 0; i < n; i++) {
      this.drawBox(v.items[i], x0 + i * (boxW + gap), y0, boxW, boxH, i);
    }

    if (v.phase === 'RESOLVE') this.drawResolve(w, h, x0, y0, boxW, boxH, gap);
    else this.drawHint(w, h);
  }

  drawHeader(w) {
    const { ctx } = this;
    const d = this.data, v = d.view;
    const secs = (v.msLeft / 1000).toFixed(1);
    const isAtk = d.role === 'attacker';
    const roleColor = isAtk ? '#ff4d5a' : '#4dd2ff';

    ctx.font = '600 13px ui-monospace, monospace';
    ctx.textBaseline = 'top';

    ctx.fillStyle = roleColor;
    ctx.textAlign = 'left';
    ctx.fillText(isAtk ? '◤ RED TEAM — TAMPER' : '◥ BLUE TEAM — AUDIT', 24, 20);

    ctx.fillStyle = '#6b7a8f';
    ctx.fillText(`ROUND ${d.rounds + 1}   RED ${d.score.red}   BLUE ${d.score.blue}`, 24, 42);

    ctx.textAlign = 'right';
    ctx.fillStyle = v.msLeft < 5000 ? '#ffc247' : '#6b7a8f';
    ctx.font = '600 28px ui-monospace, monospace';
    ctx.fillText(secs, w - 24, 20);

    ctx.font = '600 12px ui-monospace, monospace';
    ctx.fillStyle = '#6b7a8f';
    ctx.fillText(v.phase, w - 24, 52);

    if (v.phase === 'TAMPER' && this.data.role === 'attacker') {
      ctx.fillStyle = '#ff4d5a';
      ctx.fillText(`SWAPS LEFT ${v.swapsLeft}`, w - 24, 70);
    }
  }

  drawBox(item, x, y, w, h, idx) {
    const { ctx } = this;
    const v = this.data.view;
    const isCursor = this.isInteractive() && idx === this.cursor;
    const isMarked = idx === this.marked;

    ctx.fillStyle = '#0d1520';
    ctx.strokeStyle = isMarked ? '#ffc247' : isCursor ? '#e8eef7' : '#233046';
    ctx.lineWidth = isMarked || isCursor ? 2 : 1;
    roundRect(ctx, x, y, w, h, 4);
    ctx.fill(); ctx.stroke();

    // glyph
    const cx = x + w / 2, cy = y + h / 2 - 8, r = w * 0.22;
    ctx.fillStyle = item.color;
    drawShape(ctx, item.shape, cx, cy, r);

    // hex id — the only thing separating a confusable pair
    ctx.font = '600 11px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#8b9bb4';
    ctx.fillText(item.id, cx, y + h - 12);

    // slot index
    ctx.font = '600 9px ui-monospace, monospace';
    ctx.fillStyle = '#3a4a63';
    ctx.fillText(String(idx + 1).padStart(2, '0'), cx, y + 14);

    if (v.phase === 'DETECT' || v.phase === 'RESOLVE') {
      const g = (v.guesses || []).find((q) => q.pair.includes(idx));
      if (g) {
        ctx.strokeStyle = g.correct ? '#3ddc84' : '#ff4d5a';
        ctx.lineWidth = 2;
        roundRect(ctx, x - 3, y - 3, w + 6, h + 6, 6);
        ctx.stroke();
      }
    }
  }

  drawBlind(w, h) {
    const { ctx } = this;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#233046';
    ctx.font = '600 15px ui-monospace, monospace';
    ctx.fillText('BUS LOCKED — RED TEAM HAS CONTROL', w / 2, h / 2);
    ctx.fillStyle = '#3a4a63';
    ctx.font = '400 12px ui-monospace, monospace';
    ctx.fillText('you will not be told how many packets were moved', w / 2, h / 2 + 24);
  }

  drawHint(w, h) {
    const { ctx } = this;
    const v = this.data.view, role = this.data.role;
    let msg = '';
    if (v.phase === 'MEMORISE') msg = 'MEMORISE THE BUS — position, glyph, and hex id';
    else if (v.phase === 'TAMPER') msg = role === 'attacker'
      ? 'A on two boxes to swap them · a box may only be swapped once'
      : '';
    else if (v.phase === 'DETECT') msg = role === 'defender'
      ? 'A on two boxes to accuse a swap · wrong costs 4 seconds'
      : 'watching the audit';

    ctx.textAlign = 'center';
    ctx.fillStyle = '#4a5a75';
    ctx.font = '400 12px ui-monospace, monospace';
    ctx.fillText(msg, w / 2, h - 32);
  }

  drawResolve(w, h, x0, y0, boxW, boxH, gap) {
    const { ctx } = this;
    const v = this.data.view;

    // draw arcs over the true swaps
    for (const [i, j] of v.swaps) {
      const xi = x0 + i * (boxW + gap) + boxW / 2;
      const xj = x0 + j * (boxW + gap) + boxW / 2;
      const yTop = y0 - 14;
      ctx.strokeStyle = '#ffc247';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(xi, yTop);
      ctx.quadraticCurveTo((xi + xj) / 2, yTop - 46, xj, yTop);
      ctx.stroke();
    }

    ctx.textAlign = 'center';
    ctx.font = '600 16px ui-monospace, monospace';
    ctx.fillStyle = v.winner === 'attacker' ? '#ff4d5a' : v.winner === 'defender' ? '#4dd2ff' : '#8b9bb4';
    const line = v.winner === 'draw'
      ? 'SPLIT'
      : v.winner === 'attacker' ? 'RED TEAM SLIPPED THROUGH' : 'BLUE TEAM CAUGHT IT';
    ctx.fillText(line, w / 2, h - 60);

    ctx.font = '400 12px ui-monospace, monospace';
    ctx.fillStyle = '#6b7a8f';
    ctx.fillText(
      `${v.swaps.length} swap(s) · ${v.found.length} caught · red +${v.score.attacker} blue +${v.score.defender}`,
      w / 2, h - 36
    );
  }

  isInteractive() {
    const v = this.data?.view;
    if (!v) return false;
    return (v.phase === 'TAMPER' && this.data.role === 'attacker') ||
           (v.phase === 'DETECT' && this.data.role === 'defender');
  }
}

// ---------------------------------------------------------------- primitives

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawShape(ctx, shape, cx, cy, r) {
  ctx.beginPath();
  if (shape === 'circle') ctx.arc(cx, cy, r, 0, Math.PI * 2);
  else if (shape === 'square') ctx.rect(cx - r, cy - r, r * 2, r * 2);
  else if (shape === 'triangle') {
    ctx.moveTo(cx, cy - r); ctx.lineTo(cx + r, cy + r); ctx.lineTo(cx - r, cy + r);
  } else if (shape === 'diamond') {
    ctx.moveTo(cx, cy - r); ctx.lineTo(cx + r, cy); ctx.lineTo(cx, cy + r); ctx.lineTo(cx - r, cy);
  } else {
    for (let k = 0; k < 6; k++) {
      const a = (Math.PI / 3) * k - Math.PI / 2;
      const px = cx + r * Math.cos(a), py = cy + r * Math.sin(a);
      k ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    }
  }
  ctx.closePath();
  ctx.fill();
}
