'use strict';

/**
 * Headless test suite — `npm test`.
 *
 * Every game is a pure reducer with no sockets, no DOM and no internal timers,
 * which is what makes this possible: the entire ruleset is testable in plain
 * Node in under a second. Browser debugging is slow and the deadline is short,
 * so anything that can be proven here should be.
 *
 * BREACH's balance is not tested here — balance is a measurement, not an
 * assertion. See `npm run balance`.
 */

const assert = require('assert');
const { Room } = require('../server/rooms.js');
const swap = require('../server/games/swap.js');
const hunt = require('../server/games/hunt.js');
const breach = require('../server/games/breach.js');

let passed = 0;
const failures = [];

function test(name, fn) {
  try { fn(); passed++; }
  catch (e) { failures.push(`${name}\n    ${e.message}`); }
}

function section(name) { console.log(`\n  ${name}`); }

/** Advance a wall-clock-driven reducer without actually waiting. */
function advance(s, ms, steps, mod) {
  for (let i = 0; i < steps; i++) {
    const slice = ms / steps;
    s.lastTickAt -= slice;
    s.phaseEndsAt -= slice;
    if (s.huntStartedAt) s.huntStartedAt -= slice;
    if (s.startedAt) s.startedAt -= slice;
    for (const c of s.charges || []) if (c) c.placedAt -= slice;
    for (const k of Object.keys(s.slotFreeAt || {})) s.slotFreeAt[k] -= slice;
    mod.tick(s);
  }
}

// =========================================================== room layer

section('room layer');

const io = () => {
  const sent = {};
  return {
    sent,
    to: (id) => ({ emit: (ev, d) => { (sent[id] ||= []).push({ ev, d }); } }),
    last: (id) => (sent[id] || []).filter((m) => m.ev === 'state').pop()?.d,
  };
};

test('two terminals seat into MENU', () => {
  const t = io(), r = new Room(t);
  assert.equal(r.phase, 'WAITING');
  r.seat({ id: 'R' }, 'red');
  assert.equal(r.phase, 'WAITING', 'one terminal is not enough');
  r.seat({ id: 'B' }, 'blue');
  assert.equal(r.phase, 'MENU');
  assert.equal(t.last('R').role, 'attacker');
  assert.equal(t.last('B').role, 'defender');
  r.stopTimers();
});

test('only red may start a round or clear the scoreboard', () => {
  const t = io(), r = new Room(t);
  r.seat({ id: 'R' }, 'red'); r.seat({ id: 'B' }, 'blue');
  r.action('B', 'pick', { gameId: 'swap' });
  assert.equal(r.phase, 'MENU', 'blue must not start rounds');
  r.action('R', 'pick', { gameId: 'nope' });
  assert.equal(r.phase, 'MENU', 'unknown game id rejected');
  r.score = { red: 3, blue: 2 };
  r.action('B', 'reset', {});
  assert.equal(r.score.red, 3, 'blue must not clear the scoreboard');
  r.action('R', 'reset', {});
  assert.deepEqual(r.score, { red: 0, blue: 0 });
  r.stopTimers();
});

test('games are never spent', () => {
  const t = io(), r = new Room(t);
  r.seat({ id: 'R' }, 'red'); r.seat({ id: 'B' }, 'blue');
  for (let i = 0; i < 3; i++) {
    r.action('R', 'pick', { gameId: 'swap' });
    assert.equal(r.phase, 'PLAY', 'the same game must be replayable forever');
    r.action('R', 'abort', {});
    assert.equal(r.phase, 'MENU');
  }
  r.stopTimers();
});

test('a dropped client does not end a live round', () => {
  const t = io(), r = new Room(t);
  r.seat({ id: 'R' }, 'red'); r.seat({ id: 'B' }, 'blue');
  r.action('R', 'pick', { gameId: 'swap' });
  r.release('B');
  assert.equal(r.phase, 'PLAY');
  r.seat({ id: 'B' }, 'blue');
  assert.ok(t.last('B').view, 'a rejoin lands back in the live round');
  r.stopTimers();
});

