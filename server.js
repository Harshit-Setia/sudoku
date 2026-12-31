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
const RECONNECT_GRACE_MS = 90_000;
const disconnectTimers = new Map();

function clearDisconnectTimer(roomCode, playerToken) {
  if (!roomCode || !playerToken) return;
  const key = `${roomCode}:${playerToken}`;
  const existing = disconnectTimers.get(key);
  if (existing) {
    clearTimeout(existing);
    disconnectTimers.delete(key);
  }
}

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
    const result = gameManager.joinRoom(
      socket.id,
      payload.roomCode,
      payload.name,
      payload.playerToken
    );
    if (result.error) {
      if (typeof callback === 'function') callback({ error: result.error });
      return;
    }

    if (result.rejoined) {
      clearDisconnectTimer(result.roomCode, result.playerToken);
      socket.join(result.roomCode);
      if (typeof callback === 'function') {
        callback({ ok: true, ...result });
      }
      socket.to(result.roomCode).emit('game:opponentConnection', {
        connected: true,
        playerId: socket.id,
      });
      return;
    }

    socket.join(result.roomCode);
    if (typeof callback === 'function') {
      callback({
        ok: true,
        playerId: socket.id,
        playerToken: result.playerToken,
        roomCode: result.roomCode,
      });
    }

    io.to(result.roomCode).emit('game:start', result);
  });

  socket.on('room:rejoin', (payload = {}, callback) => {
    const result = gameManager.rejoinRoom(
      socket.id,
      payload.roomCode,
      payload.playerToken,
      payload.name
    );
    if (result.error) {
      if (typeof callback === 'function') callback({ error: result.error });
      return;
    }

    clearDisconnectTimer(result.roomCode, result.playerToken);
    socket.join(result.roomCode);
    if (typeof callback === 'function') {
      callback({ ok: true, ...result });
    }
    socket.to(result.roomCode).emit('game:opponentConnection', {
      connected: true,
      playerId: socket.id,
    });
  });

  socket.on('room:leave', (callback) => {
    const outcome = gameManager.leaveRoom(socket.id);
    if (outcome?.roomCode) {
      socket.leave(outcome.roomCode);
    }
    if (typeof callback === 'function') callback({ ok: true });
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
    if (!outcome) return;

    socket.to(outcome.roomCode).emit('game:opponentConnection', {
      connected: false,
      gracePeriodMs: RECONNECT_GRACE_MS,
    });

    const timerKey = `${outcome.roomCode}:${outcome.playerToken}`;
    clearDisconnectTimer(outcome.roomCode, outcome.playerToken);
    const timer = setTimeout(() => {
      disconnectTimers.delete(timerKey);
      const expired = gameManager.expireDisconnect(outcome.roomCode, outcome.playerToken);
      if (!expired || expired.closed) return;

      if (expired.forfeitOutcome) {
        io.to(expired.roomCode).emit('game:opponentUpdate', expired.forfeitOutcome.playerSummary);
        io.to(expired.roomCode).emit('game:opponentDisconnected');
        if (expired.forfeitOutcome.matchFinished) {
          io.to(expired.roomCode).emit('game:results', expired.forfeitOutcome.results);
        }
      }
    }, RECONNECT_GRACE_MS);
    disconnectTimers.set(timerKey, timer);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Two-Player Sudoku server listening on http://localhost:${PORT}`);
});
