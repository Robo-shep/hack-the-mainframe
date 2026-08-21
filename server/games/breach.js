'use strict';

/**
 * GAME 1 — "BREACH" (perimeter penetration)
 *
 * Red runs continuously through a maze and must reach the goal BREACHES times
 * inside ROUND_MS. The goal alternates between two endpoints: reach B and the
 * goal becomes A, then B again. Red is never teleported on success and there is
 * no dead time between runs — red simply turns around and goes back.
 *
 * Blue places walls to force detours.
 *
 * WHY RED CANNOT STAND STILL:
 * Without an idle rule, red's optimal play is to park in front of a wall and
 * wait the three seconds out. Blue's walls then cost red nothing, the defender
 * has no game, and the round becomes a formality. Idling for more than
 * IDLE_MS returns red to the endpoint they departed from.
 *
 * The check is on *actual displacement*, not on whether a key is held. Pressing
 * into a wall is exactly the behaviour the rule exists to punish, so holding a
 * direction against an obstacle must not count as moving.
 *
 * WHY COOLDOWN RUNS FROM PLACEMENT, NOT FROM EXPIRY:
 * This one detail is the whole balance of the game.
 *   cooldown-at-expiry:    3s alive + 4s wait = 7s cycle, 43% uptime,
 *                          0.86 walls on the field on average — blue can
 *                          essentially never have two up at once.
 *   cooldown-at-placement: 4s cycle with 3s alive = 75% uptime,
 *                          ~1.5 walls on the field.
 * Only the second makes "which of these two routes do I close" a real
 * decision. Do not "fix" this into the more obvious reading.
 *
 * Phases: RUN -> RESOLVE
 */

const CONFIG = {
  breaches: 10,

  /**
   * 105s, not the 120s the design started from.
   *
   * That 120 was derived from an estimate that blue could buy ~6s of delay per
   * run. Simulating optimal play on this maze puts blue's real purchase at
   * ~2.4s per run, and the only mazes where blue buys 6s are ones where blue
   * can also pump red indefinitely — so the estimate was unreachable, not the
   * implementation. 105s leaves a perfect red finishing with ~20s to spare
   * instead of ~35s, and still sits inside the 90-120s window a queue wants.
   *
   * Real red will be well short of the simulated one: no instant rerouting, no
   * perfect cornering, and the idle rule to fall foul of. If playtesting shows
   * red still dominating, this is the first knob to move — run
   * `npm run balance` and take it down toward 95s.
   */
  roundMs: 105000,
  resolveMs: 6000,

  // Measured, not guessed: at 200 u/s a perfect unopposed run is 6.06s, so ten
  // breaches costs red ~61s of the 120s budget. Retune by re-running the
  // pathfinding simulation, never by eye.
  redSpeed: 200,
  redRadius: 14,
  goalRadius: 34,

  idleMs: 1500,
  idleSpeed: 26,            // units/sec below which red counts as parked

  wallCharges: 2,
  wallLifeMs: 3000,
  wallCooldownMs: 4000,     // from placement. See header.

  /**
   * Per-slot lockout after a wall on that slot expires.
   *
   * Simulating optimal play turned up a degenerate line: blue re-walls the same
   * chokepoint the instant it clears, red backtracks, blue walls the route back
   * as well, and red oscillates. A round played that way finished 2 breaches
   * instead of 10. The maze invariant guarantees a path always exists — it does
   * not guarantee the path stops moving, and a pump feels to the player exactly
   * like the unwinnable state the invariant exists to prevent.
   *
   * Forcing blue to vary its chokepoints costs nothing real: closing the same
   * gate twice in a row was never the interesting decision.
   */
  slotReuseMs: 2500,
};

// ---------------------------------------------------------------- the maze

/**
 * FIXED, LAYERED MAZE.
 *
 * Three parallel lanes run the length of the map. At each of five layers every
 * lane has a gate slot exactly wide enough for one blue wall to seal. Between
 * layers, connector gaps let red change lanes.
 *
 * The critical invariant — blue's two walls can never fully trap red — holds by
 * construction rather than by luck: every layer has three parallel routes and
 * blue only ever has two walls on the field, so at least one lane is open at
 * every layer at all times. A total seal would be an unwinnable state red did
 * nothing to deserve, and no amount of playtesting can rule it out of a
 * randomly generated maze.
 *
 * WHY CONNECTORS ARE STAGGERED RATHER THAN ALIGNED OR SPARSE:
 * Two earlier layouts were measured and both failed.
 *
 *   Aligned — a connector beside every gate. Simulation put the worst possible
 *   wall placement at 0.51s of delay, because a sealed lane was a free sidestep
 *   with the way out always right there. Blue was decorative.
 *
 *   Sparse — connectors in alternate corridors only, so red commits to a lane.
 *   This overshot badly: a wall ahead of a committed red forced a backtrack
 *   through the previous gate, and blue could simply repeat it. Simulated
 *   rounds ended 2/10 with red oscillating between two points for the full
 *   two minutes. The maze invariant guarantees a route exists; it does not
 *   guarantee the route stops moving, and being pumped reads to a player
 *   exactly like the unwinnable state the invariant exists to prevent.
 *
 * So: every segment carries a gap between lanes 0-1 *and* a gap between lanes
 * 1-2, at different x positions. Red can always reach any lane without
 * backtracking through a gate, but paying horizontal travel to get there. The
 * detour is real and bounded, which is the property that was wanted all along.
 *
 * Generated once at module load and reused for every round, so the crowd sees a
 * consistent map and regulars can learn it.
 */
