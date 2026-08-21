'use strict';

/**
 * Thin socket wrapper. Clients send intent, never state.
 *
 * The terminal declares its identity in the handshake query rather than through
 * a join message, so a reconnect re-seats itself with no round trip and no UI —
 * a closed laptop lid reopens straight back into whatever is happening.
 */
export class Net {
  constructor() {
    this.team = (new URLSearchParams(location.search).get('team') || '').toLowerCase();
    this.sock = io({ query: { team: this.team } });
    this.handlers = {};

    for (const ev of ['state', 'round', 'no-team', 'evicted', 'connect', 'disconnect']) {
      this.sock.on(ev, (d) => this.handlers[ev]?.(d));
    }
  }

  on(ev, fn) { this.handlers[ev] = fn; return this; }
  send(type, payload) { this.sock.emit('action', { type, payload }); }
}
