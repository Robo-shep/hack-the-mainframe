'use strict';

/**
 * SHARED INPUT LAYER — used by all three games.
 *
 * Every game in this project is deliberately designed to need only:
 *   - an analog/dpad direction
 *   - CONFIRM  (A / Space / Enter)
 *   - CANCEL   (B / Escape)
 *
 * Gamepad quirk worth knowing: navigator.getGamepads() returns nothing until
 * the user presses a button while the page has focus. That is why the lobby
 * says "press A". It is not a bug you can code around.
 *
 * Analog sticks are continuous but menus are discrete, so raw axis values are
 * converted to *edges* with a deadzone plus key-repeat (delay then interval),
 * exactly like keyboard auto-repeat. Without this a single flick skips five
 * boxes.
 */

const DEADZONE = 0.5;
const REPEAT_DELAY = 380;
const REPEAT_RATE = 110;

export class Input {
  constructor() {
    this.keys = new Set();
    this.prevButtons = {};
    this.axisHeld = { x: 0, y: 0 };
    this.nextRepeat = { x: 0, y: 0 };
    // Presses are QUEUED, not collapsed into a per-frame flag.
    //
    // A Set answers "was this pressed since the last poll", so two taps
    // arriving between two polls counted as one and the second was silently
    // dropped. That is invisible at a steady 60fps and very visible the moment
    // the main thread stalls — a burst of socket traffic, a long canvas frame —
    // because the gap between polls grows and swallows real input. Counting
    // them instead means every press is delivered exactly once, on that frame
    // or the next.
    this.pending = { confirm: 0, cancel: 0 };
    this.padConnected = false;

    addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      const mapped = this._mapKey(e.code);
      // Capped so a backgrounded tab cannot bank a stack of presses that all
      // fire at once when it regains focus.
      if (mapped && this.pending[mapped] < 3) this.pending[mapped]++;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
        e.preventDefault();
      }
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('gamepadconnected', () => { this.padConnected = true; });
    addEventListener('gamepaddisconnected', () => { this.padConnected = false; });
  }

  _mapKey(code) {
    if (code === 'Space' || code === 'Enter') return 'confirm';
    if (code === 'Escape' || code === 'Backspace') return 'cancel';
    return null;
  }

  _pad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) if (p && p.connected) return p;
    return null;
  }

  /**
   * Call once per animation frame. Returns a frame-local snapshot:
   *   { dx, dy, rx, ry, confirm, cancel, confirmHeld, cancelHeld, pad }
   *
   * dx/dy are -1/0/1 discrete steps, rate-limited for menus and grids.
   * rx/ry are the same direction *unthrottled*, for anything that moves
   * continuously — a walker or a free crosshair, where key-repeat would turn
   * smooth motion into a stutter.
   * confirm/cancel are edges; confirmHeld/cancelHeld are levels, needed by
   * hold-to-act interactions like HUNT's inspect.
   */
  poll(now = performance.now()) {
    const pad = this._pad();
    if (pad) this.padConnected = true;

    // --- direction: merge keyboard and stick/dpad into one raw axis
    let rx = 0, ry = 0;
    if (this.keys.has('ArrowLeft') || this.keys.has('KeyA')) rx -= 1;
    if (this.keys.has('ArrowRight') || this.keys.has('KeyD')) rx += 1;
    if (this.keys.has('ArrowUp') || this.keys.has('KeyW')) ry -= 1;
    if (this.keys.has('ArrowDown') || this.keys.has('KeyS')) ry += 1;

    if (pad) {
      const ax = pad.axes[0] || 0, ay = pad.axes[1] || 0;
      if (Math.abs(ax) > DEADZONE) rx += Math.sign(ax);
      if (Math.abs(ay) > DEADZONE) ry += Math.sign(ay);
      if (pad.buttons[14]?.pressed) rx -= 1;   // dpad left
      if (pad.buttons[15]?.pressed) rx += 1;   // dpad right
      if (pad.buttons[12]?.pressed) ry -= 1;
      if (pad.buttons[13]?.pressed) ry += 1;
    }

    rx = Math.sign(rx); ry = Math.sign(ry);
    const dx = this._repeat('x', rx, now);
    const dy = this._repeat('y', ry, now);

    // --- buttons: edge-triggered, one queued press consumed per poll
    let confirm = this._take('confirm');
    let cancel = this._take('cancel');
    if (pad) {
      confirm = this._edge(pad, 0) || confirm;   // A
      cancel = this._edge(pad, 1) || cancel;     // B
    }

    // --- buttons: level, for hold-to-act
    const confirmHeld =
      this.keys.has('Space') || this.keys.has('Enter') || !!pad?.buttons[0]?.pressed;
    const cancelHeld =
      this.keys.has('Escape') || this.keys.has('Backspace') || !!pad?.buttons[1]?.pressed;

    return { dx, dy, rx, ry, confirm, cancel, confirmHeld, cancelHeld, pad: this.padConnected };
  }

  _take(button) {
    if (this.pending[button] <= 0) return false;
    this.pending[button]--;
    return true;
  }

  _repeat(axis, raw, now) {
    if (raw === 0) { this.axisHeld[axis] = 0; return 0; }
    if (this.axisHeld[axis] !== raw) {
      this.axisHeld[axis] = raw;
      this.nextRepeat[axis] = now + REPEAT_DELAY;
      return raw;
    }
    if (now >= this.nextRepeat[axis]) {
      this.nextRepeat[axis] = now + REPEAT_RATE;
      return raw;
    }
    return 0;
  }

  _edge(pad, index) {
    const down = !!pad.buttons[index]?.pressed;
    const was = this.prevButtons[index] || false;
    this.prevButtons[index] = down;
    return down && !was;
  }
}