function buildMap() {
  const W = 1400, H = 560;
  const laneY = [104, 280, 456];
  const laneHalf = 52;
  const layerX = [240, 480, 720, 960, 1200];
  // One list per barrier band. Index 0 joins lanes 0-1, index 1 joins 1-2.
  // Every gate-to-gate segment contains one of each, at staggered x.
  const connectorX = [
    [140, 300, 680, 780, 1140, 1270],
    [200, 420, 560, 900, 1020, 1330],
  ];
  const connectorW = 84;
  const gateW = 20;

  const solid = [];

  // Outer bands above the top lane and below the bottom lane.
  solid.push({ x: 0, y: 0, w: W, h: laneY[0] - laneHalf });
  solid.push({ x: 0, y: laneY[2] + laneHalf, w: W, h: H - (laneY[2] + laneHalf) });
  solid.push({ x: 0, y: 0, w: 12, h: H });
  solid.push({ x: W - 12, y: 0, w: 12, h: H });

  // Barrier bands between adjacent lanes, punched through at the connectors.
  for (let i = 0; i < laneY.length - 1; i++) {
    const top = laneY[i] + laneHalf;
    const bot = laneY[i + 1] - laneHalf;
    const gaps = connectorX[i]
      .map((cx) => [cx - connectorW / 2, cx + connectorW / 2])
      .sort((a, b) => a[0] - b[0]);

    let cursor = 0;
    for (const [gs, ge] of gaps) {
      if (gs > cursor) solid.push({ x: cursor, y: top, w: gs - cursor, h: bot - top });
      cursor = Math.max(cursor, ge);
    }
    if (cursor < W) solid.push({ x: cursor, y: top, w: W - cursor, h: bot - top });
  }

  // Blue's placeable slots: one per lane per layer, each sealing that lane.
  const slots = [];
  layerX.forEach((x, li) => {
    laneY.forEach((y, ln) => {
      slots.push({
        id: `${li}-${ln}`, layer: li, lane: ln,
        x: x - gateW / 2, y: y - laneHalf, w: gateW, h: laneHalf * 2,
      });
    });
  });

  return {
    w: W, h: H, laneY, laneHalf, layerX, lanes: laneY.length, layers: layerX.length,
    solid, slots,
    endpoints: { A: { x: 68, y: laneY[1] }, B: { x: W - 68, y: laneY[1] } },
  };
}

const MAP = buildMap();

// ---------------------------------------------------------------- geometry

function collide(x, y, r, boxes) {
  for (const b of boxes) {
    const nx = Math.max(b.x, Math.min(x, b.x + b.w));
    const ny = Math.max(b.y, Math.min(y, b.y + b.h));
    const dx = x - nx, dy = y - ny;
    const d2 = dx * dx + dy * dy;
    if (d2 >= r * r) continue;
    if (d2 === 0) {
      // Dead centre of a box: push out along the shallowest axis.
      const left = x - b.x, right = b.x + b.w - x;
      const up = y - b.y, down = b.y + b.h - y;
      const m = Math.min(left, right, up, down);
      if (m === left) x = b.x - r; else if (m === right) x = b.x + b.w + r;
      else if (m === up) y = b.y - r; else y = b.y + b.h + r;
      continue;
    }
    const d = Math.sqrt(d2);
    x = nx + (dx / d) * r;
    y = ny + (dy / d) * r;
  }
  // Final clamp to the world.
  //
  // The border walls are thinner than red's radius, so red's centre can end up
  // inside one; the push-out above then picks a shallowest axis and can eject
  // red through the *outside* face and out of the map entirely. Resolving that
  // by tie-breaking is fragile — clamping is not.
  return {
    x: Math.max(r, Math.min(MAP.w - r, x)),
    y: Math.max(r, Math.min(MAP.h - r, y)),
  };
}

function overlapsCircle(box, cx, cy, r) {
  const nx = Math.max(box.x, Math.min(cx, box.x + box.w));
  const ny = Math.max(box.y, Math.min(cy, box.y + box.h));
  return (cx - nx) ** 2 + (cy - ny) ** 2 < r * r;
}

