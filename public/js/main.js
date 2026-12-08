// Entry point
import { gameIdFromHash, getCurrentGameId, connect, join, send } from './api.js';
import { state, setWebSocket } from './state.js';
import { showGame, hideGame, updateGameStats } from './ui.js';
import { buildBoard, updateOwners, updateTokens } from './board.js';
import { updateMoneybar, updateQuickStats, updateEventLog } from './hud.js';
import { initChatUI } from './chat.js';
import { renderDice } from './dice.js';
import { rollDice, buyProperty } from './actions.js';
import { whoAmI, login, logout } from './auth.js';
import { initVideoChat, handleWebRTCMessage } from './video-chat.js';
import { initBoardLogoCycling } from './board-logo.js';
import { initStartGame } from './start-game.js';

// Expose state for debugging
window.__state = state;

// Initialize game room ID display
function initGameRoomDisplay() {
  const roomIdEl = document.getElementById('game-room-id');
  const copyBtn = document.getElementById('copy-room-link');

  // Get or generate game ID from hash
  const gameId = gameIdFromHash();

  if (roomIdEl) {
    roomIdEl.textContent = gameId;
  }

  if (copyBtn) {
    copyBtn.onclick = async () => {
      const url = window.location.href;
      try {
        await navigator.clipboard.writeText(url);
        copyBtn.textContent = '✅ Copied!';
        setTimeout(() => { copyBtn.textContent = '📋 Copy Invite Link'; }, 2000);
      } catch (e) {
        // Fallback for older browsers
        const input = document.createElement('input');
        input.value = url;
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        document.body.removeChild(input);
        copyBtn.textContent = '✅ Copied!';
        setTimeout(() => { copyBtn.textContent = '📋 Copy Invite Link'; }, 2000);
      }
    };
  }
}

// Initialize on page load
initGameRoomDisplay();

const rollDiceBtn = document.getElementById('nextbutton');
const startButton = document.getElementById('startbutton');

