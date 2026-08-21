'use strict';

/**
 * BREACH BALANCE HARNESS
 *
 *   npm run balance           unopposed run time, seal invariant, one full round
 *   npm run balance -- sweep  parameter sweep
 *
 * The brief says to tune BREACH by measurement rather than by eye, and the
 * unopposed run time is the single most important number in the project. This
 * is how it gets measured.
 *
 * Three things are checked:
 *
 *  1. UNOPPOSED RUN TIME — shortest A->B path over a dilated occupancy grid,
 *     divided by red's speed.
 *
 *  2. THE NO-TOTAL-SEAL INVARIANT — every pair of wall slots is tested for
 *     whether it disconnects A from B. This must always report zero. It is
 *     checked exhaustively rather than by playtesting because a seal is an
 *     unwinnable state red did nothing to deserve, and it would surface at a
 *     showcase rather than at a desk.
 *
 *  3. A FULL ROUND, PLAYED OUT — static pathfinding only ever discovers "red
 *     takes a different lane", because the lanes are the same length. The cost
 *     of a wall comes from being placed after red has committed, so rounds are
 *     simulated with red replanning optimally the instant the wall set changes
 *     and blue always placing the wall that maximises red's remaining distance.
 *     Both sides play better than any human at a showcase will, so read the
 *     result as blue's ceiling and red's floor.
 */

const breach = require('../server/games/breach.js');
const { MAP } = breach;

const CELL = 8;
const COLS = Math.ceil(MAP.w / CELL);
const ROWS = Math.ceil(MAP.h / CELL);
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

// ------------------------------------------------------------------ grid

/** Occupancy grid, dilated by red's radius so a point path implies a fat path. */
function makeGrid(cfg, extra = []) {
  const boxes = MAP.solid.concat(extra);
  const g = new Uint8Array(COLS * ROWS);
  const r = cfg.redRadius;
  for (let cy = 0; cy < ROWS; cy++) {
    for (let cx = 0; cx < COLS; cx++) {
      const x = cx * CELL + CELL / 2, y = cy * CELL + CELL / 2;
      let bad = x < r || y < r || x > MAP.w - r || y > MAP.h - r;
      if (!bad) {
        for (const b of boxes) {
          const nx = Math.max(b.x, Math.min(x, b.x + b.w));
          const ny = Math.max(b.y, Math.min(y, b.y + b.h));
          if ((x - nx) ** 2 + (y - ny) ** 2 < r * r) { bad = true; break; }
        }
      }
      g[cy * COLS + cx] = bad ? 1 : 0;
    }
  }
  return g;
}

/** Dijkstra outward from `to`; returns distance-to-goal for every cell. */
function field(g, to) {
  const dist = new Float64Array(COLS * ROWS).fill(Infinity);
  const ti = Math.floor(to.y / CELL) * COLS + Math.floor(to.x / CELL);
  dist[ti] = 0;

  const heap = [[0, ti]];
  const push = (v) => {
    heap.push(v);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        let m = i;
        const l = 2 * i + 1, r = 2 * i + 2;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[i], heap[m]] = [heap[m], heap[i]];
        i = m;
      }
    }
    return top;
  };

  while (heap.length) {
    const [d, idx] = pop();
    if (d > dist[idx]) continue;
    const cx = idx % COLS, cy = (idx / COLS) | 0;
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
      const ni = ny * COLS + nx;
      if (g[ni]) continue;
      const nd = d + (dx && dy ? Math.SQRT2 : 1);
      if (nd < dist[ni]) { dist[ni] = nd; push([nd, ni]); }
    }
  }
  for (let i = 0; i < dist.length; i++) dist[i] *= CELL;
  return dist;
}

const at = (dist, p) => dist[
  Math.max(0, Math.min(ROWS - 1, Math.floor(p.y / CELL))) * COLS +
  Math.max(0, Math.min(COLS - 1, Math.floor(p.x / CELL)))
];

