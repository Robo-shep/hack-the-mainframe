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

let screen = 'lobby';
let view = null;
let pickCursor = 0;
let pickOptions = [];
let isPicker = false;

// ------------------------------------------------------------------ lobby
$('#btn-create').onclick = async () => {
  const r = await net.create($('#name').value);
  if (r.ok) showCode(r.code);
};
$('#btn-join').onclick = async () => {
  const r = await net.join($('#code').value, $('#name').value);
  $('#lobby-error').textContent = r.ok ? '' : r.error;
  if (r.ok) showCode(r.code);
};
$('#btn-start').onclick = () => net.start();

function showCode(code) {
  $('#join-form').hidden = true;
  $('#waiting').hidden = false;
  $('#room-code').textContent = code;
}

net.on('lobby', (l) => {
  $('#room-code').textContent = l.code;
  $('#roster').textContent = l.players.join('  ·  ');
  $('#btn-start').hidden = !l.ready;
  $('#lobby-hint').textContent = l.ready
    ? 'both operators connected'
    : 'waiting for the second operator';
});

// ------------------------------------------------------------------ screens
function show(name) {
  if (screen === name) return;
  screen = name;
  for (const id of ['lobby', 'pick', 'game', 'over']) {
    $('#' + id).hidden = id !== name;
  }
}

net.on('state', (s) => {
  if (s.phase === 'PICK') {
    show('pick');
    renderPick(s);
  } else if (s.phase === 'PLAY') {
    show('game');
    if (!view || view.gameId !== s.gameId) {
      view = VIEWS[s.gameId]();
      view.gameId = s.gameId;
    }
    view.setState(s);
  }
});

net.on('match:over', (m) => {
  show('over');
  $('#final').textContent = m.winner ? `${m.winner} TAKES IT` : 'DEAD HEAT';
  $('#log').innerHTML = m.table
    .map((t) => `<div><b>${t.name}</b><span>${t.points} pts · attack margin ${t.margin >= 0 ? '+' : ''}${t.margin}</span></div>`)
    .join('') +
    m.log
      .map((l) => `<div><span>${l.gameId.toUpperCase()} — ${l.attacker} attacking</span><span>${l.winner} · ${l.detail}</span></div>`)
      .join('');
});

// ------------------------------------------------------------------ pick
function renderPick(s) {
  isPicker = s.isPicker;
  pickOptions = s.options || [];
  if (pickCursor >= pickOptions.length) pickCursor = 0;

  $('#pick-sub').textContent = isPicker
    ? 'you attack this round — a game is spent once you pick it'
    : `${s.pickerName} is choosing the vector`;

  $('#score-strip').textContent =
    `ROUND ${s.roundNo}/${s.totalRounds}   YOU ${s.points}   VS ${s.opponent}   ATTACK MARGIN ${s.margin >= 0 ? '+' : ''}${s.margin}`;

  const list = $('#pick-list');
  list.classList.toggle('locked', !isPicker);
  list.innerHTML = pickOptions
    .map((o, i) => `<div class="pick" data-i="${i}" data-cursor="${isPicker && i === pickCursor ? 1 : 0}">
        <b>${o.label}</b><span>${o.tagline}</span></div>`)
    .join('');

  if (isPicker) {
    list.querySelectorAll('.pick').forEach((el) => {
      el.onclick = () => choose(Number(el.dataset.i));
    });
  }
}

function choose(i) {
  const o = pickOptions[i];
  if (o) net.send('pick', { gameId: o.id });
}

function handlePick(inp) {
  if (!isPicker || pickOptions.length === 0) return;
  if (inp.dy) {
    pickCursor = (pickCursor + inp.dy + pickOptions.length) % pickOptions.length;
    document.querySelectorAll('#pick-list .pick').forEach((el, i) => {
      el.dataset.cursor = i === pickCursor ? 1 : 0;
    });
  }
  if (inp.confirm) choose(pickCursor);
}

// ------------------------------------------------------------------ loop
function frame(now) {
  const inp = input.poll(now);
  $('#pad-status').textContent = inp.pad ? 'GAMEPAD' : 'KEYBOARD';
  if (screen === 'pick') handlePick(inp);
  if (screen === 'game' && view) { view.handle(inp); view.draw(); }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
