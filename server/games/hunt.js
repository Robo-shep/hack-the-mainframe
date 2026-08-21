'use strict';

/**
 * GAME 3 — "HUNT" (passive evasion)
 *
 * Red places itself plus DECOYS decoys on the map and then cannot move. Blue
 * walks the map behind a vision cone and must identify the real one before the
 * clock runs out.
 *
 * WHY DECOYS EXIST, AND WHY THEY ARE NOT OPTIONAL:
 * A stationary hider with no decoys is a solved problem. Red makes exactly one
 * decision and then spectates, and blue's optimal play is a fixed sweep route —
 * once blue learns an efficient sweep, blue wins every time and the "game" is a
 * stopwatch running against a constant. Decoys make placement a real decision
 * (how do you distribute four objects? is the real one in the obvious spot or
 * the clever one?) and turn blue's job into managing a time budget against
 * false positives.
 *
 * DECOYS ALSO DELETE THE HARDEST RENDERING PROBLEM IN THE PROJECT.
 * Without occlusion, a vision cone reveals everything inside it and hiding is
 * impossible — so a naive FOV game needs 2D visibility polygons with wall
 * occlusion, by far the most technical thing here. With decoys, concealment
 * comes from *ambiguity* rather than line of sight, so a plain unoccluded cone
 * is correct. Walls block movement only. Do not add occlusion.
 *
 * Phases: PLACE -> HUNT -> RESOLVE
 */

const CONFIG = {
  decoys: 3,

  placeMs: 20000,
  huntMs: 90000,
  resolveMs: 6000,

  inspectMs: 2000,          // hold, stationary, at close range
  inspectRange: 74,
  wrongInspectPenaltyMs: 8000,

  blueSpeed: 205,           // units/sec
  coneAngle: Math.PI / 3,   // 60 degrees
  coneRange: 268,

  minSeparation: 78,        // keeps four markers from stacking into one blob
  minSpawnDistance: 210,    // nothing may be placed on top of blue's start
  markerRadius: 15,
};

/**
 * FIXED MAP.
 * Handcrafted rather than generated, and never regenerated per round, so the
 * crowd sees a consistent arena and regulars can learn its good hiding spots.
 * A map that changes every round makes placement skill unlearnable and turns
 * the game into a coin flip.
 */
const MAP = {
  w: 1000,
  h: 640,
  spawn: { x: 58, y: 320 },
  walls: [
    { x: 170, y: 90,  w: 26,  h: 190 },
    { x: 170, y: 380, w: 26,  h: 170 },
    { x: 300, y: 250, w: 210, h: 26 },
    { x: 300, y: 250, w: 26,  h: 170 },
    { x: 590, y: 80,  w: 26,  h: 220 },
    { x: 590, y: 80,  w: 190, h: 26 },
    { x: 470, y: 470, w: 240, h: 26 },
    { x: 780, y: 300, w: 26,  h: 250 },
    { x: 820, y: 170, w: 130, h: 26 },
  ],
};

// ---------------------------------------------------------------- helpers

function rnd(n) { return Math.random() * n; }

function insideWall(x, y, pad = 0) {
  return MAP.walls.some((w) =>
    x > w.x - pad && x < w.x + w.w + pad &&
    y > w.y - pad && y < w.y + w.h + pad);
}

function dist2(ax, ay, bx, by) {
  const dx = ax - bx, dy = ay - by;
  return dx * dx + dy * dy;
}

/** Circle-vs-AABB resolution, axis by axis. Cheap and good enough for a walker. */
function collide(x, y, r) {
  for (const w of MAP.walls) {
    const nx = Math.max(w.x, Math.min(x, w.x + w.w));
    const ny = Math.max(w.y, Math.min(y, w.y + w.h));
    const dx = x - nx, dy = y - ny;
    const d2 = dx * dx + dy * dy;
    if (d2 >= r * r || d2 === 0) continue;
    const d = Math.sqrt(d2);
    x = nx + (dx / d) * r;
    y = ny + (dy / d) * r;
  }
  return {
    x: Math.max(r, Math.min(MAP.w - r, x)),
    y: Math.max(r, Math.min(MAP.h - r, y)),
  };
}

function validPlacement(s, x, y) {
  const r = s.cfg.markerRadius;
  if (x < r || y < r || x > MAP.w - r || y > MAP.h - r) return false;
  if (insideWall(x, y, r)) return false;
  if (dist2(x, y, MAP.spawn.x, MAP.spawn.y) < s.cfg.minSpawnDistance ** 2) return false;
  return s.markers.every((m) => dist2(x, y, m.x, m.y) >= s.cfg.minSeparation ** 2);
}

// ---------------------------------------------------------------- lifecycle

function create(overrides = {}) {
  const cfg = { ...CONFIG, ...overrides };
  return {
    cfg,
    map: MAP,
    phase: 'PLACE',
    phaseEndsAt: Date.now() + cfg.placeMs,
    lastTickAt: Date.now(),

    markers: [],                 // [{ x, y, real, cleared }]
    blue: { x: MAP.spawn.x, y: MAP.spawn.y, facing: 0 },
    intent: { x: 0, y: 0 },
    inspect: { holding: false, target: null, ms: 0 },

    wrongInspects: 0,
    foundAtMs: null,
    over: false,
    winner: null,
  };
}

