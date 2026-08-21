'use strict';

/** Thin socket wrapper. Clients send intent, never state. */
export class Net {
  constructor() {
    this.sock = io();
    this.handlers = {};
    for (const ev of ['lobby', 'state', 'match:over']) {
      this.sock.on(ev, (d) => this.handlers[ev]?.(d));
    }
  }
  on(ev, fn) { this.handlers[ev] = fn; return this; }
  create(name) { return this._ask('room:create', { name }); }
  join(code, name) { return this._ask('room:join', { code, name }); }
  start() { this.sock.emit('room:start'); }
  send(type, payload) { this.sock.emit('action', { type, payload }); }
  _ask(ev, data) {
    return new Promise((res) => this.sock.emit(ev, data, res));
  }
}
