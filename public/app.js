const socket = io();

const SESSION_KEY = 'sudoku-session';
const NOTES_KEY_PREFIX = 'sudoku-notes-';

const state = {
  playerId: null,
  playerToken: null,
  playerName: null,
  roomCode: null,
  difficulty: 'medium',
  initialPuzzle: null,
  board: null,
  notes: null,
  notesMode: false,
  selected: null, // { row, col }
  serverConflicts: new Set(),
  startedAt: null,
  timerInterval: null,
  finished: false,
};

// DOM Elements
const views = {
  lobby: document.getElementById('lobby-view'),
  waiting: document.getElementById('waiting-view'),
  game: document.getElementById('game-view'),
};

const lobbyError = document.getElementById('lobby-error');
const roomPill = document.getElementById('room-pill');
const topbarRoomCode = document.getElementById('topbar-room-code');
const topbarDifficulty = document.getElementById('topbar-difficulty');
const waitingRoomCode = document.getElementById('waiting-room-code');
const waitingDifficulty = document.getElementById('waiting-difficulty');
const boardEl = document.getElementById('sudoku-board');
const matchTimerEl = document.getElementById('match-timer');
const waitingFinishBanner = document.getElementById('waiting-finish-banner');
const resultsModal = document.getElementById('results-modal');
const rematchStatus = document.getElementById('rematch-status');
const themeToggleBtn = document.getElementById('theme-toggle');
const notesToggleBtn = document.getElementById('notes-toggle-btn');
const connectionBanner = document.getElementById('connection-banner');
const connectionBannerText = document.getElementById('connection-banner-text');
const reconnectBtn = document.getElementById('reconnect-btn');
const rejoinBanner = document.getElementById('rejoin-banner');
const rejoinRoomCodeEl = document.getElementById('rejoin-room-code');

function saveSession(session) {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Storage unavailable
  }
}

function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.roomCode && parsed.playerToken) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function clearSession() {
  try {
    const existing = loadSession();
    if (existing?.roomCode) {
      localStorage.removeItem(`${NOTES_KEY_PREFIX}${existing.roomCode}`);
    }
    if (state.roomCode) {
      localStorage.removeItem(`${NOTES_KEY_PREFIX}${state.roomCode}`);
    }
    localStorage.removeItem(SESSION_KEY);
  } catch {
    // Storage unavailable
  }
}

function saveNotes() {
  if (!state.roomCode || !state.notes) return;
  try {
    const serialized = state.notes.map((row) => row.map((cellSet) => [...cellSet]));
    localStorage.setItem(`${NOTES_KEY_PREFIX}${state.roomCode}`, JSON.stringify(serialized));
  } catch {
    // Storage unavailable
  }
}

function loadNotes(roomCode) {
  try {
    const raw = localStorage.getItem(`${NOTES_KEY_PREFIX}${roomCode}`);
    if (!raw) return createEmptyNotes();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length !== 9) return createEmptyNotes();
    return parsed.map((row) =>
      Array.isArray(row) && row.length === 9
        ? row.map((arr) => new Set(Array.isArray(arr) ? arr : []))
        : Array.from({ length: 9 }, () => new Set())
    );
  } catch {
    return createEmptyNotes();
  }
}

function applyTheme(theme) {
  const normalized = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', normalized);
  localStorage.setItem('sudoku-theme', normalized);
  themeToggleBtn.textContent = normalized === 'dark' ? '☀️ Light' : '🌙 Dark';
}

applyTheme(localStorage.getItem('sudoku-theme') || 'light');
themeToggleBtn.addEventListener('click', () => {
  const current = document.documentElement.getAttribute('data-theme');
  applyTheme(current === 'dark' ? 'light' : 'dark');
});

function createEmptyNotes() {
  return Array.from({ length: 9 }, () => Array.from({ length: 9 }, () => new Set()));
}

function setNotesMode(enabled) {
  state.notesMode = enabled;
  notesToggleBtn.classList.toggle('active', enabled);
  notesToggleBtn.setAttribute('aria-pressed', String(enabled));
  notesToggleBtn.innerHTML = enabled
    ? '✏️ Notes: ON <span class="shortcut-hint">(N)</span>'
    : '✏️ Notes: OFF <span class="shortcut-hint">(N)</span>';
}

notesToggleBtn.addEventListener('click', () => {
  setNotesMode(!state.notesMode);
});

