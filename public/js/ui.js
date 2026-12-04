// Simple UI helpers

export function showGame() {
  document.body.classList.add('in-game');
  const control = document.getElementById('control');
  if (control) control.style.display = '';
}

export function hideGame() {
  document.body.classList.remove('in-game');
  const videoPanel = document.getElementById('video-panel');
  if (videoPanel) videoPanel.style.display = 'none';
}

const PHASES = {
  rolling: 'Rolling',
  LandedOnUnownedProperty: 'Buy or auction',
  AuctionInProgress: 'Auction',
  acting: 'Managing',
  ended: 'Turn over',
};

export function updateGameStats(gameState) {
  if (!gameState) return;

  const turnEl = document.getElementById('stat-turn');
  const currentPlayerEl = document.getElementById('stat-current-player');
  const phaseEl = document.getElementById('stat-phase');
  const lastRollEl = document.getElementById('stat-last-roll');
  const bankerMsgEl = document.getElementById('banker-message');

  if (turnEl) turnEl.textContent = gameState.turn || 1;

  if (currentPlayerEl && gameState.players) {
    const currentPlayer = gameState.players.find(p => p.id === gameState.currentPlayerId);
    currentPlayerEl.textContent = currentPlayer ? currentPlayer.name : '-';
    currentPlayerEl.style.color = currentPlayer?.color || '';
  }

  if (phaseEl) {
    const phase = gameState.status === 'finished' ? 'Game over' : (PHASES[gameState.turnState] || gameState.turnState || 'Waiting');
    phaseEl.textContent = phase;
  }

  if (lastRollEl) {
    const dice = gameState.lastDice || gameState.dice;
    if (dice && dice[0] && dice[1]) {
      lastRollEl.textContent = `${dice[0]} + ${dice[1]} = ${dice[0] + dice[1]}${dice[0] === dice[1] ? ' (doubles)' : ''}`;
    }
  }

  if (bankerMsgEl) {
    const log = gameState.log || [];
    const lastLog = log[log.length - 1];
    if (lastLog) bankerMsgEl.textContent = lastLog;
  }
}
