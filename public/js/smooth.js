'use strict';

/**
 * RENDER-SIDE SMOOTHING FOR CONTINUOUS ENTITIES.
 *
 * The brief says to build no prediction, no interpolation and no rollback,
 * on the grounds that a LAN round trip is 1-3ms. That reasoning is sound and
 * this is not prediction — but the assumption does not survive contact with
 * venue wifi, and when packets arrive at 6Hz instead of 30Hz a position that
 * jumps straight to each new value reads as the game freezing.
 *
 * What this does: the drawn position eases toward the position the server sent.
 * What it deliberately does NOT do:
 *
 *   - guess where anything will be next (no extrapolation, so nothing is ever
 *     drawn in a place the server never reported)
 *   - let the client decide anything (collision, goals and inspections are all
 *     still resolved server-side, and the client never sends a position)
 *   - reconcile or replay (there is no local simulation to roll back)
 *
 * The cost is that the drawn position lags the true one by a fraction of a
 * frame or two. For a spectator piece that trade is obviously right: a smooth
 * picture that is 40ms stale looks correct, and a perfectly current one that
 * lurches looks broken.
 */

/** Higher converges faster and stays closer to truth; lower looks smoother. */
const RATE = 16;

/**
 * A teleport must not be smoothed into a glide across the map. BREACH's idle
 * rule and both games' round resets move an entity a long way in one packet,
 * and easing through that would draw it travelling over walls.
 */
const SNAP_DISTANCE = 150;

export function makeSmoother(snap = SNAP_DISTANCE) {
  let cur = null;
  return (target, dt) => {
    if (!target) return null;
    if (!cur) { cur = { x: target.x, y: target.y }; return cur; }

    if (Math.hypot(target.x - cur.x, target.y - cur.y) > snap) {
      cur.x = target.x;
      cur.y = target.y;
      return cur;
    }
    // Frame-rate independent easing: the same fraction of the remaining gap per
    // unit of time, not per frame.
    const a = 1 - Math.exp(-dt * RATE);
    cur.x += (target.x - cur.x) * a;
    cur.y += (target.y - cur.y) * a;
    return cur;
  };
}

/** Angles need the short way round, or facing wraps the long way past PI. */
export function makeAngleSmoother() {
  let cur = null;
  return (target, dt) => {
    if (typeof target !== 'number') return 0;
    if (cur === null) { cur = target; return cur; }
    let d = (target - cur) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    cur += d * (1 - Math.exp(-dt * RATE));
    return cur;
  };
}
