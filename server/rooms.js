'use strict';

const { ALL_IDS, get, meta } = require('./games/index.js');

const DEFAULT_TICK_HZ = 10;
const RESULT_HOLD_MS = 6000;

/**
 * ROLE-LOCKED TERMINALS.
 *
 * This is an exhibition piece, not a tournament. One laptop is permanently the
 * red terminal, the other is permanently blue, and spectators rotate through
 * the chairs. That removes every fairness problem the old match layer existed
 * to solve: no alternating roles, no per-player game budgets, no margin
 * tiebreak. Red attacks, blue defends, the scoreboard accumulates until
 * somebody clears it.
 *
 * Game modules still speak attacker/defender so they stay generic and
 * standalone-testable. Terminal identity is a room-layer concern only.
 *
 * Phases: WAITING -> MENU -> PLAY -> RESULT -> MENU
 */
const ROLE = { red: 'attacker', blue: 'defender' };
const TEAMS = ['red', 'blue'];

class Room {
  constructor(io) {
    this.io = io;
    this.sockets = { red: null, blue: null };
    this.phase = 'WAITING';

    this.score = { red: 0, blue: 0 };
    this.rounds = 0;
    this.log = [];

    this.gameId = null;
    this.game = null;
    this.state = null;
    this.result = null;

    this.tickTimer = null;
    this.resultTimer = null;
  }

  get ready() { return TEAMS.every((t) => this.sockets[t]); }

  teamOf(socketId) {
    return TEAMS.find((t) => this.sockets[t] === socketId) ?? null;
  }

  // ------------------------------------------------------------ occupancy

  /**
   * Claiming a terminal always succeeds and always evicts whoever held it.
   *
   * Reconnect is the common case here — a closed laptop lid fires `disconnect`
   * late or not at all, so a returning client would otherwise find its own
   * stale socket squatting the slot and be locked out of its own machine. At a
   * public showcase, "last claim wins" is the only rule that cannot strand a
   * terminal.
   */
  seat(socket, team) {
    if (!TEAMS.includes(team)) return false;

    const prev = this.sockets[team];
    if (prev && prev !== socket.id) {
      this.io.to(prev).emit('evicted');
    }
    this.sockets[team] = socket.id;

    // A rejoin drops the client straight into whatever is already happening —
    // mid-round included. Nothing about the running game is disturbed.
    if (this.phase === 'WAITING' && this.ready) this.phase = 'MENU';
    // A client rejoining mid-round missed the round's static payload, so it has
    // to be replayed before the first state packet or the renderer has no map.
    if (this.phase === 'PLAY') this.sendStatic(team);
    this.broadcast();
    return true;
  }

  release(socketId) {
    const team = this.teamOf(socketId);
    if (!team) return;
    this.sockets[team] = null;

    // Deliberately does NOT stop a running round. A round that finishes badly
    // is recoverable; a frozen screen needs a human with a keyboard.
    if (this.phase === 'MENU') this.phase = 'WAITING';
    this.broadcast();
  }

  // ------------------------------------------------------------ round flow

  pick(socketId, gameId) {
    if (this.phase !== 'MENU') return;
    if (this.teamOf(socketId) !== 'red') return;   // the attacker chooses the vector
    if (!ALL_IDS.includes(gameId)) return;

    const mod = get(gameId);
    if (!mod) return;

    this.gameId = gameId;
    this.game = mod;
    this.state = mod.create();
    this.result = null;
    this.phase = 'PLAY';
    this.sendStatic();
    this.broadcast();

    const hz = mod.tickHz || DEFAULT_TICK_HZ;
    this.stopTimers();
    this.tickTimer = setInterval(() => this.tick(), 1000 / hz);
  }

  /**
   * Map geometry and tuning constants, sent once per round instead of on every
   * tick. For BREACH that was 88% of a 30Hz packet — ~115 KB/s of immutable
   * rectangles, which a congested link buffers into visible stutter.
   */
  sendStatic(only = null) {
    if (!this.game?.staticView) return;
    for (const team of TEAMS) {
      if (only && team !== only) continue;
      const id = this.sockets[team];
      if (!id) continue;
      this.io.to(id).emit('round', {
        gameId: this.gameId,
        static: this.game.staticView(this.state, ROLE[team]),
      });
    }
  }

