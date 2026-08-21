'use strict';

import { Net } from './net.js';
import { Input } from './input.js';
import { SwapView } from './games/swap.js';
import { BreachView } from './games/breach.js';
import { HuntView } from './games/hunt.js';

const $ = (s) => document.querySelector(s);
const net = new Net();
const input = new Input();

/** Renderer registry — mirrors server/games/index.js */
const VIEWS = {
  swap: (canvas, n) => new SwapView(canvas, n),
  breach: (canvas, n) => new BreachView(canvas, n),
  hunt: (canvas, n) => new HuntView(canvas, n),
};

const SCREENS = ['noteam', 'waiting', 'menu', 'game', 'result'];
const TEAM = document.documentElement.dataset.team;

/**
 * SOLO FALLBACK.
 *
 * There is no server-side solo path and none is needed: the room is a singleton
 * keyed only by team, so two browser windows on one machine pointed at the two
 * team URLs are already a complete game. `?solo=1` only lights a badge, so the
 * operator can tell at a glance that this is the one-machine fallback and not
 * the two-machine setup with a dead link.
 *
 * This matters because campus wifi with AP/client isolation blocks
 * machine-to-machine traffic silently, and the failure looks identical to a
 * peer that simply has not connected yet.
 */
const SOLO = new URLSearchParams(location.search).get('solo') === '1';
if (SOLO) $('#solo-status').hidden = false;

/**
 * The cold open. Red prints a fake boot sequence; blue watches the matching
 * subsystem flip from NOMINAL to ACTIVE INTRUSION. Same delay, same code path,
 * two presentations — the round is already live underneath either way.
 */
const COLD_OPEN_MS = 1200;

let screen = 'noteam';
let view = null;
let last = null;
let cursor = 0;
let rows = [];
let coldOpenUntil = 0;
let roundStatic = null;
let bootTimer = null;

// ------------------------------------------------------------------ screens

function show(name) {
  if (screen === name) return;
  screen = name;
  for (const id of SCREENS) $('#' + id).hidden = id !== name;
}

const CRUMB = {
  noteam: 'Unassigned',
  waiting: 'Awaiting Peer',
  menu: 'Threat Monitor',
  game: 'Active Incident',
  result: 'Incident Report',
};

// ------------------------------------------------------------------ feed

const FEED_MAX = 9;

function pushEvent(text, kind = '') {
  const li = document.createElement('li');
  li.className = 'feed-item';
  if (kind) li.dataset.kind = kind;
  li.innerHTML = `<span class="feed-time">${clock()}</span><span class="feed-text"></span>`;
  li.querySelector('.feed-text').textContent = text;

  const list = $('#feed-list');
  list.prepend(li);
  while (list.children.length > FEED_MAX) list.lastElementChild.remove();
}

function clock() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0')).join(':');
}

// ------------------------------------------------------------------ attract

/**
 * IDLE ATTRACT STATE.
 * A static screen reads as broken and people walk straight past it. Whenever
 * nothing is being played, both terminals keep producing plausible traffic.
 */
const TELEMETRY = [
  'tcp/443 handshake completed',
  'arp cache refreshed — 14 entries',
  'integrity sweep: no deltas',
  'heartbeat ok — bus latency 2ms',
  'session table pruned',
  'nvram checksum verified',
  'ingest queue drained',
  'cert chain revalidated',
  'route table converged',
  'audit buffer flushed to disk',
];

let attractAt = 0;

function attract(now) {
  const idle = last && (last.phase === 'WAITING' || last.phase === 'MENU');
  if (!idle || now < attractAt) return;
  attractAt = now + 1800 + Math.random() * 1400;
  pushEvent(TELEMETRY[Math.floor(Math.random() * TELEMETRY.length)]);
  jiggleMeters();
}

/** Blue's sidebar meters. Movement is the entire point; the numbers are set dressing. */
function jiggleMeters() {
  for (let i = 1; i <= 3; i++) {
    const v = Math.round(28 + Math.random() * 62);
    const bar = document.querySelector(`[data-bar="${i}"]`);
    const num = document.querySelector(`[data-meter="${i}"]`);
    if (bar) bar.style.setProperty('--v', v + '%');
    if (num) num.textContent = v + '%';
  }
}

// ------------------------------------------------------------------ uptime

const bootedAt = Date.now();
function tickUptime() {
  const s = Math.floor((Date.now() - bootedAt) / 1000);
  $('#uptime').textContent = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map((n) => String(n).padStart(2, '0')).join(':');
}
setInterval(tickUptime, 1000);

