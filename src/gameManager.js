import crypto from 'node:crypto';
import {
  DIFFICULTIES,
  calculateScore,
  cloneBoard,
  generatePuzzle,
  getAllConflicts,
} from './sudoku.js';

const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function createRoomCode(existingRooms) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    let code = '';
    for (let i = 0; i < 6; i += 1) {
      code += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)];
    }
    if (!existingRooms.has(code)) return code;
  }
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

function sanitizeName(name, fallback) {
  const trimmed = typeof name === 'string' ? name.trim().slice(0, 20) : '';
  return trimmed || fallback;
}

function createPlayerState(id, name, puzzle, token = crypto.randomUUID()) {
  return {
    id,
    token,
    name,
    board: cloneBoard(puzzle),
    mistakes: 0,
    correctCells: 0,
    finished: false,
    forfeited: false,
    finishTimeMs: null,
    score: 0,
    connected: true,
    disconnectedAt: null,
  };
}

function countCorrectNonGiven(board, puzzle, solution) {
  let count = 0;
  for (let r = 0; r < 9; r += 1) {
    for (let c = 0; c < 9; c += 1) {
      if (puzzle[r][c] === 0 && board[r][c] === solution[r][c]) {
        count += 1;
      }
    }
  }
  return count;
}

export function createGameManager({ puzzleGenerator = generatePuzzle } = {}) {
  const rooms = new Map();
  const socketToRoom = new Map();

  function getPlayerSummary(player, totalToFill) {
    return {
      id: player.id,
      name: player.name,
      mistakes: player.mistakes,
      correctCells: player.correctCells,
      totalToFill,
      progress: totalToFill > 0 ? Math.round((player.correctCells / totalToFill) * 100) : 100,
      finished: player.finished,
      forfeited: player.forfeited,
      finishTimeMs: player.finishTimeMs,
      score: player.score,
      connected: player.connected,
    };
  }

  function computeResults(room) {
    const [p1, p2] = room.players;
    const totalToFill = room.puzzleData.totalToFill;
    const s1 = getPlayerSummary(p1, totalToFill);
    const s2 = getPlayerSummary(p2, totalToFill);

    let winnerId = null;
    let isTie = false;

    if (p1.forfeited !== p2.forfeited) {
      winnerId = p1.forfeited ? p2.id : p1.id;
    } else if (p1.score !== p2.score) {
      winnerId = p1.score > p2.score ? p1.id : p2.id;
    } else if (p1.mistakes !== p2.mistakes) {
      winnerId = p1.mistakes < p2.mistakes ? p1.id : p2.id;
    } else if (p1.finishTimeMs !== p2.finishTimeMs) {
      winnerId = (p1.finishTimeMs ?? Infinity) < (p2.finishTimeMs ?? Infinity) ? p1.id : p2.id;
    } else {
      isTie = true;
    }

    let moreMistakes;
    if (p1.mistakes > p2.mistakes) {
      moreMistakes = {
        playerId: p1.id,
        name: p1.name,
        count: p1.mistakes,
        diff: p1.mistakes - p2.mistakes,
      };
    } else if (p2.mistakes > p1.mistakes) {
      moreMistakes = {
        playerId: p2.id,
        name: p2.name,
        count: p2.mistakes,
        diff: p2.mistakes - p1.mistakes,
      };
    } else {
      moreMistakes = {
        playerId: null,
        name: 'Tie',
        count: p1.mistakes,
        diff: 0,
      };
    }

    return {
      winnerId,
      isTie,
      moreMistakes,
      difficulty: room.difficulty,
      players: [s1, s2],
    };
  }

  function createRoom(socketId, playerName, difficulty = 'medium') {
    const validDiff = DIFFICULTIES[difficulty] ? difficulty : 'medium';
    const roomCode = createRoomCode(rooms);
    const puzzleData = puzzleGenerator(validDiff);
    const host = createPlayerState(socketId, sanitizeName(playerName, 'Player 1'), puzzleData.puzzle);

    const room = {
      code: roomCode,
      difficulty: validDiff,
      status: 'waiting',
      puzzleData,
      players: [host],
      startedAt: null,
      rematchVotes: new Set(),
    };

    rooms.set(roomCode, room);
    socketToRoom.set(socketId, roomCode);

    return {
      roomCode,
      difficulty: validDiff,
      playerId: socketId,
      playerToken: host.token,
      players: [getPlayerSummary(host, puzzleData.totalToFill)],
    };
  }

  function rejoinRoom(socketId, rawCode, playerToken, playerName) {
    const roomCode = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
    const room = rooms.get(roomCode);
    if (!room) {
      return { error: 'Room not found or expired.' };
    }

    let player = null;
    if (typeof playerToken === 'string' && playerToken.trim()) {
      player = room.players.find((p) => p.token === playerToken.trim());
    }

    if (!player && typeof playerName === 'string' && playerName.trim()) {
      const targetName = playerName.trim().toLowerCase();
      player = room.players.find(
        (p) => !p.connected && p.name.toLowerCase() === targetName
      );
    }

    if (!player) {
      return { error: 'Could not find an active session for you in this room.' };
    }

    if (player.id && player.id !== socketId) {
      socketToRoom.delete(player.id);
    }

    player.id = socketId;
    player.connected = true;
    player.disconnectedAt = null;
    socketToRoom.set(socketId, roomCode);

    return {
      rejoined: true,
      roomCode,
      difficulty: room.difficulty,
      status: room.status,
      playerId: player.id,
      playerToken: player.token,
      puzzle: cloneBoard(room.puzzleData.puzzle),
      board: cloneBoard(player.board),
      totalToFill: room.puzzleData.totalToFill,
      startedAt: room.startedAt,
      serverConflicts: getAllConflicts(player.board),
      players: room.players.map((p) => getPlayerSummary(p, room.puzzleData.totalToFill)),
      results: room.status === 'finished' ? computeResults(room) : null,
      rematchRequestedByOpponent:
        room.rematchVotes.size > 0 && !room.rematchVotes.has(player.token),
    };
  }

  function joinRoom(socketId, rawCode, playerName, playerToken) {
    const roomCode = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
    const room = rooms.get(roomCode);
    if (!room) {
      return { error: 'Room not found. Check the room code and try again.' };
    }
    if (room.status !== 'waiting' || room.players.length >= 2) {
      const rejoinResult = rejoinRoom(socketId, roomCode, playerToken, playerName);
      if (!rejoinResult.error) {
        return rejoinResult;
      }
      return { error: 'This room is already full or in progress.' };
    }

    const guest = createPlayerState(
      socketId,
      sanitizeName(playerName, 'Player 2'),
      room.puzzleData.puzzle
    );
    room.players.push(guest);
    room.status = 'playing';
    room.startedAt = Date.now();
    socketToRoom.set(socketId, roomCode);

    return {
      roomCode,
      difficulty: room.difficulty,
      playerId: socketId,
      playerToken: guest.token,
      puzzle: cloneBoard(room.puzzleData.puzzle),
      totalToFill: room.puzzleData.totalToFill,
      startedAt: room.startedAt,
      players: room.players.map((p) => getPlayerSummary(p, room.puzzleData.totalToFill)),
    };
  }

  function submitMove(socketId, row, col, value) {
    const roomCode = socketToRoom.get(socketId);
    const room = rooms.get(roomCode);
    if (!room || room.status !== 'playing') {
      return { error: 'Game is not active.' };
    }

    const player = room.players.find((p) => p.id === socketId);
    if (!player || player.finished) {
      return { error: 'Player has already finished.' };
    }

    if (
      !Number.isInteger(row) ||
      !Number.isInteger(col) ||
      !Number.isInteger(value) ||
      row < 0 ||
      row > 8 ||
      col < 0 ||
      col > 8 ||
      value < 0 ||
      value > 9
    ) {
      return { error: 'Invalid move coordinates or value.' };
    }

    if (room.puzzleData.puzzle[row][col] !== 0) {
      return { error: 'Cannot modify a given clue.' };
    }

    player.board[row][col] = value;

    let isCorrect = true;
    if (value !== 0) {
      isCorrect = value === room.puzzleData.solution[row][col];
      if (!isCorrect) {
        player.mistakes += 1;
      }
    }

    player.correctCells = countCorrectNonGiven(
      player.board,
      room.puzzleData.puzzle,
      room.puzzleData.solution
    );

    const conflicts = getAllConflicts(player.board);
    const elapsedMs = Date.now() - room.startedAt;

    if (player.correctCells === room.puzzleData.totalToFill) {
      player.finished = true;
      player.finishTimeMs = elapsedMs;
      player.score = calculateScore({
        correctCells: player.correctCells,
        mistakes: player.mistakes,
        elapsedMs,
        difficulty: room.difficulty,
        completed: true,
      });
    } else {
      player.score = calculateScore({
        correctCells: player.correctCells,
        mistakes: player.mistakes,
        elapsedMs,
        difficulty: room.difficulty,
        completed: false,
      });
    }

    const matchFinished = room.players.every((p) => p.finished);
    let results = null;
    if (matchFinished) {
      room.status = 'finished';
      results = computeResults(room);
    }

    return {
      roomCode,
      playerId: socketId,
      row,
      col,
      value,
      valid: isCorrect,
      conflicts,
      playerSummary: getPlayerSummary(player, room.puzzleData.totalToFill),
      matchFinished,
      results,
    };
  }

  function forfeitRoomPlayer(room, player) {
    if (!room || room.status !== 'playing' || !player || player.finished) {
      return null;
    }

    const elapsedMs = Date.now() - room.startedAt;
    player.finished = true;
    player.forfeited = true;
    player.finishTimeMs = elapsedMs;
    player.score = calculateScore({
      correctCells: player.correctCells,
      mistakes: player.mistakes,
      elapsedMs,
      difficulty: room.difficulty,
      completed: false,
    });

    const matchFinished = room.players.every((p) => p.finished);
    let results = null;
    if (matchFinished) {
      room.status = 'finished';
      results = computeResults(room);
    }

    return {
      roomCode: room.code,
      playerSummary: getPlayerSummary(player, room.puzzleData.totalToFill),
      matchFinished,
      results,
    };
  }

  function forfeitPlayer(socketId) {
    const roomCode = socketToRoom.get(socketId);
    const room = rooms.get(roomCode);
    if (!room || room.status !== 'playing') {
      return null;
    }

    const player = room.players.find((p) => p.id === socketId);
    return forfeitRoomPlayer(room, player);
  }

  function requestRematch(socketId) {
    const roomCode = socketToRoom.get(socketId);
    const room = rooms.get(roomCode);
    if (!room || room.players.length < 2) {
      return { error: 'Opponent is no longer in the room.' };
    }

    const player = room.players.find((p) => p.id === socketId);
    if (!player) {
      return { error: 'Player not found in room.' };
    }

    room.rematchVotes.add(player.token);
    if (room.rematchVotes.size < 2) {
      return { roomCode, ready: false, votes: room.rematchVotes.size };
    }

    room.rematchVotes.clear();
    room.puzzleData = puzzleGenerator(room.difficulty);
    room.status = 'playing';
    room.startedAt = Date.now();
    room.players = room.players.map((p) => {
      const next = createPlayerState(p.id, p.name, room.puzzleData.puzzle, p.token);
      next.connected = p.connected;
      next.disconnectedAt = p.disconnectedAt;
      return next;
    });

    return {
      roomCode,
      ready: true,
      difficulty: room.difficulty,
      puzzle: cloneBoard(room.puzzleData.puzzle),
      totalToFill: room.puzzleData.totalToFill,
      startedAt: room.startedAt,
      players: room.players.map((p) => getPlayerSummary(p, room.puzzleData.totalToFill)),
    };
  }

  function handleDisconnect(socketId) {
    const roomCode = socketToRoom.get(socketId);
    if (!roomCode) return null;
    socketToRoom.delete(socketId);

    const room = rooms.get(roomCode);
    if (!room) return null;

    const player = room.players.find((p) => p.id === socketId);
    if (!player) return null;

    player.connected = false;
    player.disconnectedAt = Date.now();

    return {
      roomCode,
      playerId: player.id,
      playerToken: player.token,
      playerName: player.name,
      status: room.status,
    };
  }

  function expireDisconnect(roomCode, playerToken) {
    const room = rooms.get(roomCode);
    if (!room) return null;

    const player = room.players.find((p) => p.token === playerToken);
    if (!player || player.connected) return null;

    if (room.status === 'waiting') {
      rooms.delete(roomCode);
      return { roomCode, closed: true };
    }

    const forfeitOutcome = forfeitRoomPlayer(room, player);
    if (room.players.every((p) => !p.connected)) {
      rooms.delete(roomCode);
    }

    return {
      roomCode,
      expired: true,
      disconnectedId: player.id,
      forfeitOutcome,
    };
  }

  function leaveRoom(socketId) {
    const roomCode = socketToRoom.get(socketId);
    if (!roomCode) return null;
    socketToRoom.delete(socketId);

    const room = rooms.get(roomCode);
    if (!room) return null;

    if (room.status === 'waiting' && room.players.length <= 1) {
      rooms.delete(roomCode);
      return { roomCode, closed: true };
    }

    return { roomCode, closed: false };
  }

  return {
    createRoom,
    joinRoom,
    rejoinRoom,
    submitMove,
    forfeitPlayer,
    requestRematch,
    handleDisconnect,
    expireDisconnect,
    leaveRoom,
    getRoom: (code) => rooms.get(code),
  };
}