function showView(name) {
  Object.entries(views).forEach(([key, el]) => {
    el.classList.toggle('active', key === name);
  });
}

function showLobbyError(msg) {
  lobbyError.textContent = msg;
  lobbyError.classList.remove('hidden');
}

function clearLobbyError() {
  lobbyError.textContent = '';
  lobbyError.classList.add('hidden');
}

function formatTime(ms) {
  if (ms == null) return '--:--';
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const secs = String(totalSec % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

function startTimer() {
  stopTimer();
  state.timerInterval = setInterval(() => {
    if (!state.startedAt || state.finished) return;
    matchTimerEl.textContent = formatTime(Date.now() - state.startedAt);
  }, 250);
}

function stopTimer() {
  if (state.timerInterval) {
    clearInterval(state.timerInterval);
    state.timerInterval = null;
  }
}

function computeLocalConflicts(board) {
  const conflicts = new Set();
  for (let r = 0; r < 9; r += 1) {
    for (let c = 0; c < 9; c += 1) {
      const val = board[r][c];
      if (!val) continue;
      for (let i = 0; i < 9; i += 1) {
        if (i !== c && board[r][i] === val) {
          conflicts.add(`${r},${c}`);
          conflicts.add(`${r},${i}`);
        }
        if (i !== r && board[i][c] === val) {
          conflicts.add(`${r},${c}`);
          conflicts.add(`${i},${c}`);
        }
      }
      const br = Math.floor(r / 3) * 3;
      const bc = Math.floor(c / 3) * 3;
      for (let rr = br; rr < br + 3; rr += 1) {
        for (let cc = bc; cc < bc + 3; cc += 1) {
          if ((rr !== r || cc !== c) && board[rr][cc] === val) {
            conflicts.add(`${r},${c}`);
            conflicts.add(`${rr},${cc}`);
          }
        }
      }
    }
  }
  return conflicts;
}

function isPeer(r1, c1, r2, c2) {
  if (r1 === r2 && c1 === c2) return false;
  if (r1 === r2 || c1 === c2) return true;
  return Math.floor(r1 / 3) === Math.floor(r2 / 3) && Math.floor(c1 / 3) === Math.floor(c2 / 3);
}

function updateRemainingCounts() {
  if (!state.board) return;
  const counts = Array(10).fill(0);
  for (let r = 0; r < 9; r += 1) {
    for (let c = 0; c < 9; c += 1) {
      const val = state.board[r][c];
      if (val >= 1 && val <= 9) {
        counts[val] += 1;
      }
    }
  }

  for (let num = 1; num <= 9; num += 1) {
    const remaining = Math.max(0, 9 - counts[num]);
    const remEl = document.getElementById(`rem-${num}`);
    if (remEl) {
      remEl.textContent = String(remaining);
    }
    const btn = document.querySelector(`.num-btn[data-num="${num}"]`);
    if (btn) {
      btn.classList.toggle('completed', remaining === 0);
    }
  }
}

function renderBoard(flashWrongCell = null) {
  boardEl.innerHTML = '';
  const sel = state.selected;
  const selectedVal = sel ? state.board[sel.row][sel.col] : 0;
  const conflicts = computeLocalConflicts(state.board);
  state.serverConflicts.forEach((k) => conflicts.add(k));

  for (let r = 0; r < 9; r += 1) {
    for (let c = 0; c < 9; c += 1) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cell';
      btn.dataset.row = String(r);
      btn.dataset.col = String(c);

      const val = state.board[r][c];
      const isGiven = state.initialPuzzle[r][c] !== 0;

      if (isGiven) btn.classList.add('given');
      if (val !== 0) {
        btn.textContent = String(val);
      } else if (state.notes && state.notes[r][c].size > 0) {
        const notesGrid = document.createElement('div');
        notesGrid.className = 'cell-notes';
        for (let n = 1; n <= 9; n += 1) {
          const span = document.createElement('span');
          span.className = 'note-digit';
          if (state.notes[r][c].has(n)) {
            span.textContent = String(n);
            if (selectedVal !== 0 && n === selectedVal) {
              span.classList.add('same-note');
            }
          }
          notesGrid.appendChild(span);
        }
        btn.appendChild(notesGrid);
      }

      if (sel) {
        if (sel.row === r && sel.col === c) {
          btn.classList.add('selected');
        } else {
          if (isPeer(sel.row, sel.col, r, c)) {
            btn.classList.add('peer');
          }
          if (selectedVal !== 0 && val === selectedVal) {
            btn.classList.add('same-number');
          }
        }
      }

      if (conflicts.has(`${r},${c}`)) {
        btn.classList.add('conflict');
      }

      if (flashWrongCell && flashWrongCell.row === r && flashWrongCell.col === c) {
        btn.classList.add('wrong-flash');
      }

      btn.addEventListener('click', () => {
        state.selected = { row: r, col: c };
        renderBoard();
      });

      boardEl.appendChild(btn);
    }
  }

  updateRemainingCounts();
}

function updatePlayerCard(prefix, summary) {
  document.getElementById(`${prefix}-name`).textContent =
    prefix === 'me' ? `${summary.name} (You)` : summary.name;
  document.getElementById(`${prefix}-progress-bar`).style.width = `${summary.progress}%`;
  document.getElementById(`${prefix}-progress-text`).textContent = `${summary.progress}%`;
  document.getElementById(`${prefix}-mistakes`).textContent = String(summary.mistakes);
  document.getElementById(`${prefix}-score`).textContent = String(summary.score);

  const statusEl = document.getElementById(`${prefix}-status`);
  statusEl.classList.remove('done', 'forfeit', 'reconnecting');
  if (summary.forfeited) {
    statusEl.textContent = 'Forfeited';
    statusEl.classList.add('forfeit');
  } else if (summary.finished) {
    statusEl.textContent = 'Finished';
    statusEl.classList.add('done');
  } else if (summary.connected === false) {
    statusEl.textContent = 'Reconnecting...';
    statusEl.classList.add('reconnecting');
  } else {
    statusEl.textContent = 'Playing';
  }
}

function clearPeerNotes(row, col, num) {
  if (!state.notes || num < 1 || num > 9) return;
  for (let r = 0; r < 9; r += 1) {
    for (let c = 0; c < 9; c += 1) {
      if (isPeer(row, col, r, c)) {
        state.notes[r][c].delete(num);
      }
    }
  }
  saveNotes();
}

function submitDigit(num) {
  if (state.finished || !state.selected) return;
  const { row, col } = state.selected;
  if (state.initialPuzzle[row][col] !== 0) return;

  if (state.notesMode && num !== 0) {
    if (state.board[row][col] !== 0) return;
    if (state.notes[row][col].has(num)) {
      state.notes[row][col].delete(num);
    } else {
      state.notes[row][col].add(num);
    }
    saveNotes();
    renderBoard();
    return;
  }

  if (num === 0 && state.board[row][col] === 0 && state.notes[row][col].size > 0) {
    state.notes[row][col].clear();
    saveNotes();
    renderBoard();
    return;
  }

  state.board[row][col] = num;
  if (num !== 0) {
    state.notes[row][col].clear();
    saveNotes();
  }
  renderBoard();

  socket.emit('game:move', { row, col, value: num }, (res) => {
    if (!res || res.error) return;
    state.serverConflicts = new Set(res.conflicts || []);
    updatePlayerCard('me', res.playerSummary);

    if (res.valid && num !== 0) {
      clearPeerNotes(row, col, num);
    }

    if (res.playerSummary.finished) {
      state.finished = true;
      stopTimer();
      matchTimerEl.textContent = formatTime(res.playerSummary.finishTimeMs);
      waitingFinishBanner.classList.remove('hidden');
    }

    renderBoard(!res.valid && num !== 0 ? { row, col } : null);
  });
}

// Lobby Form Handlers
document.getElementById('create-form').addEventListener('submit', (e) => {
  e.preventDefault();
  clearLobbyError();
  const name = document.getElementById('create-name').value.trim();
  const difficulty = document.getElementById('create-difficulty').value;

  socket.emit('room:create', { name, difficulty }, (res) => {
    if (!res || res.error) {
      showLobbyError(res?.error || 'Could not create room.');
      return;
    }
    state.playerId = res.playerId;
    state.playerToken = res.playerToken;
    state.playerName = name;
    state.roomCode = res.roomCode;
    state.difficulty = res.difficulty;

    saveSession({
      roomCode: res.roomCode,
      playerToken: res.playerToken,
      playerName: name,
    });
    rejoinBanner.classList.add('hidden');

    waitingRoomCode.textContent = res.roomCode;
    waitingDifficulty.textContent = res.difficulty;
    topbarRoomCode.textContent = res.roomCode;
    topbarDifficulty.textContent = res.difficulty;
    roomPill.classList.remove('hidden');
    showView('waiting');
  });
});

document.getElementById('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  clearLobbyError();
  const name = document.getElementById('join-name').value.trim();
  const roomCode = document.getElementById('join-code').value.trim().toUpperCase();
  const saved = loadSession();
  const playerToken = saved && saved.roomCode === roomCode ? saved.playerToken : undefined;

  socket.emit('room:join', { roomCode, name, playerToken }, (res) => {
    if (!res || res.error) {
      showLobbyError(res?.error || 'Could not join room.');
      return;
    }
    if (res.rejoined) {
      applyRejoinState(res);
      return;
    }
    state.playerId = res.playerId;
    state.playerToken = res.playerToken;
    state.playerName = name;
    state.roomCode = res.roomCode;

    saveSession({
      roomCode: res.roomCode,
      playerToken: res.playerToken,
      playerName: name,
    });
    rejoinBanner.classList.add('hidden');
  });
});