test('claiming a terminal evicts the stale socket', () => {
  const t = io(), r = new Room(t);
  r.seat({ id: 'R' }, 'red'); r.seat({ id: 'B1' }, 'blue');
  r.seat({ id: 'B2' }, 'blue');
  assert.ok((t.sent['B1'] || []).some((m) => m.ev === 'evicted'));
  assert.equal(r.teamOf('B2'), 'blue');
  r.stopTimers();
});

test('a round banks exactly one point and returns to the menu', () => {
  const t = io(), r = new Room(t);
  r.seat({ id: 'R' }, 'red'); r.seat({ id: 'B' }, 'blue');
  r.action('R', 'pick', { gameId: 'swap' });
  swap.enterPhase(r.state, 'TAMPER');
  r.action('R', 'commitSwap', { i: 0, j: 1 });
  r.action('R', 'commitSwap', { i: 2, j: 3 });
  swap.enterPhase(r.state, 'DETECT');
  r.action('B', 'accuse', { i: 0, j: 2 });     // wrong pair
  swap.enterPhase(r.state, 'RESOLVE');
  r.tick();
  assert.equal(r.phase, 'RESULT');
  assert.equal(r.score.red, 1, '2 undetected, none caught');
  assert.equal(r.rounds, 1);
  r.action('R', 'continue', {});
  assert.equal(r.phase, 'MENU');
  assert.equal(r.state, null);
  r.stopTimers();
});

test('all three games are registered and pickable', () => {
  const t = io(), r = new Room(t);
  r.seat({ id: 'R' }, 'red'); r.seat({ id: 'B' }, 'blue');
  assert.deepEqual(t.last('R').games.map((g) => g.id), ['swap', 'breach', 'hunt']);
  for (const id of ['swap', 'breach', 'hunt']) {
    r.action('R', 'pick', { gameId: id });
    assert.equal(r.phase, 'PLAY', `${id} must start`);
    assert.ok(t.last('B').view, `${id} must produce a blue view`);
    r.action('R', 'abort', {});
  }
  r.stopTimers();
});

test('map geometry is sent once per round, not on every tick', () => {
  const t = io(), r = new Room(t);
  r.seat({ id: 'R' }, 'red'); r.seat({ id: 'B' }, 'blue');
  r.action('R', 'pick', { gameId: 'breach' });

  const rounds = (t.sent['B'] || []).filter((m) => m.ev === 'round');
  assert.equal(rounds.length, 1, 'exactly one static payload per round');
  assert.ok(rounds[0].d.static.map.solid.length > 0);
  assert.ok(rounds[0].d.static.cfg.breaches > 0);

  const st = t.last('B');
  assert.equal(st.view.map, undefined, 'the maze must not ride along on every tick');
  assert.equal(st.view.cfg, undefined, 'nor the tuning constants');
  assert.equal(st.log, undefined, 'the round log is read only by menu and result');
  assert.equal(st.games, undefined, 'nor the vector list');
  r.stopTimers();
});

test('a client rejoining mid-round gets the static payload replayed', () => {
  const t = io(), r = new Room(t);
  r.seat({ id: 'R' }, 'red'); r.seat({ id: 'B' }, 'blue');
  r.action('R', 'pick', { gameId: 'hunt' });
  r.release('B');
  r.seat({ id: 'B2' }, 'blue');

  const msgs = t.sent['B2'] || [];
  const roundIdx = msgs.findIndex((m) => m.ev === 'round');
  const stateIdx = msgs.findIndex((m) => m.ev === 'state');
  assert.ok(roundIdx !== -1, 'without it the renderer has no map and draws nothing');
  assert.ok(roundIdx < stateIdx, 'static must arrive before the first state packet');
  r.stopTimers();
});

test('steering does not trigger a broadcast', () => {
  const t = io(), r = new Room(t);
  r.seat({ id: 'R' }, 'red'); r.seat({ id: 'B' }, 'blue');
  r.action('R', 'pick', { gameId: 'breach' });

  const before = (t.sent['B'] || []).filter((m) => m.ev === 'state').length;
  for (let i = 0; i < 25; i++) r.action('R', 'move', { x: 1, y: i % 2 });
  const after = (t.sent['B'] || []).filter((m) => m.ev === 'state').length;
  assert.equal(after, before, 'the next tick carries the intent anyway');

  // A discrete action still does broadcast immediately.
  r.action('B', 'placeWall', { slotId: '3-2' });
  assert.ok((t.sent['B'] || []).filter((m) => m.ev === 'state').length > after);
  r.stopTimers();
});

