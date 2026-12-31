import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateScore,
  countSolutions,
  generatePuzzle,
  getAllConflicts,
  getConflicts,
} from '../src/sudoku.js';
import { createGameManager } from '../src/gameManager.js';

test('generatePuzzle creates valid 9x9 board with unique solution', () => {
  for (const difficulty of ['easy', 'medium', 'hard']) {
    const data = generatePuzzle(difficulty);
    assert.equal(data.puzzle.length, 9);
    assert.equal(data.solution.length, 9);
    assert.equal(countSolutions(data.puzzle, 2), 1);
    assert.equal(data.clues + data.totalToFill, 81);
  }
});

test('getConflicts and getAllConflicts detect row, column, and 3x3 box duplicates', () => {
  const board = Array.from({ length: 9 }, () => Array(9).fill(0));
  board[0][0] = 5;
  board[0][4] = 5; // same row
  board[6][0] = 5; // same col
  board[2][2] = 5; // same 3x3 box

  const conflicts = getConflicts(board, 0, 0, 5);
  assert.equal(conflicts.length, 3);

  const all = getAllConflicts(board);
  assert.ok(all.includes('0,0'));
  assert.ok(all.includes('0,4'));
  assert.ok(all.includes('6,0'));
  assert.ok(all.includes('2,2'));
});

test('calculateScore penalizes mistakes and rewards completion speed', () => {
  const cleanFast = calculateScore({
    correctCells: 50,
    mistakes: 0,
    elapsedMs: 120_000,
    difficulty: 'medium',
    completed: true,
  });
  const messySlow = calculateScore({
    correctCells: 50,
    mistakes: 4,
    elapsedMs: 500_000,
    difficulty: 'medium',
    completed: true,
  });
  assert.ok(cleanFast > messySlow);
});

test('gameManager shares identical board and compares mistakes, time, and score at end', () => {
  const fixedPuzzle = [
    [5, 3, 4, 6, 7, 8, 9, 1, 2],
    [6, 7, 2, 1, 9, 5, 3, 4, 8],
    [1, 9, 8, 3, 4, 2, 5, 6, 7],
    [8, 5, 9, 7, 6, 1, 4, 2, 3],
    [4, 2, 6, 8, 5, 3, 7, 9, 1],
    [7, 1, 3, 9, 2, 4, 8, 5, 6],
    [9, 6, 1, 5, 3, 7, 2, 8, 4],
    [2, 8, 7, 4, 1, 9, 6, 3, 5],
    [3, 4, 5, 2, 8, 6, 1, 7, 0], // only (8, 8) = 9 is empty
  ];
  const fixedSolution = fixedPuzzle.map((r) => [...r]);
  fixedSolution[8][8] = 9;

  const gm = createGameManager({
    puzzleGenerator: () => ({
      puzzle: fixedPuzzle.map((r) => [...r]),
      solution: fixedSolution,
      difficulty: 'easy',
      clues: 80,
      totalToFill: 1,
    }),
  });

  const created = gm.createRoom('p1', 'Alice', 'easy');
  const joined = gm.joinRoom('p2', created.roomCode, 'Bob');
  assert.deepEqual(joined.puzzle, fixedPuzzle);

  // Alice makes a mistake first, then solves
  const wrongMove = gm.submitMove('p1', 8, 8, 5);
  assert.equal(wrongMove.valid, false);
  assert.equal(wrongMove.playerSummary.mistakes, 1);
  assert.equal(wrongMove.matchFinished, false);

  const p1Solve = gm.submitMove('p1', 8, 8, 9);
  assert.equal(p1Solve.valid, true);
  assert.equal(p1Solve.playerSummary.finished, true);
  assert.equal(p1Solve.matchFinished, false);

  // Bob solves cleanly with 0 mistakes
  const p2Solve = gm.submitMove('p2', 8, 8, 9);
  assert.equal(p2Solve.valid, true);
  assert.equal(p2Solve.matchFinished, true);
  assert.equal(p2Solve.results.winnerId, 'p2');
  assert.equal(p2Solve.results.moreMistakes.name, 'Alice');
  assert.equal(p2Solve.results.moreMistakes.count, 1);
});