document.getElementById('copy-code-btn').addEventListener('click', async () => {
  if (!state.roomCode) return;
  try {
    await navigator.clipboard.writeText(state.roomCode);
    const btn = document.getElementById('copy-code-btn');
    btn.textContent = 'Copied!';
    setTimeout(() => {
      btn.textContent = 'Copy Code';
    }, 1500);
  } catch {
    // Clipboard unavailable
  }
});

// Numpad & Erase
document.querySelectorAll('.num-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    submitDigit(Number(btn.dataset.num));
  });
});

document.getElementById('erase-btn').addEventListener('click', () => {
  submitDigit(0);
});

document.getElementById('forfeit-btn').addEventListener('click', () => {
  if (state.finished) return;
  socket.emit('game:forfeit', (res) => {
    if (res?.ok) {
      state.finished = true;
      stopTimer();
      updatePlayerCard('me', res.playerSummary);
      waitingFinishBanner.textContent = 'You forfeited. Waiting for opponent to finish...';
      waitingFinishBanner.classList.remove('hidden');
    }
  });
});

// Keyboard support
document.addEventListener('keydown', (e) => {
  if (!views.game.classList.contains('active') || state.finished) return;
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;

  if (e.key === 'n' || e.key === 'N') {
    e.preventDefault();
    setNotesMode(!state.notesMode);
    return;
  }
  if (e.key >= '1' && e.key <= '9') {
    e.preventDefault();
    submitDigit(Number(e.key));
    return;
  }
  if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') {
    e.preventDefault();
    submitDigit(0);
    return;
  }

  if (!state.selected) {
    state.selected = { row: 0, col: 0 };
    renderBoard();
    return;
  }

  let { row, col } = state.selected;
  if (e.key === 'ArrowUp') row = (row + 8) % 9;
  else if (e.key === 'ArrowDown') row = (row + 1) % 9;
  else if (e.key === 'ArrowLeft') col = (col + 8) % 9;
  else if (e.key === 'ArrowRight') col = (col + 1) % 9;
  else return;

  e.preventDefault();
  state.selected = { row, col };
  renderBoard();
});