// =========================================================== swap

section('swap');

test('swaps must be disjoint and within budget', () => {
  const s = swap.create();
  swap.enterPhase(s, 'TAMPER');
  assert.equal(swap.actions.commitSwap(s, { i: 0, j: 1 }).ok, true);
  assert.equal(swap.actions.commitSwap(s, { i: 1, j: 4 }).reason, 'box_already_swapped');
  assert.equal(swap.actions.commitSwap(s, { i: 2, j: 3 }).ok, true);
  assert.equal(swap.actions.commitSwap(s, { i: 4, j: 5 }).reason, 'budget_spent',
    'a legal disjoint pair still refused once the budget is gone');
  assert.equal(swap.actions.commitSwap(s, { i: 0, j: 99 }).reason, 'out_of_range');
});

test('the bus keeps unique glyphs as anchors', () => {
  const s = swap.create();
  const counts = {};
  for (const it of s.original) {
    const k = `${it.shape}|${it.color}`;
    counts[k] = (counts[k] || 0) + 1;
  }
  const unique = Object.values(counts).filter((n) => n === 1).length;
  assert.ok(unique >= 2,
    'with every glyph twinned the round collapses into a pure hex-id memory test');
  assert.ok(s.cfg.maxSwaps < s.cfg.boxCount / 2,
    'a budget at half the board makes the last swap deducible rather than detected');
  assert.equal(new Set(s.original.map((i) => i.id)).size, s.cfg.boxCount,
    'hex ids must be unique or a confusable pair is genuinely indistinguishable');
});

test('server shapes and client glyphs are in sync', () => {
  const src = require('fs').readFileSync(__dirname + '/../public/js/games/swap.js', 'utf8');
  const block = src.match(/const GLYPH_SCALE = \{([\s\S]*?)\};/)[1];
  const client = [...block.matchAll(/^\s*(\w+):/gm)].map((m) => m[1]).sort();
  assert.deepEqual(client, [...swap.SHAPES].sort(),
    'a shape the renderer does not know silently falls back to a circle');
});

test('blue is blind during TAMPER and never receives the swap list', () => {
  const s = swap.create();
  swap.enterPhase(s, 'TAMPER');
  swap.actions.commitSwap(s, { i: 0, j: 1 });
  const b = swap.view(s, 'defender');
  assert.equal(b.items, null);
  assert.equal(b.swaps, undefined);
  const d = swap.view(s, 'defender');
  assert.equal(JSON.stringify(d).includes('"swaps"'), false);
});

test('blue is never told how many swaps happened', () => {
  const s = swap.create();
  swap.enterPhase(s, 'TAMPER');
  swap.actions.commitSwap(s, { i: 0, j: 1 });
  swap.enterPhase(s, 'DETECT');
  const b = swap.view(s, 'defender');
  assert.equal(b.swaps, undefined, 'the hidden count is what makes a 1-swap round a bluff');
  assert.equal(b.swapCount, undefined);
});

test('a wrong accusation costs time', () => {
  const s = swap.create();
  swap.enterPhase(s, 'TAMPER');
  swap.actions.commitSwap(s, { i: 0, j: 1 });
  swap.enterPhase(s, 'DETECT');
  const before = s.phaseEndsAt;
  const r = swap.actions.accuse(s, { i: 4, j: 5 });
  assert.equal(r.correct, false);
  assert.equal(before - s.phaseEndsAt, s.cfg.wrongGuessPenaltyMs);
});

test('role permissions', () => {
  assert.equal(swap.allow('commitSwap', 'attacker'), true);
  assert.equal(swap.allow('commitSwap', 'defender'), false);
  assert.equal(swap.allow('accuse', 'defender'), true);
  assert.equal(swap.allow('accuse', 'attacker'), false);
  assert.equal(swap.allow('nonsense', 'attacker'), false);
});

