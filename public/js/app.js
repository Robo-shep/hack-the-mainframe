'use strict';

import { Net } from './net.js';
import { Input } from './input.js';
import { SwapView } from './games/swap.js';

const $ = (s) => document.querySelector(s);
const net = new Net();
const input = new Input();

/** Renderer registry — mirrors server/games/index.js */
const VIEWS = {
  swap: () => new SwapView($('#stage'), net),
};

const SCREENS = ['noteam', 'waiting', 'menu', 'game', 'result'];

let screen = 'noteam';
let view = null;
let last = null;          // most recent server payload
let cursor = 0;
let rows = [];            // menu rows: [{ kind, id, label, tagline }]

// ------------------------------------------------------------------ screens

function show(name) {
  if (screen === name) return;
  screen = name;
  for (const id of SCREENS) $('#' + id).hidden = id !== name;
}

net.on('no-team', () => show('noteam'));

net.on('evicted', () => {
  // Another window claimed this chair. Say so rather than silently going dead.
  $('#waiting-sub').textContent = 'this terminal was taken over by another window';
  show('waiting');
});

net.on('disconnect', () => { $('#link-status').textContent = 'LINK LOST'; });
net.on('connect', () => { $('#link-status').textContent = 'LINK OK'; });

net.on('state', (s) => {
  last = s;
  renderLink(s);

  if (s.phase === 'WAITING') {
    $('#waiting-sub').textContent = s.link[other(s.team)]
      ? 'peer connected — standing by'
      : `waiting for the ${other(s.team)} terminal to connect`;
    show('waiting');
    return;
  }

  if (s.phase === 'MENU') { show('menu'); renderMenu(s); return; }

  if (s.phase === 'PLAY') {
    show('game');
    if (!view || view.gameId !== s.gameId) {
      view = VIEWS[s.gameId]();
      view.gameId = s.gameId;
    }
    view.setState(s);
    return;
  }

  if (s.phase === 'RESULT') { show('result'); renderResult(s); }
});

function other(team) { return team === 'red' ? 'blue' : 'red'; }

function renderLink(s) {
  const peer = other(s.team);
  $('#link-status').textContent = s.link[peer] ? 'LINK OK' : `${peer.toUpperCase()} OFFLINE`;
}

// ------------------------------------------------------------------ menu

function renderMenu(s) {
  const isRed = s.team === 'red';

  rows = (s.games || []).map((g) => ({ kind: 'game', ...g }));
  // The reset control lives in the same cursor list so the whole terminal stays
  // operable from one stick and two buttons, with no reserved key to remember.
  if (isRed) rows.push({ kind: 'reset', id: 'reset', label: 'RESET SCOREBOARD', tagline: 'clear the running totals' });
  if (cursor >= rows.length) cursor = 0;

  $('#menu-title').textContent = isRed ? 'CHOOSE YOUR VECTOR' : 'THREAT MONITOR';
  $('#menu-sub').textContent = isRed
    ? 'CONFIRM to run the selected vector'
    : 'all subsystems nominal — awaiting intrusion';

  $('#score-strip').textContent =
    `ROUNDS ${s.rounds}   RED ${s.score.red}   BLUE ${s.score.blue}`;

  const list = $('#menu-list');
  list.classList.toggle('locked', !isRed);
  list.innerHTML = rows
    .map((o, i) => `<div class="pick" data-kind="${o.kind}" data-i="${i}" data-cursor="${isRed && i === cursor ? 1 : 0}">
        <b>${o.label}</b><span>${o.tagline}</span></div>`)
    .join('');

  if (isRed) {
    list.querySelectorAll('.pick').forEach((el) => {
      el.onclick = () => choose(Number(el.dataset.i));
    });
  }
}

function choose(i) {
  const o = rows[i];
  if (!o) return;
  if (o.kind === 'reset') net.send('reset', {});
  else net.send('pick', { gameId: o.id });
}

function handleMenu(inp) {
  if (last?.team !== 'red' || rows.length === 0) return;
  if (inp.dy) {
    cursor = (cursor + inp.dy + rows.length) % rows.length;
    document.querySelectorAll('#menu-list .pick').forEach((el, i) => {
      el.dataset.cursor = i === cursor ? 1 : 0;
    });
  }
  if (inp.confirm) choose(cursor);
}

// ------------------------------------------------------------------ result

function renderResult(s) {
  const r = s.result || {};
  const won = r.winner === 'attacker' ? 'red' : r.winner === 'defender' ? 'blue' : null;

  $('#result-title').textContent = won ? `${won.toUpperCase()} TAKES THE ROUND` : 'SPLIT';
  $('#result-detail').textContent = r.detail || '';
  $('#log').innerHTML = (s.log || [])
    .map((l) => `<div><span>${String(l.round).padStart(2, '0')} · ${l.gameId.toUpperCase()}</span><span>${l.winner} · ${l.detail}</span></div>`)
    .join('');
}

// ------------------------------------------------------------------ loop

function frame(now) {
  const inp = input.poll(now);
  $('#pad-status').textContent = inp.pad ? 'GAMEPAD' : 'KEYBOARD';

  if (screen === 'menu') handleMenu(inp);

  if (screen === 'game' && view) {
    const consumedCancel = view.handle(inp);
    view.draw();
    // Red can bail a round that has gone wrong without anyone touching the
    // server. There is a queue of people waiting; a stuck round is expensive.
    // The view gets first refusal on CANCEL so clearing a mark never aborts.
    if (inp.cancel && !consumedCancel && last?.team === 'red') net.send('abort', {});
  }

  if (screen === 'result' && inp.confirm) net.send('continue', {});

  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
