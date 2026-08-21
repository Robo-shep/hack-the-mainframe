# HACK THE MAINFRAME

Two-machine asymmetric red team / blue team games over a LAN, built as an
exhibition piece for a club showcase. One laptop is permanently the **red
terminal**, the other permanently the **blue console**, and spectators rotate
through the two chairs.

This is a display, not a tournament: no matchmaking, no ranking, no role
swapping, no match length. Red picks a game, the round runs, the scoreboard
ticks up, both screens return to the menu ready for the next pair of people.

## Run it

```bash
npm install
npm start
```

The server prints both URLs on startup. Set the two machines up once and leave
them alone:

```
red terminal : http://<lan-ip>:3000/?team=red
blue console : http://<lan-ip>:3000/?team=blue
```

There are no room codes and no join flow. A terminal declares which chair it is
in the socket handshake, so a machine that drops off re-seats itself with no UI
and no round trip — close the lid, open it again, and it lands back in whatever
is currently happening.

**Solo fallback.** Open both URLs in two windows on one machine. That is the
whole of it — the room is a singleton keyed only by team, so no server-side
solo path exists or is needed. Add `&solo=1` to light a badge so you can tell
the one-machine fallback from a two-machine setup with a dead link.

**Venue failure mode.** Campus wifi usually has AP/client isolation, which
blocks machine-to-machine traffic silently and looks exactly like a peer that
has not connected yet. Test on the actual showcase network beforehand.
Fallbacks in order: ethernet cable, phone hotspot, solo mode.

Rules cards to print and tape to each machine are in [`docs/rules-cards.md`](docs/rules-cards.md).

## Controls

One stick and two buttons. Every game is designed to that budget so a gamepad
never needs remapping.

| | Gamepad | Keyboard |
|---|---|---|
| Move / cursor | Left stick, D-pad | Arrows, WASD |
| Confirm | A | Space, Enter |
| Cancel | B | Escape |

Browsers do not report a gamepad until a button is pressed with the page
focused. That is why entry screens say "press A". Not a bug you can code around.

Red's CANCEL aborts a round back to the menu, but the active game gets first
refusal on the button — clearing a selection inside SWAP does not drop you out
of the round.

## Round flow

```
WAITING -> MENU -> PLAY -> RESULT -> MENU
```

All three games are always available; nothing is ever "spent", and the same
game can be played ten times in a row. Red picks — the attacker chooses the
vector. Blue sees the same menu as a threat monitor and cannot pick. The
scoreboard accumulates until red clears it from the menu.

A disconnect does **not** end a live round. A round that finishes badly is
recoverable in twenty seconds; a frozen screen needs a human with a keyboard,
and at a showcase that is the expensive failure.

## The three games

### SWAP — packet bus tampering

Six boxes on a bus, each with a glyph and a 4-character hex id.

| Phase | | Red | Blue |
|---|---|---|---|
| MEMORISE | 10s | the bus | the bus |
| TAMPER | 15s | editable | locked out |
| DETECT | 20s | watches | accuses pairs |
| RESOLVE | 6s | everything | everything |

**Swaps must be disjoint.** A box moves at most once per round. This is
correctness, not balance: overlapping swaps (A↔B then B↔C) produce a
permutation that does not decompose uniquely into 2-cycles, so "which swaps
happened" has no single answer and cannot be scored.

**Blue is never told how many swaps happened.** The hidden count is what makes
a one-swap round a genuine bluff — blue can burn the whole 20-second window
hunting for three changes that were never made.

Difficulty dial: `confusablePairs`, pairs sharing shape and colour that differ
only by hex id. Lower it if blue never wins.

Two constraints tie to `boxCount` and are enforced in code: `confusablePairs`
must stay under half the board, or every glyph has a twin and the round becomes
a pure hex-id memory test; and `maxSwaps` must too, or blue who finds all but
one swap gets the last one by deduction — the only remaining boxes must be the
pair.

### BREACH — perimeter penetration

Red runs a looping maze and must reach the alternating goal 10 times inside the
round. Blue places walls to force detours.

**Red cannot stand still.** Idling 1.5s returns red to the endpoint it departed
from, measured on ground actually covered — leaning into a wall is exactly the
behaviour the rule exists to punish. Without it red simply waits every wall out
and blue has no game.

**Blue's cooldown runs from placement, not expiry.** 3s alive on a 4s cycle is
75% uptime and ~1.5 walls on the field. Cooldown-at-expiry would be a 7s cycle
at 43% uptime, meaning blue essentially never has two walls up at once. Only the
first version makes "which of these two routes do I close" a real decision.

