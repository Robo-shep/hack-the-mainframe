'use strict';

/**
 * GAME REGISTRY.
 *
 * Adding a game is one entry here. The match layer, pick screen, and scoring
 * pick it up automatically — nothing else changes.
 *
 * Every game module must export:
 *   create(cfg)        -> state
 *   tick(state)        -> bool (phase changed)
 *   view(state, role)  -> role-filtered payload
 *   actions            -> { ... }
 *   result(state)      -> { winner, margin }   margin in [-1,1], + favours attacker
 */

const swap = require('./swap.js');
const breach = require('./breach.js');
const hunt = require('./hunt.js');

const REGISTRY = {
  swap: {
    mod: swap,
    label: 'swap',
    tagline: 'packet bus tampering',
  },
  breach: {
    mod: breach,
    label: 'breach',
    tagline: 'perimeter penetration',
  },
  hunt: {
    mod: hunt,
    label: 'hunt',
    tagline: 'passive evasion',
  },
};

const ALL_IDS = Object.keys(REGISTRY);

function get(id) { return REGISTRY[id]?.mod ?? null; }
function meta(id) {
  const e = REGISTRY[id];
  return e ? { id, label: e.label, tagline: e.tagline } : null;
}

module.exports = { REGISTRY, ALL_IDS, get, meta };
