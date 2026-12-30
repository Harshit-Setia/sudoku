import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { createGameManager } from './src/gameManager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const gameManager = createGameManager();

app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

io.on('connection', (socket) => {
  socket.on('room:create', (payload = {}, callback) => {
    const result = gameManager.createRoom(socket.id, payload.name, payload.difficulty);
    socket.join(result.roomCode);
    if (typeof callback === 'function') {
      callback({ ok: true, ...result });
    }
  });

  socket.on('room:join', (payload = {}, callback) => {
    const result = gameManager.joinRoom(socket.id, payload.roomCode, payload.name);
    if (result.error) {
      if (typeof callback === 'function') callback({ error: result.error });
      return;
    }

    socket.join(result.roomCode);
    if (typeof callback === 'function') {
      callback({ ok: true, playerId: socket.id, roomCode: result.roomCode });
    }

    io.to(result.roomCode).emit('game:start', result);
  });

  socket.on('game:move', (payload = {}, callback) => {
    const outcome = gameManager.submitMove(
      socket.id,
      payload.row,
      payload.col,
      payload.value
    );

    if (outcome.error) {
      if (typeof callback === 'function') callback({ error: outcome.error });
      return;
    }

    if (typeof callback === 'function') {
      callback({
        ok: true,
        row: outcome.row,
        col: outcome.col,
        value: outcome.value,
        valid: outcome.valid,
        conflicts: outcome.conflicts,
        playerSummary: outcome.playerSummary,
      });
    }

    socket.to(outcome.roomCode).emit('game:opponentUpdate', outcome.playerSummary);

    if (outcome.matchFinished) {
      io.to(outcome.roomCode).emit('game:results', outcome.results);
    }
  });

  socket.on('game:forfeit', (callback) => {
    const outcome = gameManager.forfeitPlayer(socket.id);
    if (!outcome) {
      if (typeof callback === 'function') callback({ error: 'Cannot forfeit now.' });
      return;
    }

    if (typeof callback === 'function') callback({ ok: true, playerSummary: outcome.playerSummary });
    socket.to(outcome.roomCode).emit('game:opponentUpdate', outcome.playerSummary);

    if (outcome.matchFinished) {
      io.to(outcome.roomCode).emit('game:results', outcome.results);
    }
  });

  socket.on('game:rematch', (callback) => {
    const outcome = gameManager.requestRematch(socket.id);
    if (outcome.error) {
      if (typeof callback === 'function') callback({ error: outcome.error });
      return;
    }

    if (typeof callback === 'function') callback({ ok: true, ready: outcome.ready });

    if (outcome.ready) {
      io.to(outcome.roomCode).emit('game:start', outcome);
    } else {
      socket.to(outcome.roomCode).emit('game:rematchRequested');
    }
  });

  socket.on('disconnect', () => {
    const outcome = gameManager.handleDisconnect(socket.id);
    if (!outcome || outcome.closed) return;

    if (outcome.forfeitOutcome) {
      socket
        .to(outcome.roomCode)
        .emit('game:opponentUpdate', outcome.forfeitOutcome.playerSummary);
      socket.to(outcome.roomCode).emit('game:opponentDisconnected');
      if (outcome.forfeitOutcome.matchFinished) {
        io.to(outcome.roomCode).emit('game:results', outcome.forfeitOutcome.results);
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Two-Player Sudoku server listening on http://localhost:${PORT}`);
});