**The maze cannot be sealed.** Three parallel lanes at every layer against
blue's two walls, verified exhaustively over all 105 wall pairs by
`npm run balance`. A total seal is an unwinnable state red did nothing to
deserve.

### HUNT — passive evasion

Red places itself plus 3 decoys, then cannot move. Blue sweeps with a vision
cone and must identify the real one in 90s. Inspecting takes a 2-second hold,
stationary, at close range; a wrong call costs 8 seconds.

**The decoys are load-bearing.** A stationary hider with no decoys is a solved
problem: red makes one decision and spectates, and blue's optimal play is a
fixed sweep route, so the round becomes a stopwatch against a constant. Decoys
make placement a real decision and turn blue's job into managing a time budget
against false positives.

They also delete the hardest rendering problem here. A naive FOV game needs 2D
visibility polygons with wall occlusion; with decoys, concealment comes from
*ambiguity* rather than line of sight, so a plain unoccluded cone is correct.
Walls block movement only.

Red watches blue's cone live. It grants no agency — it turns 90 seconds of
nothing into 90 seconds of tension.

## Tuning

Every number lives in a `CONFIG` object at the top of its game module. These are
starting values. Playtest with two people who are not you, and if either side
sits above ~65%, move one knob and run it again.

BREACH is the exception: tune it by measurement, not by eye.

```bash
npm run balance           # unopposed run time, seal invariant, a simulated round
npm run balance -- sweep  # parameter sweep
```

The harness pathfinds the maze and plays out whole rounds with both sides
playing optimally, so read its result as blue's ceiling and red's floor. On the
shipped map: 6.06s unopposed run, zero seals, optimal blue buys 2.41s per run.

`roundMs` is 105s rather than the 120s the design started from. That 120 assumed
blue could buy ~6s of delay per run; measurement puts the real figure near 2.4s,
and the only mazes where blue buys 6s are ones that also let blue pump red back
and forth indefinitely. If playtesting still shows red dominating, this is the
first knob to move.

## Tests

```bash
npm test
```

39 assertions across the room layer and all three games, no browser. Every game
is a pure reducer — no sockets, no DOM, no internal timers — which is what makes
the whole ruleset testable in plain Node in under a second.

## Architecture

```
server/index.js          express + socket.io, seats terminals by ?team=
server/rooms.js          phases, scoreboard, reconnect, generic action dispatch
server/games/*.js        pure reducers, one per game
public/css/base.css      structure only — names no colour and no font
public/css/red.css       hostile shell
public/css/blue.css      SOC dashboard
public/js/input.js       gamepad + keyboard -> identical intents (shared)
public/js/theme.js       reads the palette back out of the CSS tokens
public/js/games/*.js     canvas renderers
scripts/test.js          npm test
scripts/breach-balance.js  npm run balance
```

**Server-authoritative visibility.** Every game exports `view(state, role)` and
clients receive only what their role may see. Blue never receives SWAP's swap
list before RESOLVE, and in HUNT blue receives only the markers inside its cone,
stripped of which one is real. This is not anti-cheat theatre: at a public
showcase, somebody will open devtools.

**Clients send intent, never state.** `socket.emit('action', {type, payload})`.
A client asserting "I reached the goal" is ignored. Both continuous games send a
direction and let the server integrate the position.

**Static and dynamic are separate messages.** Map geometry and tuning constants
go out once per round as a `round` event; only what actually moves rides the
tick. This matters more than it sounds: BREACH was sending the immutable maze
30 times a second, 88% of a 115 KB/s stream, which a congested link buffers into
visible freeze-and-jump. It is now ~14 KB/s. Steering intents also no longer
trigger a broadcast — the next tick carries them anyway.

**Rendering eases, it does not predict.** `smooth.js` moves the drawn position
toward the server's rather than snapping to it, so a slow packet rate degrades
into a slightly stale picture instead of a lurching one. There is no
extrapolation, no local simulation and nothing to roll back; the client still
never decides anything. Teleports beyond a threshold snap rather than glide, so
a respawn is never drawn travelling through a wall.

**Two design systems, one DOM.** `data-team` on the document root drives
everything through CSS custom properties. Team-specific elements exist in both
trees and are hidden by CSS; no JS branches on team to decide what to render.
Canvas games read the same tokens through `theme.js`, so a game never carries a
private copy of the palette. If you find yourself writing team-specific
*logic*, you have taken a wrong turn.

**Adding a game** is one file in `server/games/` exporting
`{ create, tick, view, result, allow, actions }`, one renderer in
`public/js/games/`, and one line in each registry. The room layer dispatches
actions generically and enforces `allow(type, role)` server-side.