function ensureConnStatus() {
  let el = document.getElementById('connstatus');
  if (!el) {
    el = document.createElement('div');
    el.id = 'connstatus';
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  return el;
}

function showStatus(msg) {
  const el = ensureConnStatus();
  el.textContent = msg;
  el.style.display = 'block';
}

function hideStatus() {
  const el = ensureConnStatus();
  el.style.display = 'none';
}

function onOpen() {
  const url = new URL(window.location.href);
  const spectate = url.searchParams.get('spectate') === '1';
  if (!spectate) {
    const playerName = document.getElementById('player1name').value;
    const playerColor = document.getElementById('player1color').value;
    const edition = (document.getElementById('edition')?.value) || 'classic';
    join(playerName, playerColor, edition);
  } else {
    // Hide controls when spectating
    const controlDiv = document.getElementById('control');
    if (controlDiv) controlDiv.style.display = 'none';
  }
}

function onWelcome(payload) {
  // payload.id is stored in state by api.js; nothing extra here.
  hideStatus(); // connected
  // The game state can arrive before we know which seat is ours (rejoining after a reload),
  // so redraw once the seat is known; otherwise our own turn shows no buttons.
  if (window.__state?.lastGameState) onState(window.__state.lastGameState);
}

function onState(gameState) {
  if (!state.boardBuilt && Array.isArray(gameState.squares) && gameState.squares.length === 40) {
    buildBoard(gameState.squares);
  }
  updateMoneybar(gameState);
  renderDice(gameState.dice);
  updateQuickStats(gameState);
  updateOwners(gameState);
  updateTokens(gameState);
  updateEventLog(gameState);
  updateGameStats(gameState);
  // cache
  window.__state.lastGameState = gameState;

  // Handle WebRTC messages
  if (gameState.type && (gameState.type.startsWith('PEER_') ||
                         gameState.type.startsWith('WEBRTC_') ||
                         gameState.type === 'EXISTING_VIDEO_PEERS')) {
    handleWebRTCMessage(gameState);
  }

  // Live trade UI updates if modal open
  const tradeModal = document.getElementById('trademodal');
  if (tradeModal && tradeModal.style.display !== 'none') {
    refreshTradeModal(gameState);
  }

  // Presence update
  if (gameState._presence) {
    const p = document.getElementById('presence');
    if (p) {
      const { players = 0, spectators = 0 } = gameState._presence;
      p.textContent = `${players} online${spectators ? ` · ${spectators} watching` : ''}`;
    }
  }

  // Game over overlay
  if (gameState.status === 'finished') {
    const overlay = document.getElementById('gameover');
    const winner = gameState.players.find(p => p.id === gameState.winnerId);
    if (overlay) {
      document.getElementById('gameover-winner').textContent = winner ? `${winner.name} wins!` : 'Game finished.';
      // Final standings by money desc
      const standings = [...gameState.players].sort((a,b)=> (b.money||0)-(a.money||0));
      const box = document.getElementById('final-standings');
      if (box) {
        box.replaceChildren(...standings.map(p => {
          const row = document.createElement('div');
          row.textContent = `${p.name}: $${p.money}${p.bankrupt ? ' (bankrupt)' : ''}`;
          return row;
        }));
      }
      overlay.style.display = 'block';
      const newBtn = document.getElementById('newgamebtn');
      if (newBtn) newBtn.onclick = () => { window.location.hash = ''; window.location.reload(); };
    }
  }

  // Enable roll button for current player ONLY when in rolling state
  const rollDiceBtn = document.getElementById('nextbutton');
  if (state.playerId !== undefined) {
    // Disable if not current player OR if not in rolling state
    const isMyTurn = gameState.currentPlayerId === state.playerId;
    const canRoll = gameState.turnState === 'rolling' || gameState.turnState === undefined;
    rollDiceBtn.disabled = !isMyTurn || !canRoll;
    // Jail options before rolling
    const me = gameState.players.find(p => p.id === state.playerId);
    const inJailNow = !!(isMyTurn && canRoll && me?.inJail);
    const payFineBtn = document.getElementById('payjailfine');
    const jailCardBtn = document.getElementById('usejailcard');
    if (payFineBtn) {
      payFineBtn.style.display = inJailNow ? '' : 'none';
      payFineBtn.disabled = !inJailNow || (me?.money ?? 0) < 50;
    }
    if (jailCardBtn) {
      const hasCard = !!(me?.chanceJailCard || me?.communityChestJailCard);
      jailCardBtn.style.display = inJailNow && hasCard ? '' : 'none';
    }
  } else {
    rollDiceBtn.disabled = true;
  }

  updateActions(gameState);

  // If this is the first state we received after Start, ensure status is hidden
  hideStatus();
}

// Show only the moves that make sense right now, and say whose turn it is.
let lastAuctionKey = null;
function updateActions(gs) {
  const me = gs.players.find(p => p.id === state.playerId);
  const current = gs.players.find(p => p.id === gs.currentPlayerId);
  const finished = gs.status === 'finished';
  const myTurn = !!me && !me.bankrupt && !finished && gs.currentPlayerId === state.playerId;
  const ts = gs.turnState;
  const rolling = ts === 'rolling' || ts === undefined;
  const landed = myTurn && ts === 'LandedOnUnownedProperty';
  const show = (id, on) => { const el = document.getElementById(id); if (el) el.hidden = !on; };

  show('nextbutton', myTurn && rolling);
  show('buy-btn', landed);
  show('startauction', landed || !!gs.auction);
  show('endturn', myTurn && (ts === 'ended' || ts === 'acting'));

  const buy = document.getElementById('buy-btn');
  if (buy && landed) {
    const sq = gs.squares[me.position];
    buy.value = sq?.price ? `Buy for $${sq.price}` : 'Buy';
    buy.disabled = (me.money ?? 0) < (sq?.price ?? 0);
  }
  const auctionBtn = document.getElementById('startauction');
  if (auctionBtn) auctionBtn.value = gs.auction ? 'View auction' : 'Auction';

  const hint = document.getElementById('turn-hint');
  if (hint) {
    let text = '';
    if (finished) text = 'Game over.';
    else if (gs.auction) text = `${gs.squares[gs.auction.squareId]?.name || 'A property'} is up for auction.`;
    else if (myTurn && rolling) text = me.inJail ? "You're in jail. Roll for doubles or pay your way out." : 'Your turn. Roll the dice!';
    else if (landed) text = `Buy ${gs.squares[me.position]?.name || 'it'} or put it up for auction.`;
    else if (myTurn) text = 'Build, trade, or end your turn.';
    else if (me?.bankrupt) text = "You're bankrupt. Watching the rest of the game.";
    else if (current) text = `Waiting for ${current.name}…`;
    hint.textContent = text;
  }

  // Everyone can bid, so open the auction for each player once when it starts
  const key = gs.auction ? `${gs.turn}-${gs.auction.squareId}` : null;
  if (key && key !== lastAuctionKey && me && !me.bankrupt) openAuctionModal();
  lastAuctionKey = key;
}

function onError(err) {
  console.error('Server error:', err);
  showStatus(`Connection error. ${err?.message || ''}`.trim());
}

function onClose() {
  console.log('Disconnected from WebSocket server.');
  showStatus('Connection lost.');
}

async function startGame() {
  // Allow special username to bypass login
  if (!window.__user) {
    const nameVal = (document.getElementById('player1name')?.value || '').trim();
    if (nameVal.toLowerCase() === 'whobcode13') {
      try { await (await import('./auth.js')).login('whobcode13'); await refreshAuth(); }
      catch {
        // If login endpoint not available, set local identity so join() carries it
        window.__user = 'whobcode13';
        const status = document.getElementById('authstatus');
        if (status) status.textContent = 'Signed in as whobcode13';
      }
    }
  }
  if (!window.__user) { openLogin(); return; }

  // Read preferences from sessionStorage (set by menu.html)
  const savedName = sessionStorage.getItem('playerName');
  const savedColor = sessionStorage.getItem('playerColor');
  const savedCount = sessionStorage.getItem('playerCount');
  const isHost = sessionStorage.getItem('isHost') === 'true';

  // Update form inputs with saved preferences
  const nameInput = document.getElementById('player1name');
  const colorInput = document.getElementById('player1color');
  if (savedName && nameInput) nameInput.value = savedName;
  if (savedColor && colorInput) colorInput.value = savedColor;

  // Store player count in window for the game to use
  window.__playerCount = savedCount ? parseInt(savedCount, 10) : null;
  window.__isHost = isHost;

  const id = gameIdFromHash();
  const ws = connect(id, { onWelcome, onState, onError, onClose, onOpen });
  setWebSocket(ws);
  // Show the board/controls immediately after clicking Start
  showGame();
  // Initialize board logo cycling
  initBoardLogoCycling();
  // Show connecting only after Start Game is clicked
  showStatus('Connecting…');
}

if (startButton) startButton.onclick = startGame;

if (rollDiceBtn) rollDiceBtn.onclick = rollDice;

// Wire up Buy and Trade buttons
const buyBtn = document.getElementById('buy-btn');
const tradeBtn = document.getElementById('trade-btn');
if (buyBtn) buyBtn.onclick = buyProperty;
if (tradeBtn) tradeBtn.onclick = openTrade;
const endTurnBtn = document.getElementById('endturn');
if (endTurnBtn) endTurnBtn.onclick = () => send('endTurn');
const payFineBtnEl = document.getElementById('payjailfine');
if (payFineBtnEl) payFineBtnEl.onclick = () => send('payJailFine');
const jailCardBtnEl = document.getElementById('usejailcard');
if (jailCardBtnEl) jailCardBtnEl.onclick = () => send('useJailCard');
const buildBtn = document.getElementById('build');
if (buildBtn) buildBtn.onclick = () => {
  const id = prompt('Build on which square id?');
  if (id) send('buildHouse', { squareId: parseInt(id, 10) });
};
const mortgageBtn = document.getElementById('mortgage');
if (mortgageBtn) mortgageBtn.onclick = () => {
  const id = prompt('Mortgage which square id?');
  if (id) send('mortgage', { squareId: parseInt(id, 10) });
};
const unmortgageBtn = document.getElementById('unmortgage');
if (unmortgageBtn) unmortgageBtn.onclick = () => {
  const id = prompt('Unmortgage which square id?');
  if (id) send('unmortgage', { squareId: parseInt(id, 10) });
};
const startAuctionBtn = document.getElementById('startauction');
if (startAuctionBtn) startAuctionBtn.onclick = () => {
  const gs = window.__state?.lastGameState;
  if (!gs) return;
  // You can only auction the unowned property you just landed on (same as declining to buy it).
  if (gs.currentPlayerId === state.playerId && gs.turnState === 'LandedOnUnownedProperty') {
    send('startAuction');
  }
  openAuctionModal();
};

function openAuctionModal() {
  const modal = document.getElementById('auctionmodal');
  if (!modal) return;
  modal.style.display = 'block';
  refreshAuction();
  document.getElementById('placebid').onclick = () => {
    const amt = parseInt(document.getElementById('bidamount').value || '0', 10) || 0;
    if (amt > 0) send('placeBid', { amount: amt });
  };
  document.getElementById('auctionclose').onclick = () => { modal.style.display = 'none'; };
}

function refreshAuction() {
  const modal = document.getElementById('auctionmodal');
  if (!modal || modal.style.display === 'none') return;
  const gs = window.__state?.lastGameState;
  const a = gs?.auction;
  const info = document.getElementById('auctioninfo');
  const timer = document.getElementById('auctiontimer');
  if (!a) { info.textContent = 'No auction in progress.'; timer.textContent = '--'; return; }
  const sq = gs.squares[a.squareId];
  const leader = a.highestBidderId !== undefined ? gs.players.find(p=>p.id===a.highestBidderId)?.name : 'None';
  info.textContent = `${sq.name} — highest bid $${a.highestBid || 0} by ${leader || 'None'}`;
  const remaining = Math.max(0, Math.floor(((a.endTime||0) - Date.now())/1000));
  timer.textContent = `${remaining}s`;
}

setInterval(refreshAuction, 1000);

// View Log toggle
const viewLogBtn = document.getElementById('viewlog');
if (viewLogBtn) {
  viewLogBtn.onclick = () => {
    const panel = document.getElementById('eventlog');
    if (!panel) return;
    const isShown = panel.style.display !== 'none';
    panel.style.display = isShown ? 'none' : 'block';
    viewLogBtn.value = isShown ? 'View Log' : 'Hide Log';
  };
}

// Auth wiring
let loginModal;
function openLogin() {
  loginModal = loginModal || document.getElementById('loginmodal');
  if (loginModal) loginModal.style.display = 'block';
}
function closeLogin() {
  if (loginModal) loginModal.style.display = 'none';
}

async function refreshAuth() {
  try {
    const res = await whoAmI();
    const status = document.getElementById('authstatus');
    const loginBtn = document.getElementById('loginbtn');
    const logoutBtn = document.getElementById('logoutbtn');
    window.__user = res.user || null;
    if (res.user) {
      const stats = res.stats ? ` — W:${res.stats.wins||0} L:${res.stats.losses||0} C:${res.stats.credits||0}` : '';
      if (status) status.textContent = `Signed in as ${res.user}${stats}`;
      if (loginBtn) loginBtn.style.display = 'none';
      if (logoutBtn) logoutBtn.style.display = '';
      const nameInput = document.getElementById('player1name');
      if (nameInput && !nameInput.value) nameInput.value = res.user;
    } else {
      if (status) status.textContent = 'Signed out';
      if (loginBtn) loginBtn.style.display = '';
      if (logoutBtn) logoutBtn.style.display = 'none';
    }
  } catch {}
}

window.addEventListener('DOMContentLoaded', async () => {
  await refreshAuth();

  // If user is logged in and there's no game hash, redirect to menu
  const hash = window.location.hash.slice(1);
  if (window.__user && !hash) {
    window.location.href = '/menu.html';
    return;
  }

  // If there's a game hash and user is logged in, auto-start the game
  if (window.__user && hash) {
    // Small delay to ensure everything is loaded
    setTimeout(() => startGame(), 100);
  }

  initChatUI();
  initVideoChat();
  initStartGame();

  const loginBtn = document.getElementById('loginbtn');
  const logoutBtn = document.getElementById('logoutbtn');
  const loginSubmit = document.getElementById('loginsubmit');
  const loginCancel = document.getElementById('logincancel');
  const signupBtn = document.getElementById('signupbtn');
  const loginEmailBtn = document.getElementById('loginemailbtn');
  const shareBtn = document.getElementById('sharelink');
  const minimizeVideoBtn = document.getElementById('minimize-video-btn');
  const magicLinkBtn = document.getElementById('magic-link-btn');
  const magicEmailInput = document.getElementById('magic-email');
  const magicLinkStatus = document.getElementById('magic-link-status');

  if (loginBtn) loginBtn.onclick = openLogin;
  if (logoutBtn) logoutBtn.onclick = async () => {
    // Stop video chat if active
    try {
      const videoModule = await import('./video-chat.js');
      if (videoModule.isVideoChatActive && videoModule.isVideoChatActive()) {
        videoModule.toggleVideo();
      }
    } catch {}
    // Close WebSocket connection
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.close();
    }
    // Logout from server
    await logout();
    await refreshAuth();
    // Return to start page by hiding game and showing setup
    hideGame();
    // Clear game state
    window.__state.boardBuilt = false;
    window.__state.lastGameState = undefined;
    window.__state.playerId = undefined;
    // Clear hash to get a fresh game next time
    window.location.hash = '';
  };
  if (loginSubmit) loginSubmit.onclick = async () => {
    const name = document.getElementById('loginname').value.trim();
    if (name) {
      await login(name);
      await refreshAuth();
      closeLogin();
      // Redirect to menu page after successful login
      window.location.href = '/menu.html';
    }
  };
  if (loginCancel) loginCancel.onclick = closeLogin;
  initCrewSignIn();
  if (signupBtn) signupBtn.onclick = async () => {
    const email = document.getElementById('email').value.trim();
    const username = document.getElementById('username').value.trim();
    const password = document.getElementById('password').value;
    if (email && username && password) {
      try {
        await (await import('./auth.js')).signup(email, username, password);
        await refreshAuth();
        alert('Account created! Please check your email to verify your account, then sign in.');
      } catch (err) {
        alert(err?.message || 'Sign up failed.');
      }
    }
  };
  if (loginEmailBtn) loginEmailBtn.onclick = async () => {
    const email = document.getElementById('email').value.trim();
    const password = document.getElementById('password').value;
    if (email && password) {
      try {
        await (await import('./auth.js')).loginEmail(email, password);
      } catch (err) {
        alert(err?.message || 'Sign in failed.');
        return;
      }
      await refreshAuth();
      closeLogin();
      // Redirect to menu page after successful login
      window.location.href = '/menu.html';
    }
  };
  if (shareBtn) shareBtn.onclick = async () => {
    const url = window.location.href;
    try { await navigator.clipboard.writeText(url); showStatus('Invite link copied.'); setTimeout(hideStatus, 1200);} catch {}
  };

  // Magic Link Authentication
  if (magicLinkBtn) magicLinkBtn.onclick = async () => {
    const email = magicEmailInput?.value?.trim();
    if (!email || !email.includes('@')) {
      if (magicLinkStatus) {
        magicLinkStatus.textContent = 'Please enter a valid email address';
        magicLinkStatus.style.color = '#dc3545';
      }
      return;
    }

    magicLinkBtn.disabled = true;
    magicLinkBtn.textContent = 'Sending...';
    if (magicLinkStatus) {
      magicLinkStatus.textContent = '';
    }

    try {
      const { requestMagicLink } = await import('./auth.js');
      const result = await requestMagicLink(email);
      if (magicLinkStatus) {
        magicLinkStatus.textContent = '✅ ' + (result.message || 'Check your email for the magic link!');
        magicLinkStatus.style.color = '#28a745';
      }
      magicLinkBtn.textContent = 'Link Sent!';
    } catch (e) {
      if (magicLinkStatus) {
        magicLinkStatus.textContent = '❌ ' + (e.message || 'Failed to send magic link');
        magicLinkStatus.style.color = '#dc3545';
      }
      magicLinkBtn.disabled = false;
      magicLinkBtn.textContent = 'Send Magic Link 🔐';
    }
  };

  // Video panel minimize toggle
  if (minimizeVideoBtn) {
    minimizeVideoBtn.onclick = () => {
      const videoPanel = document.getElementById('video-panel');
      const videoGrid = document.getElementById('video-grid');
      const videoControls = document.getElementById('video-controls');

      if (videoGrid.style.display === 'none') {
        videoGrid.style.display = 'grid';
        videoControls.style.display = 'flex';
        minimizeVideoBtn.textContent = '_';
        minimizeVideoBtn.title = 'Minimize';
      } else {
        videoGrid.style.display = 'none';
        videoControls.style.display = 'none';
        minimizeVideoBtn.textContent = '□';
        minimizeVideoBtn.title = 'Restore';
      }
    };
  }
});