// Rematch & Leave
document.getElementById('rematch-btn').addEventListener('click', () => {
  socket.emit('game:rematch', (res) => {
    if (res?.error) {
      rematchStatus.textContent = res.error;
      rematchStatus.classList.remove('hidden');
      return;
    }
    if (!res.ready) {
      rematchStatus.textContent = 'Waiting for opponent to accept rematch...';
      rematchStatus.classList.remove('hidden');
    }
  });
});

function leaveToLobby() {
  clearSession();
  socket.emit('room:leave', () => {
    window.location.reload();
  });
}

document.getElementById('leave-btn').addEventListener('click', leaveToLobby);
document.getElementById('waiting-leave-btn').addEventListener('click', leaveToLobby);

function renderResultsModal(results) {
  state.finished = true;
  stopTimer();
  waitingFinishBanner.classList.add('hidden');

  const titleEl = document.getElementById('results-title');
  const badgeEl = document.getElementById('results-badge');
  const calloutEl = document.getElementById('results-mistakes-callout');
  const compEl = document.getElementById('results-comparison');

  if (results.isTie) {
    badgeEl.textContent = 'Draw';
    titleEl.textContent = "It's a Tie!";
  } else {
    const winner = results.players.find((p) => p.id === results.winnerId);
    const iWon = winner && winner.id === state.playerId;
    badgeEl.textContent = iWon ? 'Victory' : 'Match Complete';
    titleEl.textContent = `${winner?.name || 'Winner'} Wins!`;
  }

  if (results.moreMistakes.diff === 0) {
    calloutEl.textContent = `Equal mistakes: both players made ${results.moreMistakes.count} mistake(s).`;
  } else {
    calloutEl.textContent = `${results.moreMistakes.name} made more mistakes (${results.moreMistakes.count}, +${results.moreMistakes.diff} more).`;
  }

  compEl.innerHTML = results.players
    .map((p) => {
      const isWinner = !results.isTie && p.id === results.winnerId;
      const isMe = p.id === state.playerId;
      return `
        <div class="result-col ${isWinner ? 'winner-col' : ''}">
          <h3>${p.name}${isMe ? ' (You)' : ''}</h3>
          <div class="result-row">
            <span>Score</span>
            <strong>${p.score}</strong>
          </div>
          <div class="result-row">
            <span>Mistakes</span>
            <strong class="mistake-num">${p.mistakes}</strong>
          </div>
          <div class="result-row">
            <span>Time</span>
            <strong>${formatTime(p.finishTimeMs)}</strong>
          </div>
          <div class="result-row">
            <span>Status</span>
            <strong>${p.forfeited ? 'Forfeited' : 'Solved'}</strong>
          </div>
        </div>
      `;
    })
    .join('');

  resultsModal.classList.remove('hidden');
}

