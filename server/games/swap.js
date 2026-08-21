'use strict';

/**
 * GAME 2 — "SWAP" (packet tampering)
 *
 * Attacker performs up to MAX_SWAPS *disjoint* swaps on a row of boxes.
 * Defender memorised the row beforehand and must name each swapped pair.
 *
 * WHY DISJOINT SWAPS ARE ENFORCED:
 * If swaps are allowed to share a box (A<->B then B<->C), the resulting
 * permutation no longer decomposes uniquely into 2-cycles, so "which swaps
 * happened" becomes ambiguous and scoring is undefined. Restricting the
 * attacker to disjoint transpositions makes the final permutation a product
 * of independent 2-cycles, which IS uniquely recoverable. This is the single
 * most important rule in the game and it exists for correctness, not balance.
 *
 * Phases: MEMORISE -> TAMPER -> DETECT -> RESOLVE
 */

const CONFIG = {
  boxCount: 6,

  /**
   * Two, not three, because the budget has to stay below boxCount/2.
   *
   * At 6 boxes, three disjoint swaps consume every box on the bus. Blue who
   * finds two pairs then gets the third for free — the two remaining boxes are
   * the only pair left, so the last swap is deducible rather than detected.
   * Keeping the budget under half the board means finding a pair still leaves
   * several candidates and every accusation has to be earned.
   */
  maxSwaps: 2,

  /**
   * Pairs sharing shape+colour, differing only by hex id. THE difficulty dial.
   *
   * Must stay well under boxCount/2: at exactly half, every item on the bus has
   * a twin, the glyphs stop carrying any signal at all, and the round collapses
   * into a pure hex-id memory test. At 6 boxes, 2 leaves two unique glyphs as
   * anchors while still giving red a genuinely near-invisible swap to make.
   */
  confusablePairs: 2,
  memoriseMs: 10000,
  tamperMs: 15000,
  detectMs: 20000,
  wrongGuessPenaltyMs: 4000,
  resolveMs: 6000,
};

/**
 * Chosen for silhouette, not variety. The previous set had square/diamond (the
 * same outline rotated) and circle/hex (indistinguishable once small), so two
 * of the five glyphs were doing no work — blue could not use them as anchors
 * under time pressure, which quietly pushed every round toward the hex ids.
 * These five read apart at a glance and from three feet away.
 *
 * Must stay in sync with drawShape() in public/js/games/swap.js.
 */
const SHAPES = ['circle', 'square', 'triangle', 'cross', 'star'];
const COLORS = ['#ff4d5a', '#4dd2ff', '#ffc247', '#8b5cf6', '#3ddc84'];

// ---------------------------------------------------------------- helpers

function rngInt(n) { return Math.floor(Math.random() * n); }

