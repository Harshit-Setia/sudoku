export const DIFFICULTIES = {
  easy: { clues: 38, multiplier: 1.0, parSeconds: 300 },
  medium: { clues: 31, multiplier: 1.25, parSeconds: 480 },
  hard: { clues: 25, multiplier: 1.5, parSeconds: 720 },
};

function createEmptyBoard() {
  return Array.from({ length: 9 }, () => Array(9).fill(0));
}

export function cloneBoard(board) {
  return board.map((row) => [...row]);
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function isValidPlacement(board, row, col, num) {
  for (let i = 0; i < 9; i += 1) {
    if (board[row][i] === num || board[i][col] === num) {
      return false;
    }
  }
  const boxRow = Math.floor(row / 3) * 3;
  const boxCol = Math.floor(col / 3) * 3;
  for (let r = boxRow; r < boxRow + 3; r += 1) {
    for (let c = boxCol; c < boxCol + 3; c += 1) {
      if (board[r][c] === num) {
        return false;
      }
    }
  }
  return true;
}

function fillBoard(board) {
  for (let row = 0; row < 9; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      if (board[row][col] === 0) {
        const digits = shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9]);
        for (const num of digits) {
          if (isValidPlacement(board, row, col, num)) {
            board[row][col] = num;
            if (fillBoard(board)) {
              return true;
            }
            board[row][col] = 0;
          }
        }
        return false;
      }
    }
  }
  return true;
}

function findBestEmptyCell(board) {
  let best = null;
  let bestCandidates = null;
  for (let r = 0; r < 9; r += 1) {
    for (let c = 0; c < 9; c += 1) {
      if (board[r][c] === 0) {
        const candidates = [];
        for (let n = 1; n <= 9; n += 1) {
          if (isValidPlacement(board, r, c, n)) {
            candidates.push(n);
          }
        }
        if (candidates.length === 0) {
          return { row: r, col: c, candidates };
        }
        if (!best || candidates.length < bestCandidates.length) {
          best = { row: r, col: c, candidates };
          bestCandidates = candidates;
          if (candidates.length === 1) {
            return best;
          }
        }
      }
    }
  }
  return best;
}

export function countSolutions(board, limit = 2) {
  const work = cloneBoard(board);
  let count = 0;

  function solve() {
    if (count >= limit) return;
    const cell = findBestEmptyCell(work);
    if (!cell) {
      count += 1;
      return;
    }
    if (cell.candidates.length === 0) {
      return;
    }
    for (const num of cell.candidates) {
      work[cell.row][cell.col] = num;
      solve();
      if (count >= limit) return;
      work[cell.row][cell.col] = 0;
    }
  }

  solve();
  return count;
}

export function generatePuzzle(difficulty = 'medium') {
  const cfg = DIFFICULTIES[difficulty] || DIFFICULTIES.medium;
  const normalizedDifficulty = DIFFICULTIES[difficulty] ? difficulty : 'medium';

  const solution = createEmptyBoard();
  fillBoard(solution);

  const puzzle = cloneBoard(solution);
  const positions = shuffle(
    Array.from({ length: 81 }, (_, idx) => [Math.floor(idx / 9), idx % 9])
  );

  let cluesRemaining = 81;
  for (const [r, c] of positions) {
    if (cluesRemaining <= cfg.clues) break;
    const backup = puzzle[r][c];
    puzzle[r][c] = 0;
    if (countSolutions(puzzle, 2) !== 1) {
      puzzle[r][c] = backup;
    } else {
      cluesRemaining -= 1;
    }
  }

  return {
    puzzle,
    solution,
    difficulty: normalizedDifficulty,
    clues: cluesRemaining,
    totalToFill: 81 - cluesRemaining,
  };
}

export function getConflicts(board, row, col, value) {
  if (!value || value < 1 || value > 9) return [];
  const conflicts = [];

  for (let i = 0; i < 9; i += 1) {
    if (i !== col && board[row][i] === value) {
      conflicts.push([row, i]);
    }
    if (i !== row && board[i][col] === value) {
      conflicts.push([i, col]);
    }
  }

  const boxRow = Math.floor(row / 3) * 3;
  const boxCol = Math.floor(col / 3) * 3;
  for (let r = boxRow; r < boxRow + 3; r += 1) {
    for (let c = boxCol; c < boxCol + 3; c += 1) {
      if ((r !== row || c !== col) && board[r][c] === value) {
        if (!conflicts.some(([cr, cc]) => cr === r && cc === c)) {
          conflicts.push([r, c]);
        }
      }
    }
  }

  return conflicts;
}

export function getAllConflicts(board) {
  const conflictKeys = new Set();
  for (let r = 0; r < 9; r += 1) {
    for (let c = 0; c < 9; c += 1) {
      const val = board[r][c];
      if (val !== 0 && getConflicts(board, r, c, val).length > 0) {
        conflictKeys.add(`${r},${c}`);
      }
    }
  }
  return Array.from(conflictKeys);
}

export function calculateScore({
  correctCells,
  mistakes,
  elapsedMs,
  difficulty = 'medium',
  completed = false,
}) {
  const cfg = DIFFICULTIES[difficulty] || DIFFICULTIES.medium;
  const base = Math.round(correctCells * 100 * cfg.multiplier);
  const elapsedSec = Math.floor(Math.max(0, elapsedMs) / 1000);
  const speedBonus = completed ? Math.max(0, (cfg.parSeconds - elapsedSec) * 5) : 0;
  const penalty = mistakes * 75;
  return Math.max(0, base + speedBonus - penalty);
}