// Trade UI
function openTrade() {
  const modal = document.getElementById('trademodal');
  if (!modal) return;
  refreshTradeModal(window.__state?.lastGameState);
  modal.style.display = 'block';
  document.getElementById('tradetarget').onchange = () => refreshTradeModal(window.__state?.lastGameState);
  document.getElementById('proposetrade').onclick = () => {
    const targetSel = document.getElementById('tradetarget');
    const offerProps = document.getElementById('offerProps');
    const requestProps = document.getElementById('requestProps');
    const to = parseInt(targetSel.value, 10);
    const offerMoney = parseInt(document.getElementById('offerMoney').value || '0', 10) || 0;
    const requestMoney = parseInt(document.getElementById('requestMoney').value || '0', 10) || 0;
    const offerPropsSel = Array.from(offerProps.selectedOptions).map(o => parseInt(o.value, 10));
    const requestPropsSel = Array.from(requestProps.selectedOptions).map(o => parseInt(o.value, 10));
    if (Number.isInteger(to)) {
      send('proposeTrade', {
        recipientId: to,
        offer: { money: offerMoney, properties: offerPropsSel, jailCards: 0 },
        request: { money: requestMoney, properties: requestPropsSel, jailCards: 0 }
      });
    }
  };
  document.getElementById('accepttrade').onclick = () => send('acceptTrade');
  document.getElementById('rejecttrade').onclick = () => send('rejectTrade');
  document.getElementById('tradeclose').onclick = () => { modal.style.display = 'none'; };
}