test('gameManager supports disconnect grace period and token-based rejoin', () => {
  const fixedPuzzle = [
    [5, 3, 4, 6, 7, 8, 9, 1, 2],
    [6, 7, 2, 1, 9, 5, 3, 4, 8],
    [1, 9, 8, 3, 4, 2, 5, 6, 7],
    [8, 5, 9, 7, 6, 1, 4, 2, 3],
    [4, 2, 6, 8, 5, 3, 7, 9, 1],
    [7, 1, 3, 9, 2, 4, 8, 5, 6],
    [9, 6, 1, 5, 3, 7, 2, 8, 4],
    [2, 8, 7, 4, 1, 9, 6, 3, 5],
    [3, 4, 5, 2, 8, 6, 1, 0, 0], // (8,7)=7 and (8,8)=9 are empty
  ];
  const fixedSolution = fixedPuzzle.map((r) => [...r]);
  fixedSolution[8][7] = 7;
  fixedSolution[8][8] = 9;

  const gm = createGameManager({
    puzzleGenerator: () => ({
      puzzle: fixedPuzzle.map((r) => [...r]),
      solution: fixedSolution,
      difficulty: 'easy',
      clues: 79,
      totalToFill: 2,
    }),
  });

  const created = gm.createRoom('p1', 'Alice', 'easy');
  const joined = gm.joinRoom('p2', created.roomCode, 'Bob');
  assert.ok(created.playerToken);
  assert.ok(joined.playerToken);

  // Alice fills (8, 7) correctly before disconnecting
  const move1 = gm.submitMove('p1', 8, 7, 7);
  assert.equal(move1.valid, true);

  // Alice disconnects; room stays active and Alice is not forfeited yet
  const disc = gm.handleDisconnect('p1');
  assert.equal(disc.roomCode, created.roomCode);
  assert.equal(disc.playerToken, created.playerToken);

  const room = gm.getRoom(created.roomCode);
  assert.equal(room.status, 'playing');
  assert.equal(room.players[0].connected, false);
  assert.equal(room.players[0].forfeited, false);

  // Alice rejoins on a new socket using her playerToken
  const rejoined = gm.rejoinRoom('p1-new', created.roomCode, created.playerToken, 'Alice');
  assert.equal(rejoined.rejoined, true);
  assert.equal(rejoined.playerId, 'p1-new');
  assert.equal(rejoined.board[8][7], 7);
  assert.equal(rejoined.players[0].connected, true);

  // Grace timer expiring after she already reconnected should be a no-op
  const expiredNoop = gm.expireDisconnect(created.roomCode, created.playerToken);
  assert.equal(expiredNoop, null);

  // Alice can finish the puzzle on her new socket
  const move2 = gm.submitMove('p1-new', 8, 8, 9);
  assert.equal(move2.valid, true);
  assert.equal(move2.playerSummary.finished, true);
});

test('gameManager allows name-based rejoin only when slot is offline and forfeits on grace expiry', () => {
  const fixedPuzzle = [
    [5, 3, 4, 6, 7, 8, 9, 1, 2],
    [6, 7, 2, 1, 9, 5, 3, 4, 8],
    [1, 9, 8, 3, 4, 2, 5, 6, 7],
    [8, 5, 9, 7, 6, 1, 4, 2, 3],
    [4, 2, 6, 8, 5, 3, 7, 9, 1],
    [7, 1, 3, 9, 2, 4, 8, 5, 6],
    [9, 6, 1, 5, 3, 7, 2, 8, 4],
    [2, 8, 7, 4, 1, 9, 6, 3, 5],
    [3, 4, 5, 2, 8, 6, 1, 7, 0],
  ];
  const fixedSolution = fixedPuzzle.map((r) => [...r]);
  fixedSolution[8][8] = 9;

  const gm = createGameManager({
    puzzleGenerator: () => ({
      puzzle: fixedPuzzle.map((r) => [...r]),
      solution: fixedSolution,
      difficulty: 'easy',
      clues: 80,
      totalToFill: 1,
    }),
  });

  const created = gm.createRoom('p1', 'Alice', 'easy');
  const joined = gm.joinRoom('p2', created.roomCode, 'Bob');

  // Cannot hijack an online player's slot by name
  const hijackAttempt = gm.joinRoom('p3', created.roomCode, 'Bob');
  assert.ok(hijackAttempt.error);

  // Bob disconnects
  gm.handleDisconnect('p2');

  // Bob can rejoin via joinRoom with matching name without token
  const reclaimed = gm.joinRoom('p2-rejoin', created.roomCode, 'bob');
  assert.equal(reclaimed.rejoined, true);
  assert.equal(reclaimed.playerId, 'p2-rejoin');
  assert.equal(reclaimed.playerToken, joined.playerToken);

  // If Bob disconnects again and grace expires, he is forfeited
  gm.handleDisconnect('p2-rejoin');
  const expired = gm.expireDisconnect(created.roomCode, joined.playerToken);
  assert.equal(expired.expired, true);
  assert.equal(expired.forfeitOutcome.playerSummary.forfeited, true);
});