function applyRejoinState(data) {
  state.playerId = data.playerId;
  state.playerToken = data.playerToken;
  state.roomCode = data.roomCode;
  state.difficulty = data.difficulty;

  const me = data.players.find((p) => p.id === state.playerId) || data.players[0];
  state.playerName = me?.name || state.playerName;
  saveSession({
    roomCode: data.roomCode,
    playerToken: data.playerToken,
    playerName: state.playerName,
  });

  rejoinBanner.classList.add('hidden');
  connectionBanner.classList.add('hidden');
  topbarRoomCode.textContent = data.roomCode;
  topbarDifficulty.textContent = data.difficulty;
  roomPill.classList.remove('hidden');

  if (data.status === 'waiting') {
    waitingRoomCode.textContent = data.roomCode;
    waitingDifficulty.textContent = data.difficulty;
    showView('waiting');
    return;
  }

  state.initialPuzzle = data.puzzle.map((r) => [...r]);
  state.board = data.board.map((r) => [...r]);
  state.notes = loadNotes(data.roomCode);
  state.selected = state.selected || { row: 0, col: 0 };
  state.serverConflicts = new Set(data.serverConflicts || []);
  state.startedAt = data.startedAt;
  state.finished = Boolean(me?.finished || data.status === 'finished');

  const opp = data.players.find((p) => p.id !== me.id) || data.players[1];
  updatePlayerCard('me', me);
  if (opp) updatePlayerCard('opp', opp);

  showView('game');
  renderBoard();

  if (data.status === 'finished' && data.results) {
    matchTimerEl.textContent = formatTime(me?.finishTimeMs);
    renderResultsModal(data.results);
    if (data.rematchRequestedByOpponent) {
      rematchStatus.textContent = 'Opponent wants a rematch! Click "Play Again" to start.';
      rematchStatus.classList.remove('hidden');
    }
    return;
  }

  resultsModal.classList.add('hidden');
  rematchStatus.classList.add('hidden');

  if (me?.finished) {
    stopTimer();
    matchTimerEl.textContent = formatTime(me.finishTimeMs);
    waitingFinishBanner.textContent = me.forfeited
      ? 'You forfeited. Waiting for opponent to finish...'
      : 'You finished! Waiting for your opponent to finish so we can compare mistakes, time, and score...';
    waitingFinishBanner.classList.remove('hidden');
  } else {
    waitingFinishBanner.classList.add('hidden');
    startTimer();
  }
}