// =========================================================== hunt

section('hunt');

const place4 = (s) => {
  for (const p of [[500, 320], [300, 120], [700, 560], [880, 420]]) {
    hunt.actions.place(s, { x: p[0], y: p[1] });
  }
  return s;
};

test('illegal placements are refused', () => {
  const s = hunt.create();
  assert.equal(hunt.actions.place(s, { x: 500, y: 320 }).ok, true);
  assert.equal(s.markers[0].real, true, 'the first marker placed is red');
  const w = hunt.MAP.walls[0];
  assert.equal(hunt.actions.place(s, { x: w.x + 5, y: w.y + 5 }).ok, false, 'inside a wall');
  assert.equal(hunt.actions.place(s, { x: hunt.MAP.spawn.x + 20, y: hunt.MAP.spawn.y }).ok, false, 'on blue spawn');
  assert.equal(hunt.actions.place(s, { x: 505, y: 322 }).ok, false, 'stacked');
  assert.equal(hunt.actions.place(s, { x: NaN, y: 0 }).ok, false, 'garbage');
  assert.equal(s.markers.length, 1);
});

test('blue cannot watch red place', () => {
  const s = hunt.create();
  hunt.actions.place(s, { x: 500, y: 320 });
  assert.equal(hunt.view(s, 'defender').markers, null);
  assert.equal(hunt.view(s, 'attacker').markers.length, 1);
});

test('a hesitant red does not stall the round', () => {
  const s = hunt.create();
  hunt.actions.place(s, { x: 500, y: 320 });
  advance(s, 21000, 10, hunt);
  assert.equal(s.phase, 'HUNT');
  assert.equal(s.markers.length, 4);
  assert.equal(s.markers.filter((m) => m.real).length, 1);
});

test('markers are shuffled so the real one is not always index 0', () => {
  let sawNonZero = false;
  for (let i = 0; i < 40 && !sawNonZero; i++) {
    if (place4(hunt.create()).markers.findIndex((m) => m.real) !== 0) sawNonZero = true;
  }
  assert.ok(sawNonZero);
});

test('blue receives only what is in the cone, and never the real flag', () => {
  const s = place4(hunt.create());
  const real = s.markers.find((m) => m.real);
  s.blue.x = real.x - 60; s.blue.y = real.y; s.blue.facing = 0;
  const b = hunt.view(s, 'defender');
  assert.ok(b.markers.length >= 1, 'a marker straight ahead is visible');
  assert.equal(JSON.stringify(b).includes('"real"'), false,
    'the word "real" must not appear anywhere in blue\'s payload');
  for (const m of b.markers) {
    assert.ok(Math.hypot(m.x - s.blue.x, m.y - s.blue.y) <= s.cfg.coneRange);
  }
});

test('red watches the cone live and sees everything', () => {
  const s = place4(hunt.create());
  const r = hunt.view(s, 'attacker');
  assert.equal(r.markers.length, 4);
  assert.equal(r.markers.filter((m) => m.real).length, 1);
  assert.equal(typeof r.blue.facing, 'number');
});

test('a wrong inspection costs 8 seconds and the round continues', () => {
  const s = place4(hunt.create());
  const decoy = s.markers.find((m) => !m.real);
  s.blue.x = decoy.x; s.blue.y = decoy.y;
  hunt.actions.move(s, { x: 0, y: 0 });
  hunt.actions.inspect(s, { down: true });
  const before = s.phaseEndsAt;
  advance(s, 2100, 10, hunt);
  assert.equal(s.wrongInspects, 1);
  assert.ok(before - s.phaseEndsAt >= s.cfg.wrongInspectPenaltyMs);
  assert.equal(s.over, false);
});

