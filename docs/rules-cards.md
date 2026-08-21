# Rules cards

One card per machine, propped where the person in the chair can see it. Five
lines each. If a card needs more than five lines, the game is too complicated
for a showcase and the game is what should change, not the card.

Print at a size readable from three feet away — these get read standing up, by
someone who has been in the chair for four seconds.

---

## RED TERMINAL — tape to the left laptop

```
┌──────────────────────────────────────────────────────┐
│  RED TEAM — YOU ARE THE ATTACKER                     │
├──────────────────────────────────────────────────────┤
│  You pick the game. Blue just has to deal with it.   │
│  Stick moves. A confirms. B cancels.                 │
│  SWAP    swap packets, don't get caught              │
│  BREACH  touch the pulsing end 10x. Never stand still│
│  HUNT    hide yourself among 3 decoys, then sit tight│
└──────────────────────────────────────────────────────┘
```

## BLUE CONSOLE — tape to the right laptop

```
┌──────────────────────────────────────────────────────┐
│  BLUE TEAM — YOU ARE THE DEFENDER                    │
├──────────────────────────────────────────────────────┤
│  Red chooses. You react. Stick moves, A confirms.    │
│  SWAP    name the pairs that moved. Wrong costs 4s   │
│  BREACH  drop walls in the gates. 2 walls, 3s each   │
│  HUNT    sweep with your cone, hold A close to check │
│  You are never told how many. That is the game.      │
└──────────────────────────────────────────────────────┘
```

---

## Operator card — keep this one for yourself

```
start        npm start, then open the two printed URLs
red machine  http://<lan-ip>:3000/?team=red
blue machine http://<lan-ip>:3000/?team=blue
solo         both URLs in two windows on one machine, add &solo=1
stuck round  red presses B to abort back to the menu
reset score  red: menu -> "reset scoreboard" row
lid closed   just reopen the page; the chair is reclaimed automatically
no link      wifi client isolation. Ethernet cable, or phone hotspot, or solo
```