function timeLeft(s) { return Math.max(0, s.phaseEndsAt - Date.now()); }

function enterPhase(s, phase) {
  s.phase = phase;
  const ms = { PLACE: s.cfg.placeMs, HUNT: s.cfg.huntMs, RESOLVE: s.cfg.resolveMs }[phase];
  s.phaseEndsAt = Date.now() + ms;

  if (phase === 'HUNT') {
    fillRemaining(s);
    // The real marker is placed first, so its array index would give the game
    // away the moment blue's client received a marker list. Shuffle before any
    // marker is ever transmitted.
    shuffle(s.markers);
    s.huntStartedAt = Date.now();
  }
  if (phase === 'RESOLVE') resolve(s);
}

/** A round must never stall because red ran out of nerve. */
function fillRemaining(s) {
  const want = s.cfg.decoys + 1;
  let guard = 0;
  while (s.markers.length < want && guard++ < 3000) {
    const x = 40 + rnd(MAP.w - 80);
    const y = 40 + rnd(MAP.h - 80);
    if (validPlacement(s, x, y)) {
      s.markers.push({ x, y, real: s.markers.length === 0, cleared: false });
    }
  }
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
}

function resolve(s) {
  s.over = true;
  if (s.winner === null) s.winner = 'attacker';   // red survived the clock
}

// ---------------------------------------------------------------- inputs

/** Red drops a marker. The first one placed is red; the rest are decoys. */
function place(s, { x, y }) {
  if (s.phase !== 'PLACE') return { ok: false, reason: 'wrong_phase' };
  if (s.markers.length >= s.cfg.decoys + 1) return { ok: false, reason: 'all_placed' };
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, reason: 'bad_coords' };
  if (!validPlacement(s, x, y)) return { ok: false, reason: 'invalid_spot' };

  s.markers.push({ x, y, real: s.markers.length === 0, cleared: false });
  if (s.markers.length === s.cfg.decoys + 1) enterPhase(s, 'HUNT');
  return { ok: true };
}

/** Blue steers. Direction only — never a position. The server integrates. */
function move(s, { x, y }) {
  if (s.phase !== 'HUNT') return { ok: false, reason: 'wrong_phase' };
  const dx = Number(x) || 0, dy = Number(y) || 0;
  const len = Math.hypot(dx, dy);
  s.intent = len > 0 ? { x: dx / len, y: dy / len } : { x: 0, y: 0 };
  return { ok: true };
}

function inspect(s, { down }) {
  if (s.phase !== 'HUNT') return { ok: false, reason: 'wrong_phase' };
  const holding = !!down;
  if (!holding) s.inspect = { holding: false, target: null, ms: 0 };
  else s.inspect.holding = true;
  return { ok: true };
}

// ---------------------------------------------------------------- tick

function tick(s) {
  const now = Date.now();
  const dt = Math.min(0.25, (now - s.lastTickAt) / 1000);   // clamp a stalled loop
  s.lastTickAt = now;

  if (s.over) return false;

  if (s.phase === 'PLACE') {
    if (timeLeft(s) <= 0) { enterPhase(s, 'HUNT'); return true; }
    return false;
  }

  if (s.phase === 'HUNT') {
    stepBlue(s, dt);
    stepInspect(s, dt);
    if (!s.over && timeLeft(s) <= 0) { enterPhase(s, 'RESOLVE'); return true; }
    return false;
  }

  return false;
}

function stepBlue(s, dt) {
  const { x: ix, y: iy } = s.intent;
  if (ix === 0 && iy === 0) return;

  s.blue.facing = Math.atan2(iy, ix);
  const p = collide(
    s.blue.x + ix * s.cfg.blueSpeed * dt,
    s.blue.y + iy * s.cfg.blueSpeed * dt,
    s.cfg.markerRadius
  );
  s.blue.x = p.x;
  s.blue.y = p.y;
}

/**
 * An inspection requires the button held, blue standing still, and a marker in
 * range. Moving cancels it. The stationary requirement is what makes a wrong
 * inspection genuinely expensive: blue pays the 2 seconds to run it and then
 * another 8 off the clock for being wrong.
 */
function stepInspect(s, dt) {
  const moving = s.intent.x !== 0 || s.intent.y !== 0;
  if (!s.inspect.holding || moving) {
    s.inspect.target = null;
    s.inspect.ms = 0;
    return;
  }

  const idx = nearestMarker(s);
  if (idx === null) { s.inspect.target = null; s.inspect.ms = 0; return; }

  if (s.inspect.target !== idx) { s.inspect.target = idx; s.inspect.ms = 0; }
  s.inspect.ms += dt * 1000;

  if (s.inspect.ms >= s.cfg.inspectMs) {
    const m = s.markers[idx];
    m.cleared = true;
    s.inspect = { holding: false, target: null, ms: 0 };

    if (m.real) {
      s.winner = 'defender';
      s.foundAtMs = Date.now() - s.huntStartedAt;
      enterPhase(s, 'RESOLVE');
    } else {
      s.wrongInspects += 1;
      s.phaseEndsAt -= s.cfg.wrongInspectPenaltyMs;
    }
  }
}

