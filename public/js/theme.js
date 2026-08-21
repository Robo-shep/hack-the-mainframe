'use strict';

/**
 * ONE SOURCE OF TRUTH FOR COLOUR.
 *
 * The canvas games cannot read CSS, so without this they would each carry a
 * private copy of the palette and drift out of sync with the chrome around
 * them the first time a token changed. Instead the tokens stay in CSS and are
 * read back out once at boot.
 *
 * Read once, not per frame: getComputedStyle forces style resolution, and the
 * team never changes for the life of the page.
 */
const KEYS = ['bg', 'bg-2', 'ink', 'mute', 'dim', 'line', 'accent', 'accent-2', 'warn', 'ok', 'alert'];

function read() {
  const cs = getComputedStyle(document.documentElement);
  const out = {};
  for (const k of KEYS) {
    out[k.replace('-', '')] = cs.getPropertyValue('--' + k).trim();
  }
  out.team = document.documentElement.dataset.team;
  out.mono = cs.getPropertyValue('--font-mono').trim();
  out.sans = cs.getPropertyValue('--font').trim();
  return out;
}

export const palette = read();

/** Canvas font shorthand in the current team's type system. */
export function font(weight, size, mono = true) {
  return `${weight} ${size}px ${mono ? palette.mono : palette.sans}`;
}