// ------------------------------------------------------------------ boot seq

const BOOT_LINES = [
  '> establishing covert channel .......... OK',
  '> spoofing mac 00:1b:44:11:3a:b7 ....... OK',
  '> bypassing perimeter acl .............. OK',
  '> escalating to ring 0 ................. OK',
  '> payload armed',
];

function playBoot(gameId) {
  const el = $('#boot');
  const text = $('#boot-text');
  if (bootTimer) clearInterval(bootTimer);

  text.textContent = '';
  el.hidden = false;

  const lines = [`> loading vector: ${gameId.toUpperCase()}`, ...BOOT_LINES];
  let i = 0;
  bootTimer = setInterval(() => {
    text.textContent += (i ? '\n' : '') + lines[i];
    if (++i >= lines.length) { clearInterval(bootTimer); bootTimer = null; }
  }, COLD_OPEN_MS / lines.length);
}

function endBoot() {
  if (bootTimer) { clearInterval(bootTimer); bootTimer = null; }
  $('#boot').hidden = true;
}

// ------------------------------------------------------------------ net

net.on('no-team', () => { show('noteam'); $('#crumb').textContent = CRUMB.noteam; });

net.on('evicted', () => {
  $('#waiting-title').textContent = 'Terminal reassigned';
  $('#waiting-sub').textContent = 'another window claimed this chair';
  show('waiting');
});

net.on('disconnect', () => setPill($('#link-status'), 'LINK LOST', true));

// Map geometry and tuning arrive once per round rather than on every tick, and
// are merged back into each view here so the renderers keep reading v.map and
// v.cfg exactly as before.
net.on('round', (r) => { roundStatic = r.static; });

net.on('state', (s) => {
  const prev = last;
  last = s;
  renderLink(s);

  if (s.phase === 'WAITING') {
    if (prev?.phase !== 'WAITING') pushEvent('peer link down — standing by', 'warn');
    $('#waiting-title').textContent = TEAM === 'red' ? 'Awaiting peer' : 'Console offline';
    $('#waiting-sub').textContent = s.link[other(s.team)]
      ? 'peer connected — standing by'
      : `waiting for the ${other(s.team)} terminal to connect`;
    finish('waiting');
    return;
  }

  if (s.phase === 'MENU') {
    if (prev && prev.phase !== 'MENU') pushEvent('session reset — all vectors nominal', 'ok');
    roundStatic = null;
    renderMenu(s);
    finish('menu');
    return;
  }

  if (s.phase === 'PLAY') {
    if (!prev || prev.phase !== 'PLAY') {
      coldOpenUntil = performance.now() + COLD_OPEN_MS;
      renderMenu(s);                       // paints the ACTIVE INTRUSION badge
      playBoot(s.gameId);
      show('menu');
      pushEvent(`intrusion detected — vector ${s.gameId.toUpperCase()}`, 'hit');
    }
    if (!view || view.gameId !== s.gameId) {
      view = VIEWS[s.gameId]($('#stage'), net);
      view.gameId = s.gameId;
    }
    view.setState(roundStatic ? { ...s, view: { ...s.view, ...roundStatic } } : s);
    if (performance.now() >= coldOpenUntil) finish('game');
    return;
  }

  if (s.phase === 'RESULT') {
    endBoot();
    renderResult(s);
    finish('result');
  }
});

function finish(name) {
  show(name);
  $('#crumb').textContent = CRUMB[name];
}

function other(team) { return team === 'red' ? 'blue' : 'red'; }

function setPill(el, text, bad) {
  el.textContent = text;
  if (bad) el.dataset.state = 'bad'; else delete el.dataset.state;
}

function renderLink(s) {
  const peer = other(s.team);
  const up = s.link[peer];
  setPill($('#link-status'), up ? 'LINK OK' : `${peer.toUpperCase()} OFFLINE`, !up);
}

// ------------------------------------------------------------------ menu