function stepDown(dist, g, p, step) {
  const cx = Math.floor(p.x / CELL), cy = Math.floor(p.y / CELL);
  let best = null, bestD = at(dist, p);
  for (const [dx, dy] of DIRS) {
    const nx = cx + dx, ny = cy + dy;
    if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
    const ni = ny * COLS + nx;
    if (g[ni] || dist[ni] >= bestD) continue;
    bestD = dist[ni];
    best = [nx, ny];
  }
  if (!best) return p;
  const tx = best[0] * CELL + CELL / 2, ty = best[1] * CELL + CELL / 2;
  const d = Math.hypot(tx - p.x, ty - p.y) || 1;
  return { x: p.x + (tx - p.x) / d * step, y: p.y + (ty - p.y) / d * step };
}

const touches = (box, p, r) => {
  const nx = Math.max(box.x, Math.min(p.x, box.x + box.w));
  const ny = Math.max(box.y, Math.min(p.y, box.y + box.h));
  return (p.x - nx) ** 2 + (p.y - ny) ** 2 < r * r;
};

// ------------------------------------------------------------------ round

function runRound(cfg, contested) {
  const DT = 0.05;
  let t = 0, pos = { ...MAP.endpoints.A }, goal = 'B', breaches = 0;

  const charges = Array.from({ length: cfg.wallCharges }, () => ({ placedAt: -1e9, slot: null }));
  const slotFreeAt = {};
  const cache = new Map();
  const gridFor = (walls) => {
    const key = walls.map((w) => w.id).sort().join(',');
    if (!cache.has(key)) cache.set(key, makeGrid(cfg, walls));
    return cache.get(key);
  };

  let dist = null, grid = null, lastKey = null;

  while (t < cfg.roundMs / 1000 && breaches < cfg.breaches) {
    if (contested) {
      for (const c of charges) {
        if ((t - c.placedAt) * 1000 < cfg.wallCooldownMs) continue;
        const others = charges
          .filter((o) => o !== c && o.slot && (t - o.placedAt) * 1000 < cfg.wallLifeMs)
          .map((o) => o.slot);

        let bestSlot = null, bestD = -1;
        for (const sl of MAP.slots) {
          if (touches(sl, pos, cfg.redRadius + 4)) continue;
          if (others.some((o) => o.id === sl.id)) continue;
          if ((slotFreeAt[sl.id] || 0) > t) continue;
          const d = at(field(gridFor(others.concat([sl])), MAP.endpoints[goal]), pos);
          if (isFinite(d) && d > bestD) { bestD = d; bestSlot = sl; }
        }
        if (bestSlot) {
          c.slot = bestSlot;
          c.placedAt = t;
          slotFreeAt[bestSlot.id] = t + (cfg.wallLifeMs + (cfg.slotReuseMs || 0)) / 1000;
          lastKey = null;
        }
        break;
      }
    }

    const live = charges
      .filter((c) => c.slot && (t - c.placedAt) * 1000 < cfg.wallLifeMs)
      .map((c) => c.slot);
    const key = live.map((w) => w.id).sort().join(',') + '|' + goal;
    if (key !== lastKey) {
      grid = gridFor(live);
      dist = field(grid, MAP.endpoints[goal]);
      lastKey = key;
    }

    pos = stepDown(dist, grid, pos, cfg.redSpeed * DT);
    if (Math.hypot(pos.x - MAP.endpoints[goal].x, pos.y - MAP.endpoints[goal].y) <= cfg.goalRadius) {
      breaches++;
      goal = goal === 'A' ? 'B' : 'A';
      lastKey = null;
    }
    t += DT;
  }
  return { breaches, t };
}

// ------------------------------------------------------------------ report

const CFG = { ...breach.CONFIG };

