'use strict';

const path = require('path');
const os = require('os');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { Room, TEAMS } = require('./rooms.js');

const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.static(path.join(__dirname, '..', 'public')));

const server = http.createServer(app);
const io = new Server(server);

/**
 * ONE ROOM, FOR THE LIFETIME OF THE PROCESS.
 *
 * Two role-locked machines do not need matchmaking, so there are no room codes
 * and no join flow: a terminal declares which chair it is via `?team=red` or
 * `?team=blue` and is seated. Set the two laptops up once and leave them alone.
 *
 * This also makes the solo fallback free — two browser windows on one machine
 * pointed at the two team URLs land in the same room with no special path on
 * the server, which is what you want when campus wifi turns out to have client
 * isolation switched on.
 */
const room = new Room(io);

io.on('connection', (socket) => {
  const team = String(socket.handshake.query.team || '').toLowerCase();

  if (!TEAMS.includes(team)) {
    socket.emit('no-team', { teams: TEAMS });
    return;
  }

  room.seat(socket, team);

  socket.on('action', ({ type, payload } = {}) => {
    room.action(socket.id, type, payload || {});
  });

  socket.on('disconnect', () => room.release(socket.id));
});

server.listen(PORT, '0.0.0.0', () => {
  const urls = [`http://localhost:${PORT}`];
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) urls.push(`http://${a.address}:${PORT}`);
    }
  }

  console.log('\n  HACK THE MAINFRAME — server up\n');
  for (const u of urls) {
    console.log(`  red terminal : ${u}/?team=red`);
    console.log(`  blue console : ${u}/?team=blue`);
    console.log('');
  }
  console.log('  If the second machine cannot connect, the network has client');
  console.log('  isolation on. Use a phone hotspot or an ethernet cable, or run');
  console.log('  both team URLs in two windows on this machine.\n');
});
