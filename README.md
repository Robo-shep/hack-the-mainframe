# HACK THE MAINFRAME

Two-machine, one-server asymmetric games. Red team attacks, blue team defends.

## Run it

```bash
npm install
npm start
```

The server prints its LAN address on startup. Machine 1 opens `localhost:3000`,
machine 2 opens the printed LAN address. One player creates a room, the other
joins with the 4-character code.

**Venue failure mode:** campus wifi often has AP/client isolation, which blocks
machine-to-machine traffic silently. Test on the actual showcase network the day
before. Fallbacks, in order: ethernet cable between the two machines, phone
hotspot, or both browser windows on one machine.

## Controls

One stick and two buttons. Every game in this project is designed to that budget
so a gamepad never needs remapping.

| | Gamepad | Keyboard |
|---|---|---|
| Move cursor | Left stick / D-pad | Arrows or WASD |
| Confirm | A | Space / Enter |
| Cancel | B | Escape |

Browsers do not report a gamepad until a button is pressed with the page
focused. That is why the lobby says "press A". Not a bug you can code around.


## Match structure

Each player attacks every registered game exactly once. The attacker for a round
also **picks** which of their remaining games to run — initiative sits with red,
and because a game is spent once you have attacked it, the pick order is a real
sequencing decision rather than "always play your best game."

With all three games built: 6 rounds, alternating picker. With only SWAP
registered: 2 rounds. The match layer adapts to whatever is in
`server/games/index.js`.

### Why red is allowed to be overpowered

Red is deliberately favoured — that matches how attack/defence actually works,
and it costs nothing here, because **both players attack every game.** Any
advantage that applies equally to both sides cancels in the match total. This is
the same reason Counter-Strike is competitive despite a lopsided T/CT split:
both teams play both sides on the same map.

What does *not* cancel is variance. If red wins 85% of rounds regardless of
skill, a short match resolves to whoever drew the better chair. So every round
also produces a **margin** in [-1, 1], banked against the attacker only. An
attacker run is compared to the other player's attacker run on the same game,
which removes role imbalance from the ranking entirely. Points decide the match;
cumulative attack margin breaks ties.

**Consequence for game design:** the two halves must be condition-matched. Use
the same maze for both BREACH rounds and the same map for both HUNT rounds. SWAP
is the exception — it draws a fresh board each round with identical generator
parameters, because reusing the exact board would give the round-2 defender
extra exposure (they saw it as attacker in round 1).

## Game 1 of 3 — SWAP

Red moves packets on a bus. Blue memorised the bus and has to name which moved.

- **MEMORISE (10s)** — both see the bus: position, glyph, hex id
- **TAMPER (15s)** — red commits up to 3 swaps, blue's screen is locked
- **DETECT (20s)** — blue names pairs; a wrong accusation costs 4 seconds
- **RESOLVE** — red scores per undetected swap, blue per caught swap


### Two rules that carry the design

**Swaps must be disjoint.** A box can only be moved once per round. This is a
correctness requirement, not a balance choice: overlapping swaps (A↔B then B↔C)
produce a permutation that does not decompose uniquely into 2-cycles, so "which
swaps happened" becomes ambiguous and unscoreable. Disjoint transpositions are
uniquely recoverable.

**Blue is never told how many swaps happened.** The hidden count is what makes a
single-swap round a real bluff — blue can burn the whole 20-second window
hunting for three changes that were never made.

## Tuning

Everything lives in `CONFIG` at the top of `server/games/swap.js`.

| Knob | Effect |
|---|---|
| `confusablePairs` | Pairs sharing shape+colour, differing only by hex id. **The main difficulty dial.** Lower it if blue never wins. |
| `memoriseMs` | Raise if the memorise phase feels unfair; lower if blue wins every round |
| `detectMs` | Blue's search budget |
| `wrongGuessPenaltyMs` | How punishing a bad accusation is |
| `maxSwaps` | Red's budget |

Tune by playtesting with two people who are not you. Watch the win rate; if
either side sits above ~65%, move one knob and run it again.

## Architecture

```
server/games/swap.js     pure reducer — no sockets, no DOM, testable in node
server/rooms.js          pairs players, alternates roles, owns the 10Hz tick
server/index.js          express + socket.io, prints LAN IPs
public/js/input.js       gamepad + keyboard → identical intents (shared)
public/js/games/swap.js  canvas renderer
```

**Server-authoritative visibility.** `view(state, role)` filters state per
player. Blue's client never receives the swap list before RESOLVE. If full state
were broadcast, anyone with devtools open would win every round — that matters
more in the hide-and-seek game (hider position) than it does here, but the
pattern is set once and reused.

Adding the other two games means writing one file in `server/games/` that
exports `{ create, tick, view, actions }`, plus one renderer in
`public/js/games/`. Nothing else changes.