function attemptRejoin(session) {
  if (!session?.roomCode) return;
  socket.emit(
    'room:rejoin',
    {
      roomCode: session.roomCode,
      playerToken: session.playerToken,
      name: session.playerName,
    },
    (res) => {
      if (!res || res.error) {
        clearSession();
        rejoinBanner.classList.add('hidden');
        if (state.roomCode) {
          showLobbyError(res?.error || 'Room expired.');
          state.roomCode = null;
          state.playerToken = null;
          roomPill.classList.add('hidden');
          showView('lobby');
        }
        return;
      }
      applyRejoinState(res);
    }
  );
}

reconnectBtn.addEventListener('click', () => {
  connectionBannerText.textContent = 'Reconnecting...';
  reconnectBtn.disabled = true;
  if (!socket.connected) {
    socket.connect();
  } else {
    const activeSession =
      state.roomCode && state.playerToken
        ? { roomCode: state.roomCode, playerToken: state.playerToken, playerName: state.playerName }
        : loadSession();
    attemptRejoin(activeSession);
  }
});

document.getElementById('rejoin-btn').addEventListener('click', () => {
  const saved = loadSession();
  if (saved) attemptRejoin(saved);
});

document.getElementById('dismiss-rejoin-btn').addEventListener('click', () => {
  clearSession();
  rejoinBanner.classList.add('hidden');
});

// Socket Listeners
socket.on('connect', () => {
  connectionBanner.classList.add('hidden');
  reconnectBtn.disabled = false;
  connectionBannerText.textContent = 'Connection lost. Reconnecting...';

  if (state.roomCode && state.playerToken) {
    attemptRejoin({
      roomCode: state.roomCode,
      playerToken: state.playerToken,
      playerName: state.playerName,
    });
    return;
  }

  const saved = loadSession();
  if (saved) {
    rejoinRoomCodeEl.textContent = saved.roomCode;
    rejoinBanner.classList.remove('hidden');
    attemptRejoin(saved);
  }
});

socket.on('disconnect', () => {
  if (state.roomCode && !views.lobby.classList.contains('active')) {
    connectionBannerText.textContent = 'Connection lost. Reconnecting...';
    reconnectBtn.disabled = false;
    connectionBanner.classList.remove('hidden');
  }
});

socket.on('game:start', (data) => {
  state.roomCode = data.roomCode;
  state.difficulty = data.difficulty;
  state.initialPuzzle = data.puzzle.map((r) => [...r]);
  state.board = data.puzzle.map((r) => [...r]);
  state.notes = createEmptyNotes();
  saveNotes();
  setNotesMode(false);
  state.selected = { row: 0, col: 0 };
  state.serverConflicts = new Set();
  state.startedAt = data.startedAt || Date.now();
  state.finished = false;

  topbarRoomCode.textContent = data.roomCode;
  topbarDifficulty.textContent = data.difficulty;
  roomPill.classList.remove('hidden');
  rejoinBanner.classList.add('hidden');
  waitingFinishBanner.textContent =
    'You finished! Waiting for your opponent to finish so we can compare mistakes, time, and score...';
  waitingFinishBanner.classList.add('hidden');
  resultsModal.classList.add('hidden');
  rematchStatus.classList.add('hidden');

  const me = data.players.find((p) => p.id === state.playerId) || data.players[0];
  const opp = data.players.find((p) => p.id !== me.id) || data.players[1];
  updatePlayerCard('me', me);
  updatePlayerCard('opp', opp);

  showView('game');
  renderBoard();
  startTimer();
});

socket.on('game:opponentUpdate', (oppSummary) => {
  updatePlayerCard('opp', oppSummary);
});

socket.on('game:opponentConnection', ({ connected }) => {
  const statusEl = document.getElementById('opp-status');
  if (statusEl.classList.contains('done') || statusEl.classList.contains('forfeit')) {
    return;
  }
  statusEl.classList.remove('reconnecting');
  if (!connected) {
    statusEl.textContent = 'Reconnecting...';
    statusEl.classList.add('reconnecting');
  } else {
    statusEl.textContent = 'Playing';
  }
});

socket.on('game:opponentDisconnected', () => {
  const statusEl = document.getElementById('opp-status');
  statusEl.textContent = 'Disconnected';
  statusEl.classList.remove('done', 'reconnecting');
  statusEl.classList.add('forfeit');
});

socket.on('game:rematchRequested', () => {
  rematchStatus.textContent = 'Opponent wants a rematch! Click "Play Again" to start.';
  rematchStatus.classList.remove('hidden');
});

socket.on('game:results', (results) => {
  renderResultsModal(results);
});