function refreshTradeModal(gs) {
  const modal = document.getElementById('trademodal');
  if (!modal || !gs) return;
  const targetSel = document.getElementById('tradetarget');
  const offerProps = document.getElementById('offerProps');
  const requestProps = document.getElementById('requestProps');
  // Keep what the player already picked: this runs on every game update while the modal is open
  const keepTarget = targetSel.value;
  const keepOffer = new Set(Array.from(offerProps.selectedOptions, o => o.value));
  const keepRequest = new Set(Array.from(requestProps.selectedOptions, o => o.value));
  targetSel.innerHTML = '';
  offerProps.innerHTML = '';
  requestProps.innerHTML = '';
  // Populate target list
  for (const p of gs.players) {
    if (p.id !== window.__state.playerId && !p.bankrupt) {
      const opt = document.createElement('option'); opt.value = p.id; opt.textContent = `${p.name} ($${p.money})`;
      targetSel.appendChild(opt);
    }
  }
  if (keepTarget && [...targetSel.options].some(o => o.value === keepTarget)) targetSel.value = keepTarget;
  const targetId = parseInt(targetSel.value, 10);
  // Group properties by owner and color
  const mine = gs.squares.filter(s => s.ownerId === window.__state.playerId);
  const theirs = gs.squares.filter(s => s.ownerId !== undefined && s.ownerId === targetId);
  const groupLabel = g => g?.replace('-', ' ') || 'misc';
  const addGrouped = (list, squares) => {
    const byGroup = new Map();
    for (const s of squares) {
      const k = s.group || 'other';
      if (!byGroup.has(k)) byGroup.set(k, []);
      byGroup.get(k).push(s);
    }
    for (const [g, arr] of byGroup.entries()) {
      const og = document.createElement('optgroup');
      og.label = groupLabel(g);
      for (const s of arr) {
        const houses = s.houses ? ` (${s.houses === 5 ? 'Hotel' : s.houses+' houses'})` : '';
        const opt = document.createElement('option');
        opt.value = s.id; opt.textContent = `${s.name}${houses}`;
        og.appendChild(opt);
      }
      list.appendChild(og);
    }
  };
  addGrouped(offerProps, mine);
  addGrouped(requestProps, theirs);
  for (const o of offerProps.options) o.selected = keepOffer.has(o.value);
  for (const o of requestProps.options) o.selected = keepRequest.has(o.value);
  // Accept/reject visibility
  const acceptBtn = document.getElementById('accepttrade');
  const rejectBtn = document.getElementById('rejecttrade');
  if (gs.trade && gs.trade.recipientId === window.__state.playerId) {
    acceptBtn.style.display = '';
    rejectBtn.style.display = '';
  } else {
    acceptBtn.style.display = 'none';
    rejectBtn.style.display = 'none';
  }
}