function nearestMarker(s) {
  let best = null, bestD = s.cfg.inspectRange ** 2;
  s.markers.forEach((m, i) => {
    if (m.cleared) return;
    const d = dist2(m.x, m.y, s.blue.x, s.blue.y);
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

/** Plain unoccluded cone — see the header for why this is correct, not lazy. */
function inCone(s, m) {
  const d2 = dist2(m.x, m.y, s.blue.x, s.blue.y);
  if (d2 > s.cfg.coneRange ** 2) return false;
  const a = Math.atan2(m.y - s.blue.y, m.x - s.blue.x);
  let diff = Math.abs(a - s.blue.facing) % (Math.PI * 2);
  if (diff > Math.PI) diff = Math.PI * 2 - diff;
  return diff <= s.cfg.coneAngle / 2;
}

// ---------------------------------------------------------------- views

/**
 * SERVER-AUTHORITATIVE VISIBILITY.
 * Blue receives only the markers currently inside the cone, and never the
 * `real` flag. If the full marker list went over the wire, anyone with devtools
 * open would win every round — and at a public showcase, somebody will.
 */
/** Sent once per round rather than on every tick. See breach.js staticView. */
function staticView() {
  return {
    map: MAP,
    cfg: {
      coneAngle: CONFIG.coneAngle,
      coneRange: CONFIG.coneRange,
      inspectMs: CONFIG.inspectMs,
      inspectRange: CONFIG.inspectRange,
      markerRadius: CONFIG.markerRadius,
      toPlace: CONFIG.decoys + 1,
      // Mirrored to the client so red's crosshair can grey out illegal spots
      // before committing. The server still re-checks every placement — this is
      // feedback, not trust.
      minSeparation: CONFIG.minSeparation,
      minSpawnDistance: CONFIG.minSpawnDistance,
    },
  };
}

function view(s, role) {
  const base = {
    phase: s.phase,
    msLeft: timeLeft(s),
    over: s.over,
  };

  if (s.phase === 'PLACE') {
    return role === 'attacker'
      ? { ...base, markers: s.markers.map((m) => ({ x: m.x, y: m.y, real: m.real })),
          placed: s.markers.length }
      : { ...base, markers: null, placed: s.markers.length };
  }

  if (s.phase === 'HUNT') {
    const blue = { x: s.blue.x, y: s.blue.y, facing: s.blue.facing };
    const inspecting = {
      target: s.inspect.target,
      progress: s.inspect.target === null ? 0 : s.inspect.ms / s.cfg.inspectMs,
    };

    if (role === 'defender') {
      return {
        ...base,
        blue,
        inspecting,
        wrongInspects: s.wrongInspects,
        // Only what is in the cone, stripped of identity.
        markers: s.markers
          .map((m, i) => ({ m, i }))
          .filter(({ m }) => inCone(s, m))
          .map(({ m, i }) => ({ i, x: m.x, y: m.y, cleared: m.cleared })),
      };
    }

    // Red sees everything, including blue's live cone. It grants no agency, but
    // it turns 90 seconds of nothing into 90 seconds of tension.
    return {
      ...base,
      blue,
      inspecting,
      wrongInspects: s.wrongInspects,
      markers: s.markers.map((m, i) => ({ i, x: m.x, y: m.y, real: m.real, cleared: m.cleared })),
    };
  }

  // RESOLVE: full disclosure to both.
  return {
    ...base,
    blue: { x: s.blue.x, y: s.blue.y, facing: s.blue.facing },
    markers: s.markers.map((m, i) => ({ i, x: m.x, y: m.y, real: m.real, cleared: m.cleared })),
    wrongInspects: s.wrongInspects,
    foundAtMs: s.foundAtMs,
    winner: s.winner,
  };
}

// ---------------------------------------------------------------- result

function result(s) {
  const survived = s.winner === 'attacker';
  const detail = survived
    ? `survived 90s · ${s.wrongInspects} false positive(s)`
    : `found in ${(s.foundAtMs / 1000).toFixed(1)}s · ${s.wrongInspects} false positive(s)`;

  // margin is kept for interface compatibility across games: +1 favours red.
  const margin = survived
    ? 1 - Math.min(1, s.wrongInspects / 4)
    : -(1 - Math.min(1, (s.foundAtMs || 0) / s.cfg.huntMs));

  return { winner: s.winner, margin, detail };
}

function allow(type, role) {
  if (type === 'place') return role === 'attacker';
  if (type === 'move' || type === 'inspect') return role === 'defender';
  return false;
}

module.exports = {
  id: 'hunt',
  name: 'HUNT',
  roles: ['attacker', 'defender'],
  tickHz: 20,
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
  actions: { place, move, inspect },
};