function hexId() {
  return Array.from({ length: 4 }, () => '0123456789ABCDEF'[rngInt(16)]).join('');
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rngInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Build the payload row. Difficulty lives here: `confusablePairs` items are
 * duplicated in shape+colour so only the hex id distinguishes them. Swapping a
 * confusable pair is near-invisible unless the defender read the ids. Turning
 * this knob down is the fastest way to make the defender's life easier.
 */
function makeItems(cfg) {
  const items = [];
  // A board where every item has a twin has no glyph signal left, so clamp
  // rather than trust the config.
  const pairs = Math.min(cfg.confusablePairs, Math.floor(cfg.boxCount / 2) - 1);
  const combos = shuffle(
    SHAPES.flatMap((s) => COLORS.map((c) => ({ shape: s, color: c })))
  );

  let ci = 0;
  for (let p = 0; p < pairs; p++) {
    const combo = combos[ci++];
    items.push({ ...combo, id: hexId() });
    items.push({ ...combo, id: hexId() });
  }
  while (items.length < cfg.boxCount) {
    const combo = combos[ci++];
    items.push({ ...combo, id: hexId() });
  }
  return shuffle(items).slice(0, cfg.boxCount);
}

// ---------------------------------------------------------------- lifecycle

function create(overrides = {}) {
  const cfg = { ...CONFIG, ...overrides };
  return {
    cfg,
    phase: 'MEMORISE',
    phaseEndsAt: Date.now() + cfg.memoriseMs,
    original: makeItems(cfg),   // ground truth, order the defender memorises
    current: null,              // set when TAMPER begins
    swaps: [],                  // [[i,j], ...] disjoint, attacker's moves
    guesses: [],                // [{ pair:[i,j], correct:bool }]
    found: [],                  // indices into swaps that were caught
    score: { attacker: 0, defender: 0 },
    over: false,
    winner: null,
  };
}

function timeLeft(s) { return Math.max(0, s.phaseEndsAt - Date.now()); }

function enterPhase(s, phase) {
  s.phase = phase;
  const ms = {
    MEMORISE: s.cfg.memoriseMs,
    TAMPER: s.cfg.tamperMs,
    DETECT: s.cfg.detectMs,
    RESOLVE: s.cfg.resolveMs,
  }[phase];
  s.phaseEndsAt = Date.now() + ms;
  if (phase === 'TAMPER') s.current = s.original.slice();
  if (phase === 'RESOLVE') resolve(s);
}

function resolve(s) {
  const caught = new Set(s.found);
  s.score.defender = caught.size;
  s.score.attacker = s.swaps.length - caught.size;
  s.over = true;
  s.winner =
    s.score.defender > s.score.attacker ? 'defender'
    : s.score.attacker > s.score.defender ? 'attacker'
    : 'draw';
}

// ---------------------------------------------------------------- inputs

/**
 * Attacker commits a swap. Rejected if either box is already involved in a
 * previous swap (disjointness invariant) or the swap budget is spent.
 */
function commitSwap(s, { i, j }) {
  if (s.phase !== 'TAMPER') return { ok: false, reason: 'wrong_phase' };
  if (i === j) return { ok: false, reason: 'same_box' };
  if (!inRange(s, i) || !inRange(s, j)) return { ok: false, reason: 'out_of_range' };
  if (s.swaps.length >= s.cfg.maxSwaps) return { ok: false, reason: 'budget_spent' };

  const used = new Set(s.swaps.flat());
  if (used.has(i) || used.has(j)) return { ok: false, reason: 'box_already_swapped' };

  [s.current[i], s.current[j]] = [s.current[j], s.current[i]];
  s.swaps.push([i, j].sort((a, b) => a - b));
  return { ok: true };
}

/**
 * Defender accuses a pair. Correct => that swap is marked found. Wrong => the
 * detect clock is shortened. Note the defender is NEVER told how many swaps
 * exist; that hidden count is what makes a 1-swap round a real bluff.
 */
function accuse(s, { i, j }) {
  if (s.phase !== 'DETECT') return { ok: false, reason: 'wrong_phase' };
  if (i === j) return { ok: false, reason: 'same_box' };
  if (!inRange(s, i) || !inRange(s, j)) return { ok: false, reason: 'out_of_range' };

  const pair = [i, j].sort((a, b) => a - b);
  if (s.guesses.some((g) => g.pair[0] === pair[0] && g.pair[1] === pair[1])) {
    return { ok: false, reason: 'already_guessed' };
  }

  const idx = s.swaps.findIndex((sw) => sw[0] === pair[0] && sw[1] === pair[1]);
  const correct = idx !== -1;
  s.guesses.push({ pair, correct });

  if (correct) {
    if (!s.found.includes(idx)) s.found.push(idx);
    if (s.found.length === s.swaps.length) enterPhase(s, 'RESOLVE');
  } else {
    s.phaseEndsAt -= s.cfg.wrongGuessPenaltyMs;
  }
  return { ok: true, correct };
}

function endTamperEarly(s) {
  if (s.phase !== 'TAMPER') return { ok: false, reason: 'wrong_phase' };
  enterPhase(s, 'DETECT');
  return { ok: true };
}

function inRange(s, i) {
  return Number.isInteger(i) && i >= 0 && i < s.cfg.boxCount;
}

// ---------------------------------------------------------------- tick

/** Advances phases on timeout. Call at ~10Hz. Returns true if phase changed. */
function tick(s) {
  if (s.over || timeLeft(s) > 0) return false;
  if (s.phase === 'MEMORISE') { enterPhase(s, 'TAMPER'); return true; }
  if (s.phase === 'TAMPER') { enterPhase(s, 'DETECT'); return true; }
  if (s.phase === 'DETECT') { enterPhase(s, 'RESOLVE'); return true; }
  return false;
}

// ---------------------------------------------------------------- views

/**
 * SERVER-AUTHORITATIVE VISIBILITY.
 * Each role gets only what it is allowed to see. The defender never receives
 * `swaps` or `original` before RESOLVE — if it were broadcast, anyone with
 * devtools open would win every round.
 */
function view(s, role) {
  const base = {
    phase: s.phase,
    msLeft: timeLeft(s),
    boxCount: s.cfg.boxCount,
    maxSwaps: s.cfg.maxSwaps,
    over: s.over,
  };

  if (s.phase === 'MEMORISE') {
    return { ...base, items: s.original };
  }

  if (s.phase === 'TAMPER') {
    return role === 'attacker'
      ? { ...base, items: s.current, swaps: s.swaps, swapsLeft: s.cfg.maxSwaps - s.swaps.length }
      : { ...base, items: null };   // defender is blind here
  }

  if (s.phase === 'DETECT') {
    return role === 'defender'
      ? { ...base, items: s.current, guesses: s.guesses }
      : { ...base, items: s.current, guesses: s.guesses, swaps: s.swaps };
  }

  // RESOLVE: full disclosure to both.
  return {
    ...base,
    items: s.current,
    original: s.original,
    swaps: s.swaps,
    guesses: s.guesses,
    found: s.found,
    score: s.score,
    winner: s.winner,
  };
}


// ---------------------------------------------------------------- result

/**
 * Normalised round outcome for the match layer.
 * `margin` is in [-1, 1] and positive favours the attacker, so attacker runs
 * are directly comparable to each other across players regardless of how
 * lopsided the role itself is.
 */
function result(s) {
  const undetected = s.swaps.length - s.found.length;
  const caught = s.found.length;
  const margin = s.swaps.length === 0 ? 0
    : (undetected - caught) / s.cfg.maxSwaps;
  return {
    winner: undetected > caught ? 'attacker' : caught > undetected ? 'defender' : 'draw',
    margin: Math.max(-1, Math.min(1, margin)),
    detail: `${s.swaps.length} swap(s), ${caught} caught`,
  };
}

/**
 * Which role may invoke which action. The room layer dispatches generically, so
 * this table is the only place role permissions for this game are stated — and
 * it is enforced server-side, where the client cannot reach it.
 */
function allow(type, role) {
  if (type === 'commitSwap' || type === 'endTamperEarly') return role === 'attacker';
  if (type === 'accuse') return role === 'defender';
  return false;
}

module.exports = {
  id: 'swap',
  name: 'SWAP',
  roles: ['attacker', 'defender'],
  CONFIG,
  SHAPES,
  create,
  tick,
  view,
  result,
  enterPhase,
  allow,
  actions: { commitSwap, accuse, endTamperEarly },
};