test('walking cancels an inspection', () => {
  const s = place4(hunt.create());
  s.blue.x = s.markers[0].x; s.blue.y = s.markers[0].y;
  hunt.actions.inspect(s, { down: true });
  hunt.actions.move(s, { x: 0, y: 0 });
  advance(s, 1500, 10, hunt);
  assert.ok(s.inspect.ms > 0);
  hunt.actions.move(s, { x: 1, y: 0 });
  advance(s, 100, 2, hunt);
  assert.equal(s.inspect.ms, 0);
  assert.equal(s.markers.filter((m) => m.cleared).length, 0);
});

test('finding the real marker wins it for blue', () => {
  const s = place4(hunt.create());
  const real = s.markers.find((m) => m.real);
  s.blue.x = real.x; s.blue.y = real.y;
  hunt.actions.move(s, { x: 0, y: 0 });
  hunt.actions.inspect(s, { down: true });
  advance(s, 2100, 10, hunt);
  assert.equal(s.winner, 'defender');
  assert.equal(s.phase, 'RESOLVE');
  assert.match(hunt.result(s).detail, /found in/);
});

test('surviving the clock wins it for red', () => {
  const s = place4(hunt.create());
  advance(s, 91000, 40, hunt);
  assert.equal(s.winner, 'attacker');
  assert.match(hunt.result(s).detail, /survived/);
});

test('walls stop the walker', () => {
  const s = place4(hunt.create());
  const w = hunt.MAP.walls[0];
  s.blue.x = w.x - 30; s.blue.y = w.y + 50;
  hunt.actions.move(s, { x: 1, y: 0 });
  advance(s, 2000, 40, hunt);
  assert.ok(s.blue.x < w.x, 'blue cannot walk through a wall');
});

test('role permissions', () => {
  assert.equal(hunt.allow('place', 'attacker'), true);
  assert.equal(hunt.allow('place', 'defender'), false);
  assert.equal(hunt.allow('move', 'defender'), true);
  assert.equal(hunt.allow('move', 'attacker'), false);
  assert.equal(hunt.allow('nonsense', 'defender'), false);
});

// =========================================================== breach

section('breach');

test('the maze offers three parallel routes at every layer', () => {
  const byLayer = {};
  for (const s of breach.MAP.slots) (byLayer[s.layer] ||= []).push(s);
  for (const [layer, slots] of Object.entries(byLayer)) {
    assert.equal(slots.length, 3, `layer ${layer} must have 3 lanes`);
  }
  assert.ok(breach.MAP.slots.length > breach.CONFIG.wallCharges,
    'blue must never hold enough walls to seal a layer');
});

test('blue cannot hold more than wallCharges walls at once', () => {
  const s = breach.create();
  const ids = breach.MAP.slots.filter((sl) => sl.layer === 0 || sl.layer === 2).map((sl) => sl.id);
  for (const id of ids) breach.actions.placeWall(s, { slotId: id });
  assert.ok(breach.activeWalls(s).length <= s.cfg.wallCharges);
});

test('cooldown runs from placement, not from expiry', () => {
  const s = breach.create();
  assert.equal(breach.actions.placeWall(s, { slotId: '0-0' }).ok, true);
  assert.equal(breach.actions.placeWall(s, { slotId: '1-0' }).ok, true);
  assert.equal(breach.actions.placeWall(s, { slotId: '2-0' }).ok, false, 'both charges spent');

  // At 3.5s both walls have expired but only 3.5s has passed since placement,
  // so with cooldown-at-placement the charge is still 0.5s away.
  advance(s, 3500, 10, breach);
  assert.equal(breach.activeWalls(s).length, 0, 'walls expired at 3s');
  assert.equal(breach.chargeState(s).filter((c) => c.ready).length, 0,
    'cooldown is measured from placement — see the module header');

  advance(s, 700, 4, breach);
  assert.equal(breach.chargeState(s).filter((c) => c.ready).length, 2, 'ready at 4s');
});

test('a wall may not be dropped on top of red', () => {
  const s = breach.create();
  const slot = breach.MAP.slots[0];
  s.red.x = slot.x + slot.w / 2;
  s.red.y = slot.y + slot.h / 2;
  assert.equal(breach.actions.placeWall(s, { slotId: slot.id }).reason, 'occupied');
});