function report() {
  const clean = makeGrid(CFG);
  const base = at(field(clean, MAP.endpoints.B), MAP.endpoints.A);
  const baseT = base / CFG.redSpeed;

  console.log('\nMAP');
  console.log(`  lanes x layers    : ${MAP.lanes} x ${MAP.layers}  (${MAP.slots.length} wall slots)`);
  console.log(`  unopposed A->B    : ${base.toFixed(0)} units = ${baseT.toFixed(2)}s   [target ~6.00s]`);

  console.log('\nINVARIANT — no pair of walls may disconnect A from B');
  let sealed = 0, worst = 0, worstPair = '';
  for (let i = 0; i < MAP.slots.length; i++) {
    for (let j = i + 1; j < MAP.slots.length; j++) {
      const d = at(field(makeGrid(CFG, [MAP.slots[i], MAP.slots[j]]), MAP.endpoints.B), MAP.endpoints.A);
      if (!isFinite(d)) {
        sealed++;
        console.log(`  SEAL: ${MAP.slots[i].id} + ${MAP.slots[j].id}`);
        continue;
      }
      const cost = (d - base) / CFG.redSpeed;
      if (cost > worst) { worst = cost; worstPair = `${MAP.slots[i].id} + ${MAP.slots[j].id}`; }
    }
  }
  console.log(`  pairs tested      : ${MAP.slots.length * (MAP.slots.length - 1) / 2}`);
  console.log(`  seals found       : ${sealed}   ${sealed ? '<-- BROKEN' : '(correct)'}`);
  console.log(`  worst static cost : +${worst.toFixed(2)}s via ${worstPair}`);

  console.log('\nWALLS');
  console.log(`  cycle             : ${CFG.wallLifeMs}ms alive / ${CFG.wallCooldownMs}ms cooldown from placement`);
  console.log(`  uptime per charge : ${(100 * CFG.wallLifeMs / CFG.wallCooldownMs).toFixed(0)}%`);
  console.log(`  avg on the field  : ${(CFG.wallCharges * CFG.wallLifeMs / CFG.wallCooldownMs).toFixed(2)} of ${CFG.wallCharges}`);

  const free = runRound(CFG, false);
  const held = runRound(CFG, true);
  const perFree = free.t / free.breaches;
  const perHeld = held.t / Math.max(1, held.breaches);

  console.log('\nFULL ROUND (both sides playing optimally)');
  console.log(`  unopposed         : ${free.breaches} breaches in ${free.t.toFixed(1)}s  (${perFree.toFixed(2)}s/run)`);
  console.log(`  contested         : ${held.breaches} breaches in ${held.t.toFixed(1)}s  (${perHeld.toFixed(2)}s/run)`);
  console.log(`  blue buys         : ${(perHeld - perFree).toFixed(2)}s per run`);
  console.log(`  blue needs        : ${((CFG.roundMs / 1000 - free.t) / CFG.breaches).toFixed(2)}s per run to win`);
  console.log(`  winner            : ${held.breaches >= CFG.breaches ? 'RED' : 'BLUE'}` +
              `  (red finishes with ${(CFG.roundMs / 1000 - held.t).toFixed(1)}s to spare)\n`);

  if (sealed) process.exitCode = 1;
}

function sweep() {
  console.log('\nspeed  life  cd    up%   run     breaches  time     winner');
  console.log('-'.repeat(58));
  for (const redSpeed of [185, 200, 215]) {
    for (const [wallLifeMs, wallCooldownMs] of [[3000, 4000], [3400, 4000], [3000, 3600]]) {
      const cfg = { ...CFG, redSpeed, wallLifeMs, wallCooldownMs };
      const free = runRound(cfg, false);
      const held = runRound(cfg, true);
      console.log(
        String(redSpeed).padEnd(7) + String(wallLifeMs).padEnd(6) + String(wallCooldownMs).padEnd(6) +
        String(Math.round(100 * wallLifeMs / wallCooldownMs)).padEnd(6) +
        ((free.t / free.breaches).toFixed(2) + 's').padEnd(8) +
        String(held.breaches).padEnd(10) + (held.t.toFixed(1) + 's').padEnd(9) +
        (held.breaches >= cfg.breaches ? 'RED' : 'BLUE'));
    }
  }
  console.log('\nwant: run ~6.00s and the winner column flipping between rows\n');
}

process.argv.includes('sweep') ? sweep() : report();