  tick() {
    if (!this.state) return;
    this.game.tick(this.state);
    this.broadcast();

    if (this.state.over && this.phase === 'PLAY') this.toResult();
  }

  toResult() {
    this.stopTimers();
    this.phase = 'RESULT';
    this.result = this.game.result(this.state);
    this.rounds += 1;

    if (this.result.winner === 'attacker') this.score.red += 1;
    else if (this.result.winner === 'defender') this.score.blue += 1;

    this.log.unshift({
      round: this.rounds,
      gameId: this.gameId,
      winner: this.result.winner === 'attacker' ? 'red'
            : this.result.winner === 'defender' ? 'blue' : 'draw',
      detail: this.result.detail,
    });
    this.log = this.log.slice(0, 12);

    this.broadcast();

    // A game that ends by entering its own reveal phase already carries the
    // right hold time; anything else falls back to the room default.
    const hold = this.state.cfg?.resolveMs ?? RESULT_HOLD_MS;
    this.resultTimer = setTimeout(() => this.toMenu(), hold);
  }

  /** The universal escape hatch. Every screen must be able to reach this. */
  toMenu() {
    this.stopTimers();
    this.gameId = null;
    this.game = null;
    this.state = null;
    this.result = null;
    this.phase = this.ready ? 'MENU' : 'WAITING';
    this.broadcast();
  }

  resetScore(socketId) {
    if (this.teamOf(socketId) !== 'red') return;
    this.score = { red: 0, blue: 0 };
    this.rounds = 0;
    this.log = [];
    this.broadcast();
  }

  stopTimers() {
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.resultTimer) clearTimeout(this.resultTimer);
    this.tickTimer = null;
    this.resultTimer = null;
  }

  // ------------------------------------------------------------ transport

  /**
   * Per-socket emit. Never broadcast raw state — visibility is per role, and at
   * a public showcase somebody will open devtools.
   */
  broadcast() {
    for (const team of TEAMS) {
      const id = this.sockets[team];
      if (!id) continue;

      const payload = {
        phase: this.phase,
        team,
        role: ROLE[team],
        link: { red: !!this.sockets.red, blue: !!this.sockets.blue },
        score: this.score,
        rounds: this.rounds,
      };

      // The round log and the vector list are only ever read by the menu and
      // result screens. During PLAY they are a kilobyte of unchanging text
      // riding along at the game's tick rate, which is exactly the traffic that
      // makes a weak link stutter.
      if (this.phase !== 'PLAY') {
        payload.log = this.log;
        payload.games = ALL_IDS.map(meta);
      }

      if (this.state) {
        payload.gameId = this.gameId;
        payload.view = this.game.view(this.state, ROLE[team]);
      }
      if (this.phase === 'RESULT') payload.result = this.result;

      this.io.to(id).emit('state', payload);
    }
  }

  // ------------------------------------------------------------ intent

  /** Clients send intent, never state. Everything is validated here. */
  action(socketId, type, payload = {}) {
    const team = this.teamOf(socketId);
    if (!team) return;
    const role = ROLE[team];

    if (type === 'pick') return this.pick(socketId, payload.gameId);
    if (type === 'reset') return this.resetScore(socketId);

    // Red can bail out of a live round, and either side can skip the result
    // hold. A queue of people waiting is the reason both of these exist.
    if (type === 'abort' && team === 'red' && this.phase === 'PLAY') return this.toMenu();
    if (type === 'continue' && this.phase === 'RESULT') return this.toMenu();

    if (this.phase !== 'PLAY' || !this.state) return;

    const handler = this.game.actions[type];
    if (!handler) return;
    if (!this.game.allow(type, role)) return;

    handler(this.state, payload, role);

    // Steering only sets an intent that the next tick reads. Broadcasting on
    // each one multiplies outbound traffic by the player's input rate while
    // carrying no information the tick would not carry anyway.
    if (!this.game.intentOnly?.includes(type)) this.broadcast();
  }
}

module.exports = { Room, ROLE, TEAMS };