test('the same chokepoint cannot be re-walled immediately', () => {
  const s = breach.create();
  breach.actions.placeWall(s, { slotId: '0-0' });
  advance(s, 4100, 10, breach);
  assert.equal(breach.actions.placeWall(s, { slotId: '0-0' }).reason, 'slot_cooling');
  assert.equal(breach.actions.placeWall(s, { slotId: '0-1' }).ok, true, 'another gate is fine');
});

test('idling returns red to the endpoint it departed from', () => {
  const s = breach.create();
  s.red.x = 600; s.red.y = 280;
  breach.actions.move(s, { x: 0, y: 0 });
  advance(s, 1600, 16, breach);
  assert.equal(s.respawns, 1);
  assert.equal(s.red.x, breach.MAP.endpoints.A.x, 'back to the start, not to the goal');
});

test('leaning into a wall counts as idling', () => {
  const s = breach.create();
  // Push right into the left border wall.
  s.red.x = 12 + s.cfg.redRadius + 1; s.red.y = 280;
  breach.actions.move(s, { x: -1, y: 0 });
  advance(s, 1700, 17, breach);
  assert.equal(s.respawns, 1, 'holding a direction against an obstacle is not moving');
});

test('reaching the goal flips it without teleporting red', () => {
  const s = breach.create();
  s.red.x = breach.MAP.endpoints.B.x;
  s.red.y = breach.MAP.endpoints.B.y;
  breach.actions.move(s, { x: 0, y: -0.01 });
  breach.tick(s);
  assert.equal(s.breaches, 1);
  assert.equal(s.goal, 'A', 'the goal alternates');
  assert.equal(s.from, 'B');
  assert.ok(Math.abs(s.red.x - breach.MAP.endpoints.B.x) < 20, 'red is not teleported on success');
});

test('hitting the target breach count wins it for red', () => {
  const s = breach.create();
  for (let i = 0; i < s.cfg.breaches; i++) {
    const g = breach.MAP.endpoints[s.goal];
    s.red.x = g.x; s.red.y = g.y;
    breach.tick(s);
  }
  assert.equal(s.breaches, s.cfg.breaches);
  assert.equal(s.winner, 'attacker');
  assert.equal(s.phase, 'RESOLVE');
});

test('running out of clock wins it for blue', () => {
  const s = breach.create();
  breach.actions.move(s, { x: 1, y: 0 });
  advance(s, s.cfg.roundMs + 1000, 30, breach);
  assert.equal(s.winner, 'defender');
  assert.match(breach.result(s).detail, /held at/);
});

test('red is not shown blue cooldowns, blue is not shown red idle', () => {
  const s = breach.create();
  const r = breach.view(s, 'attacker');
  const b = breach.view(s, 'defender');
  assert.equal(r.charges, undefined, 'red planning around the cooldown flattens the guessing game');
  assert.equal(typeof r.idleFrac, 'number');
  assert.equal(b.idleFrac, undefined);
  assert.ok(Array.isArray(b.charges));
});

test('role permissions', () => {
  assert.equal(breach.allow('move', 'attacker'), true);
  assert.equal(breach.allow('move', 'defender'), false);
  assert.equal(breach.allow('placeWall', 'defender'), true);
  assert.equal(breach.allow('placeWall', 'attacker'), false);
  assert.equal(breach.allow('nonsense', 'defender'), false);
});

// =========================================================== contract

section('game contract');

for (const [id, mod] of Object.entries({ swap, breach, hunt })) {
  test(`${id} implements the reducer contract`, () => {
    for (const fn of ['create', 'tick', 'view', 'result', 'allow']) {
      assert.equal(typeof mod[fn], 'function', `${id}.${fn} missing`);
    }
    assert.equal(typeof mod.actions, 'object');
    const s = mod.create();
    assert.ok(mod.view(s, 'attacker'));
    assert.ok(mod.view(s, 'defender'));
    assert.equal(mod.tick(s), false, 'a fresh state does not immediately advance');
  });
}

// =========================================================== report

console.log('');
for (const f of failures) console.log(`  FAIL  ${f}`);
console.log(`\n  ${passed} passed, ${failures.length} failed\n`);
process.exit(failures.length ? 1 : 0);