function renderMenu(s) {
  const isRed = s.team === 'red';

  rows = (s.games || []).map((g) => ({ kind: 'game', ...g }));
  // The reset control sits in the same cursor list so the whole terminal stays
  // operable from one stick and two buttons, with no reserved key to remember.
  // Blue never sees it — CSS hides the row rather than JS omitting it.
  rows.push({ kind: 'reset', id: 'reset', label: 'reset scoreboard', tagline: 'clear the running totals' });
  if (cursor >= rows.length) cursor = 0;

  $('#menu-title').textContent = isRed ? 'Choose your vector' : 'Threat Monitor';
  $('#menu-sub').textContent = isRed
    ? 'select an attack vector and confirm to run it'
    : 'all monitored subsystems nominal — awaiting intrusion';

  $('#s-rounds').textContent = s.rounds;
  $('#s-red').textContent = s.score.red;
  $('#s-blue').textContent = s.score.blue;

  const live = s.phase === 'PLAY' ? s.gameId : null;

  const list = $('#menu-list');
  list.classList.toggle('locked', !isRed);
  list.innerHTML = rows.map((o, i) => {
    const active = o.kind === 'game' && o.id === live;
    return `<div class="pick" data-kind="${o.kind}" data-i="${i}"
                 data-status="${active ? 'active' : 'nominal'}"
                 data-cursor="${isRed && i === cursor ? 1 : 0}">
      <span class="pick-idx">${i + 1}</span>
      <span class="pick-label"></span>
      <span class="pick-tag"></span>
      <span class="pick-badge">${active ? 'ACTIVE INTRUSION' : 'NOMINAL'}</span>
    </div>`;
  }).join('');

  // textContent rather than interpolation: game metadata comes off the wire.
  list.querySelectorAll('.pick').forEach((el, i) => {
    el.querySelector('.pick-label').textContent = rows[i].label;
    el.querySelector('.pick-tag').textContent = rows[i].tagline;
    if (isRed) el.onclick = () => choose(i);
  });

  updatePromptSel();
}

function updatePromptSel() {
  const o = rows[cursor];
  $('#prompt-sel').textContent = o ? o.id : '';
}

function choose(i) {
  const o = rows[i];
  if (!o) return;
  if (o.kind === 'reset') { net.send('reset', {}); pushEvent('scoreboard cleared', 'warn'); }
  else net.send('pick', { gameId: o.id });
}

function handleMenu(inp) {
  if (last?.team !== 'red' || rows.length === 0) return;
  if (inp.dy) {
    cursor = (cursor + inp.dy + rows.length) % rows.length;
    document.querySelectorAll('#menu-list .pick').forEach((el, i) => {
      el.dataset.cursor = i === cursor ? 1 : 0;
    });
    updatePromptSel();
  }
  if (inp.confirm) choose(cursor);
}

// ------------------------------------------------------------------ result

function renderResult(s) {
  const r = s.result || {};
  const won = r.winner === 'attacker' ? 'red' : r.winner === 'defender' ? 'blue' : null;

  $('#result-title').textContent = won ? `${won.toUpperCase()} takes the round` : 'Split decision';
  $('#result-detail').textContent = r.detail || '';
  pushEvent(won ? `round resolved — ${won} scores` : 'round resolved — no score',
            won === 'red' ? 'hit' : won === 'blue' ? 'ok' : 'warn');

  $('#log').innerHTML = (s.log || []).map(() => '<div class="log-row"><span></span><span></span></div>').join('');
  $('#log').querySelectorAll('.log-row').forEach((row, i) => {
    const l = s.log[i];
    row.children[0].textContent = `${String(l.round).padStart(2, '0')} · ${l.gameId.toUpperCase()}`;
    row.children[1].textContent = `${l.winner} · ${l.detail}`;
  });
}

// ------------------------------------------------------------------ loop

function frame(now) {
  const inp = input.poll(now);
  setPill($('#pad-status'), inp.pad ? 'GAMEPAD' : 'KEYBOARD', false);

  attract(now);

  // The cold open is a display delay only — the round is already running on the
  // server, so this has to expire on its own rather than wait for a packet.
  if (last?.phase === 'PLAY' && screen === 'menu' && now >= coldOpenUntil) {
    endBoot();
    finish('game');
  }

  if (screen === 'menu') handleMenu(inp);

  if (screen === 'game' && view) {
    const consumedCancel = view.handle(inp);
    view.draw();
    // Red can bail a round that has gone wrong without anyone touching the
    // server. The view gets first refusal on CANCEL so clearing a mark inside a
    // game never aborts the round.
    if (inp.cancel && !consumedCancel && last?.team === 'red') net.send('abort', {});
  }

  if (screen === 'result' && inp.confirm) net.send('continue', {});

  requestAnimationFrame(frame);
}

tickUptime();
pushEvent('terminal online', 'ok');
requestAnimationFrame(frame);