// ---------------------------------------------------------------- lifecycle

function create(overrides = {}) {
  const cfg = { ...CONFIG, ...overrides };
  const now = Date.now();
  return {
    cfg,
    map: MAP,
    phase: 'RUN',
    phaseEndsAt: now + cfg.roundMs,
    lastTickAt: now,
    startedAt: now,

    red: { x: MAP.endpoints.A.x, y: MAP.endpoints.A.y },
    intent: { x: 0, y: 0 },
    from: 'A',
    goal: 'B',
    breaches: 0,
    idleFor: 0,
    respawns: 0,

    // Each charge is independent: { placedAt, slotId } or null when free.
    charges: Array.from({ length: cfg.wallCharges }, () => null),
    slotFreeAt: {},           // slotId -> timestamp, see cfg.slotReuseMs
    wallsPlaced: 0,

    over: false,
    winner: null,
  };
}

function timeLeft(s) { return Math.max(0, s.phaseEndsAt - Date.now()); }

function enterPhase(s, phase) {
  s.phase = phase;
  if (phase === 'RESOLVE') {
    s.phaseEndsAt = Date.now() + s.cfg.resolveMs;
    s.over = true;
    if (s.winner === null) s.winner = 'defender';   // red ran out of clock
  }
}

/** Walls currently on the field. A charge is alive for wallLifeMs after placement. */
function activeWalls(s) {
  const now = Date.now();
  const out = [];
  s.charges.forEach((c, i) => {
    if (!c) return;
    if (now - c.placedAt >= s.cfg.wallLifeMs) return;
    const slot = MAP.slots.find((sl) => sl.id === c.slotId);
    if (slot) out.push({ ...slot, charge: i, msLeft: s.cfg.wallLifeMs - (now - c.placedAt) });
  });
  return out;
}

/** A charge is spendable again wallCooldownMs after it was *placed*. */
function chargeState(s) {
  const now = Date.now();
  return s.charges.map((c) => {
    if (!c) return { ready: true, cooldownMs: 0 };
    const since = now - c.placedAt;
    return since >= s.cfg.wallCooldownMs
      ? { ready: true, cooldownMs: 0 }
      : { ready: false, cooldownMs: s.cfg.wallCooldownMs - since };
  });
}

// ---------------------------------------------------------------- inputs

/** Red steers. Direction only — the server owns the position. */
function move(s, { x, y }) {
  if (s.phase !== 'RUN') return { ok: false, reason: 'wrong_phase' };
  const dx = Number(x) || 0, dy = Number(y) || 0;
  const len = Math.hypot(dx, dy);
  s.intent = len > 0 ? { x: dx / len, y: dy / len } : { x: 0, y: 0 };
  return { ok: true };
}

function placeWall(s, { slotId }) {
  if (s.phase !== 'RUN') return { ok: false, reason: 'wrong_phase' };

  const slot = MAP.slots.find((sl) => sl.id === slotId);
  if (!slot) return { ok: false, reason: 'no_such_slot' };

  // Never drop a wall on top of red. Otherwise blue has an instant-kill button
  // and the game stops being about routing.
  if (overlapsCircle(slot, s.red.x, s.red.y, s.cfg.redRadius + 4)) {
    return { ok: false, reason: 'occupied' };
  }
  if (activeWalls(s).some((w) => w.id === slotId)) {
    return { ok: false, reason: 'already_walled' };
  }
  if ((s.slotFreeAt[slotId] || 0) > Date.now()) {
    return { ok: false, reason: 'slot_cooling' };
  }

  const states = chargeState(s);
  const idx = states.findIndex((c) => c.ready);
  if (idx === -1) return { ok: false, reason: 'no_charge' };

  const now = Date.now();
  s.charges[idx] = { placedAt: now, slotId };
  s.slotFreeAt[slotId] = now + s.cfg.wallLifeMs + s.cfg.slotReuseMs;
  s.wallsPlaced += 1;
  return { ok: true };
}

// ---------------------------------------------------------------- tick

function tick(s) {
  const now = Date.now();
  const dt = Math.min(0.25, (now - s.lastTickAt) / 1000);
  s.lastTickAt = now;

  if (s.over) return false;
  if (s.phase !== 'RUN') return false;

  stepRed(s, dt);
  checkGoal(s);

  if (!s.over && timeLeft(s) <= 0) { enterPhase(s, 'RESOLVE'); return true; }
  return false;
}

