'use strict';

const path = require('path');
const os = require('os');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { Room, rooms, makeCode } = require('./rooms.js');

const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.static(path.join(__dirname, '..', 'public')));

const server = http.createServer(app);
const io = new Server(server);

io.on('connection', (socket) => {
  let room = null;

  socket.on('room:create', ({ name }, ack) => {
    const code = makeCode();
    room = new Room(code, io);
    rooms.set(code, room);
    room.add(socket, name);
    ack?.({ ok: true, code });
    room.io.to(code).emit('lobby', lobbyOf(room));
  });

  socket.on('room:join', ({ code, name }, ack) => {
    const r = rooms.get((code || '').toUpperCase());
    if (!r) return ack?.({ ok: false, error: 'No room with that code.' });
    if (r.full) return ack?.({ ok: false, error: 'That room already has two operators.' });
    room = r;
    room.add(socket, name);
    ack?.({ ok: true, code: room.code });
    io.to(room.code).emit('lobby', lobbyOf(room));
  });

  socket.on('room:start', () => {
    if (room?.full) room.startMatch();
  });

  socket.on('action', ({ type, payload }) => {
    room?.action(socket.id, type, payload || {});
  });

  socket.on('disconnect', () => {
    if (!room) return;
    room.remove(socket.id);
    io.to(room.code).emit('lobby', lobbyOf(room));
    if (room.players.length === 0) rooms.delete(room.code);
  });
});

function lobbyOf(room) {
  return {
    code: room.code,
    players: room.players.map((p) => p.name),
    ready: room.full,
  };
}

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n  HACK THE MAINFRAME — server up\n');
  console.log(`  this machine : http://localhost:${PORT}`);
  for (const [, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) {
        console.log(`  other machine: http://${a.address}:${PORT}`);
      }
    }
  }
  console.log('\n  If the second machine cannot connect, the network has client');
  console.log('  isolation on. Use a phone hotspot or an ethernet cable.\n');
});
