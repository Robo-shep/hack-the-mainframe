'use strict';

const { ALL_IDS, get, meta } = require('./games/index.js');

const TICK_HZ = 10;

/**
 * MATCH STRUCTURE
 *
 * Each player attacks every registered game exactly once. The attacker for a
 * round also *picks* which of their remaining games to run, so initiative sits
 * with red — thematically correct, and a real sequencing decision because a
 * game is spent once you have attacked it.
 *
 * WHY EVERY PLAYER ATTACKS EVERY GAME:
 * The attacker is deliberately favoured. That is fine as long as both players
 * face identical conditions, because the role advantage then cancels in the
 * total. What does NOT cancel is variance, so rounds also carry a *margin* —
 * an attacker run is only ever compared against the other player's attacker
 * run on the same game, which drops role imbalance out of the ranking.
 *
 * Phases: LOBBY -> PICK -> PLAY -> (PICK | OVER)
 */
class Room {
  constructor(code, io) {
    this.code = code;
    this.io = io;
    this.players = [];            // [{ id, name, role }]
    this.phase = 'LOBBY';
    this.pickerIdx = 0;

    this.attacked = {};           // socketId -> Set<gameId>
    this.points = {};             // round wins
    this.margin = {};             // cumulative margin as attacker (tiebreak)
    this.log = [];

    this.gameId = null;
    this.game = null;
    this.state = null;
    this.timer = null;
  }

  get full() { return this.players.length >= 2; }
  get picker() { return this.players[this.pickerIdx]; }

  add(socket, name) {
    if (this.full) return false;
    this.players.push({ id: socket.id, name: name || `OPERATOR_${this.players.length + 1}` });
    this.attacked[socket.id] = new Set();
    this.points[socket.id] = 0;
    this.margin[socket.id] = 0;
    socket.join(this.code);
    return true;
  }

  remove(socketId) {
    this.players = this.players.filter((p) => p.id !== socketId);
    this.stop();
    this.phase = 'LOBBY';
  }

  remaining(socketId) {
    return ALL_IDS.filter((id) => !this.attacked[socketId]?.has(id));
  }

  // ------------------------------------------------------------ match flow

  startMatch() {
    if (!this.full) return;
    this.pickerIdx = Math.random() < 0.5 ? 0 : 1;
    this.toPick();
  }

  toPick() {
    this.stop();
    this.state = null;
    this.game = null;
    this.gameId = null;

    if (this.remaining(this.picker.id).length === 0) {
      const otherIdx = 1 - this.pickerIdx;
      if (this.remaining(this.players[otherIdx].id).length > 0) {
        this.pickerIdx = otherIdx;
      } else {
        return this.finish();
      }
    }

    this.phase = 'PICK';
    this.broadcast();
  }

  pick(socketId, gameId) {
    if (this.phase !== 'PICK') return;
    if (socketId !== this.picker.id) return;
    if (!this.remaining(socketId).includes(gameId)) return;

    this.gameId = gameId;
    this.game = get(gameId);
    this.attacked[socketId].add(gameId);

    this.players[this.pickerIdx].role = 'attacker';
    this.players[1 - this.pickerIdx].role = 'defender';

    this.state = this.game.create();
    this.phase = 'PLAY';
    this.broadcast();

    this.stop();
    this.timer = setInterval(() => this.tick(), 1000 / TICK_HZ);
  }

  tick() {
    if (!this.state) return;
    this.game.tick(this.state);
    this.broadcast();

    if (this.state.over && !this.state._banked) {
      this.state._banked = true;
      this.bank();
      setTimeout(() => this.advance(), this.state.cfg.resolveMs);
    }
  }

  bank() {
    const r = this.game.result(this.state);
    const atk = this.players[this.pickerIdx];
    const def = this.players[1 - this.pickerIdx];

    if (r.winner === 'attacker') this.points[atk.id] += 1;
    else if (r.winner === 'defender') this.points[def.id] += 1;

    // Margin is banked against the attacker only. That is what makes two
    // attacker runs on the same game directly comparable.
    this.margin[atk.id] += r.margin;

    this.log.push({
      gameId: this.gameId,
      attacker: atk.name,
      winner: r.winner,
      margin: Number(r.margin.toFixed(2)),
      detail: r.detail,
    });
  }

  advance() {
    this.pickerIdx = 1 - this.pickerIdx;
    const anyLeft = this.players.some((p) => this.remaining(p.id).length > 0);
    if (!anyLeft) return this.finish();
    this.toPick();
  }

  finish() {
    this.stop();
    this.phase = 'OVER';
    const table = this.players.map((p) => ({
      name: p.name,
      points: this.points[p.id],
      margin: Number(this.margin[p.id].toFixed(2)),
    }));

    const sorted = [...table].sort((a, b) => b.points - a.points || b.margin - a.margin);
    const tied = sorted.length === 2 &&
      sorted[0].points === sorted[1].points &&
      sorted[0].margin === sorted[1].margin;

    this.io.to(this.code).emit('match:over', {
      table,
      winner: tied ? null : sorted[0].name,
      log: this.log,
    });
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // ------------------------------------------------------------ transport

  /** Per-socket emit. Never broadcast raw state — visibility is per role. */
  broadcast() {
    for (const p of this.players) {
      const payload = {
        phase: this.phase,
        code: this.code,
        you: p.name,
        opponent: this.players.find((q) => q.id !== p.id)?.name ?? '—',
        points: this.points[p.id],
        margin: Number((this.margin[p.id] ?? 0).toFixed(2)),
        roundNo: this.log.length + 1,
        totalRounds: ALL_IDS.length * 2,
        log: this.log,
      };

      if (this.phase === 'PICK') {
        payload.isPicker = p.id === this.picker.id;
        payload.pickerName = this.picker.name;
        payload.options = this.remaining(this.picker.id).map(meta);
      }

      if (this.phase === 'PLAY' && this.state) {
        payload.gameId = this.gameId;
        payload.role = p.role;
        payload.view = this.game.view(this.state, p.role);
      }

      this.io.to(p.id).emit('state', payload);
    }
  }

  action(socketId, type, payload) {
    const p = this.players.find((q) => q.id === socketId);
    if (!p) return;

    if (type === 'pick') return this.pick(socketId, payload.gameId);
    if (!this.state) return;

    const a = this.game.actions;
    if (type === 'swap' && p.role === 'attacker') a.commitSwap(this.state, payload.i, payload.j);
    if (type === 'accuse' && p.role === 'defender') a.accuse(this.state, payload.i, payload.j);
    if (type === 'done' && p.role === 'attacker') a.endTamperEarly(this.state);

    this.broadcast();
  }
}

const rooms = new Map();

function makeCode() {
  let c;
  do {
    c = Array.from({ length: 4 }, () =>
      'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 32)]).join('');
  } while (rooms.has(c));
  return c;
}

module.exports = { Room, rooms, makeCode };