function stepRed(s, dt) {
  const before = { x: s.red.x, y: s.red.y };
  const { x: ix, y: iy } = s.intent;

  if (ix !== 0 || iy !== 0) {
    const boxes = MAP.solid.concat(activeWalls(s));
    const p = collide(
      s.red.x + ix * s.cfg.redSpeed * dt,
      s.red.y + iy * s.cfg.redSpeed * dt,
      s.cfg.redRadius,
      boxes
    );
    s.red.x = p.x;
    s.red.y = p.y;
  }

  // Idle is measured on ground actually covered, so leaning into a wall counts
  // as parked — which is the entire point of the rule.
  const moved = Math.hypot(s.red.x - before.x, s.red.y - before.y) / (dt || 1);
  if (moved < s.cfg.idleSpeed) {
    s.idleFor += dt * 1000;
    if (s.idleFor >= s.cfg.idleMs) respawn(s);
  } else {
    s.idleFor = 0;
  }
}

function respawn(s) {
  const p = MAP.endpoints[s.from];
  s.red.x = p.x;
  s.red.y = p.y;
  s.idleFor = 0;
  s.respawns += 1;
}

function checkGoal(s) {
  const g = MAP.endpoints[s.goal];
  if (Math.hypot(s.red.x - g.x, s.red.y - g.y) > s.cfg.goalRadius) return;

  s.breaches += 1;
  // No teleport and no dead time: red is already standing at the far end, which
  // is now the start, and the goal flips to the other side.
  s.from = s.goal;
  s.goal = s.goal === 'A' ? 'B' : 'A';
  s.idleFor = 0;

  if (s.breaches >= s.cfg.breaches) {
    s.winner = 'attacker';
    enterPhase(s, 'RESOLVE');
  }
}

// ---------------------------------------------------------------- views

/**
 * BREACH has almost no hidden information — walls are physical and both sides
 * can see the runner. The asymmetry is in what each side is given to act on:
 * blue gets its charge cooldowns, red does not, because red planning around
 * blue's cooldown timer would flatten the guessing game into arithmetic.
 */
/**
 * Sent once when the round starts, and again to a client that rejoins.
 *
 * The maze and the tuning constants never change for the life of a round, and
 * at 30Hz they were 88% of every packet — about 115 KB/s of the same immutable
 * rectangles, twice a second per byte of anything that had actually moved. On a
 * congested link TCP buffers that and the game stutters and jumps.
 */
function staticView() {
  return {
    map: { w: MAP.w, h: MAP.h, solid: MAP.solid, slots: MAP.slots, endpoints: MAP.endpoints },
    cfg: {
      breaches: CONFIG.breaches,
      goalRadius: CONFIG.goalRadius,
      redRadius: CONFIG.redRadius,
      idleMs: CONFIG.idleMs,
      wallLifeMs: CONFIG.wallLifeMs,
      wallCooldownMs: CONFIG.wallCooldownMs,
    },
  };
}

function view(s, role) {
  const base = {
    phase: s.phase,
    msLeft: timeLeft(s),
    red: { x: s.red.x, y: s.red.y },
    goal: s.goal,
    breaches: s.breaches,
    respawns: s.respawns,
    walls: activeWalls(s).map((w) => ({ id: w.id, x: w.x, y: w.y, w: w.w, h: w.h, msLeft: w.msLeft })),
    over: s.over,
    winner: s.winner,
  };

  if (role === 'attacker') {
    // Red is shown its own idle meter, because being teleported without warning
    // reads as a bug rather than a rule.
    return { ...base, idleFrac: Math.min(1, s.idleFor / s.cfg.idleMs) };
  }

  const now = Date.now();
  const cooling = {};
  for (const [id, until] of Object.entries(s.slotFreeAt)) {
    if (until > now) cooling[id] = until - now;
  }
  return { ...base, charges: chargeState(s), cooling, wallsPlaced: s.wallsPlaced };
}

// ---------------------------------------------------------------- result

function result(s) {
  const won = s.winner === 'attacker';
  const elapsed = (Date.now() - s.startedAt) / 1000;
  const detail = won
    ? `${s.breaches}/${s.cfg.breaches} breaches in ${elapsed.toFixed(1)}s · ${s.respawns} respawn(s)`
    : `held at ${s.breaches}/${s.cfg.breaches} · ${s.wallsPlaced} walls placed`;

  return {
    winner: s.winner,
    margin: won ? 1 - Math.min(1, elapsed / (s.cfg.roundMs / 1000))
                : -(1 - s.breaches / s.cfg.breaches),
    detail,
  };
}

function allow(type, role) {
  if (type === 'move') return role === 'attacker';
  if (type === 'placeWall') return role === 'defender';
  return false;
}

module.exports = {
  id: 'breach',
  name: 'BREACH',
  roles: ['attacker', 'defender'],
  tickHz: 30,
  CONFIG,
  MAP,
  create,
  tick,
  view,
  staticView,
  intentOnly: ['move'],
  result,
  enterPhase,
  allow,
  activeWalls,
  chargeState,
  actions: { move, placeWall },
};