// Keep WebSocket alive
setInterval(() => { try { send('ping'); } catch {} }, 30000);

// Passphrase sign-in for the member group. The name a member signs in with is remembered
// on this device, so next time the passphrase alone gets them in.
function initCrewSignIn() {
  const pass = document.getElementById('crew-pass');
  const go = document.getElementById('crew-go');
  const pick = document.getElementById('crew-pick');
  const status = document.getElementById('crew-status');
  const remembered = document.getElementById('crew-remembered');
  if (!pass || !go || !pick || !status || !remembered) return;
  const KEY = 'crewName';

  const showRemembered = () => {
    const name = localStorage.getItem(KEY);
    remembered.hidden = !name;
    remembered.replaceChildren();
    if (!name) return;
    const b = document.createElement('b'); b.textContent = name;
    const change = document.createElement('a'); change.href = '#'; change.textContent = 'not you?';
    change.onclick = (e) => { e.preventDefault(); localStorage.removeItem(KEY); showRemembered(); };
    remembered.append('Signs you in as ', b, ' · ', change);
  };

  const signedIn = (name) => {
    localStorage.setItem(KEY, name);
    status.textContent = `Welcome, ${name}!`;
    window.location.href = '/menu.html';
  };

  const showRoster = (data) => {
    pick.replaceChildren();
    const members = data.members || [];
    if (members.length) {
      const label = document.createElement('div'); label.className = 'login-block-sub'; label.textContent = 'Who are you?';
      const names = document.createElement('div'); names.className = 'crew-names';
      for (const m of members) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.textContent = m;
        b.onclick = () => submit(m);
        names.append(b);
      }
      pick.append(label, names);
    }
    if (data.open > 0) {
      const label = document.createElement('div'); label.className = 'login-block-sub';
      label.textContent = members.length
        ? `New here? Pick your name (${data.open} of ${data.slots} spots left)`
        : `Pick your name (${data.open} of ${data.slots} spots left)`;
      const row = document.createElement('div'); row.className = 'login-row crew-row';
      const input = document.createElement('input'); input.type = 'text'; input.maxLength = 24; input.placeholder = 'your name'; input.autocapitalize = 'off'; input.spellcheck = false;
      const claim = document.createElement('button'); claim.type = 'button'; claim.className = 'btn btn-primary'; claim.textContent = 'Claim';
      const doClaim = () => { const v = input.value.trim(); if (v) submit(v); };
      claim.onclick = doClaim;
      input.onkeydown = (e) => { if (e.key === 'Enter') doClaim(); };
      row.append(input, claim);
      pick.append(label, row);
    } else if (!members.length) {
      pick.append('No spots are set up.');
    }
    pick.hidden = false;
  };

  let busy = false;
  async function submit(username = '') {
    const phrase = pass.value.trim();
    if (!phrase || busy) return;
    busy = true; go.disabled = true; status.textContent = '';
    try {
      const { crewSignIn } = await import('./auth.js');
      let data = await crewSignIn(phrase, username);
      if (data.ok && data.user) return signedIn(data.user);
      // A remembered name that no longer works: forget it and show the list instead.
      if (!data.ok && username && username === localStorage.getItem(KEY) && data.members) {
        localStorage.removeItem(KEY); showRemembered();
      }
      if (data.members) showRoster(data);
      if (!data.ok) status.textContent = data.error || 'Sign-in failed.';
    } catch {
      status.textContent = 'Sign-in failed. Check your connection.';
    } finally {
      busy = false; go.disabled = false;
    }
  }

  const start = () => submit(localStorage.getItem(KEY) || '');
  go.onclick = start;
  pass.onkeydown = (e) => { if (e.key === 'Enter') start(); };
  showRemembered();
}
