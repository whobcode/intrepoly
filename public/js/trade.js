// Trades: building an offer, answering one, and seeing how it ended.
import { state } from './state.js';
import { send } from './api.js';
import { groupColor } from './icons.js';
import { edition } from './editions.js';

const $ = (id) => document.getElementById(id);
const RESULT_SHOWS_MS = 8000;

let answering = null;     // expiresAt of an offer we've just answered, so its card stays closed meanwhile
let seenResult;           // id of the last finished trade; undefined until the first game update
let proposing = false;    // sent an offer, waiting to see it accepted as valid
let hideTimer = 0;

// ---------- Building an offer ----------

export function openTrade() {
  problem('');
  refreshTradeModal(state.lastGameState);
  $('trademodal').style.display = 'block';
}

export function initTrade() {
  $('tradetarget').onchange = () => refreshTradeModal(state.lastGameState);
  $('tradeclose').onclick = () => { $('trademodal').style.display = 'none'; };
  $('proposetrade').onclick = () => {
    const recipientId = parseInt($('tradetarget').value, 10);
    if (!Number.isInteger(recipientId)) return;
    const side = (money, props) => ({
      money: parseInt($(money).value || '0', 10) || 0,
      properties: Array.from($(props).selectedOptions, (o) => parseInt(o.value, 10)),
      jailCards: 0,
    });
    problem('');
    proposing = true;
    send('proposeTrade', { recipientId, offer: side('offerMoney', 'offerProps'), request: side('requestMoney', 'requestProps') });
  };
}

function problem(text) {
  const el = $('trade-problem');
  el.textContent = text;
  el.hidden = !text;
}

/** The server refused our offer. */
export function showTradeProblem({ message }) {
  proposing = false;
  problem(message);
}

function closeBuilder() {
  proposing = false;
  $('trademodal').style.display = 'none';
  for (const id of ['offerMoney', 'requestMoney']) $(id).value = '0';
  for (const id of ['offerProps', 'requestProps']) $(id).selectedIndex = -1;
}

function refreshTradeModal(gs) {
  if (!gs) return;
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
    if (p.id !== state.playerId && !p.bankrupt) {
      const opt = document.createElement('option'); opt.value = p.id; opt.textContent = `${p.name} ($${p.money})`;
      targetSel.appendChild(opt);
    }
  }
  if (keepTarget && [...targetSel.options].some(o => o.value === keepTarget)) targetSel.value = keepTarget;
  const targetId = parseInt(targetSel.value, 10);
  // Group properties by owner and color
  const mine = gs.squares.filter(s => s.ownerId === state.playerId);
  const theirs = gs.squares.filter(s => s.ownerId !== undefined && s.ownerId === targetId);
  const groupLabel = g => g === 'railroad' ? `${edition().ride}s` : g?.replace('-', ' ') || 'misc';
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
}

// ---------- Answering an offer ----------

/** Called with every game update. */
export function updateTrade(gs) {
  if ($('trademodal').style.display !== 'none') refreshTradeModal(gs);

  const t = gs.trade;
  const mine = state.playerId;
  if (t && mine !== undefined && t.initiatorId === mine && proposing) closeBuilder();

  const result = gs.lastTrade;
  const isNew = seenResult !== undefined && result && result.id !== seenResult;
  seenResult = result?.id ?? null;

  if (t && t.expiresAt !== answering && (t.recipientId === mine || t.initiatorId === mine)) {
    showOffer(gs, t);
  } else if (!t && isNew && concernsMe(result)) {
    showResult(result);
  } else if (!t && !hideTimer) {
    hideCard();
  }
  if (!t) answering = null;
}

/** Whoever just clicked Decline or Withdraw doesn't need to be told about it. */
function concernsMe({ initiatorId, recipientId, result }) {
  return (initiatorId === state.playerId && result !== 'withdrawn') || (recipientId === state.playerId && result !== 'declined');
}

function hideCard() {
  clearTimeout(hideTimer);
  hideTimer = 0;
  const card = $('tradeoffer');
  card.style.display = 'none';
  card.dataset.key = '';
}

function showCard(key, ...children) {
  clearTimeout(hideTimer);
  hideTimer = 0;
  const card = $('tradeoffer');
  card.dataset.key = key;
  card.replaceChildren(...children);
  card.style.display = 'block';
}

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}

function button(label, className, onClick) {
  const b = el('button', `btn ${className}`.trim(), label);
  b.type = 'button';
  b.onclick = onClick;
  return b;
}

function column(gs, title, side) {
  const col = el('div', 'trade-side');
  col.append(el('h4', '', title));
  const line = (text, color) => {
    const row = el('div', 'trade-item');
    const pip = el('span', 'trade-pip');
    pip.style.background = color;
    row.append(pip, text);
    col.append(row);
  };
  if (side.money) line(`$${side.money.toLocaleString()}`, 'var(--gold-2)');
  for (const id of side.properties) {
    const sq = gs.squares.find((s) => s.id === id);
    if (sq) line(sq.name + (sq.mortgaged ? ' (mortgaged)' : ''), groupColor(sq.group));
  }
  if (side.jailCards) line(`Get out of jail card${side.jailCards > 1 ? ` x${side.jailCards}` : ''}`, 'var(--muted)');
  if (col.children.length === 1) col.append(el('div', 'trade-item muted', 'Nothing'));
  return col;
}

function showOffer(gs, t) {
  const name = (id) => gs.players.find((p) => p.id === id)?.name || 'Player';
  const toMe = t.recipientId === state.playerId;
  const key = `${t.expiresAt}-${toMe}`;
  if ($('tradeoffer').dataset.key === key) return;

  const grid = el('div', 'trade-grid');
  grid.append(column(gs, 'You get', toMe ? t.offer : t.request), column(gs, 'You give', toMe ? t.request : t.offer));
  const isAi = gs.players.find((p) => p.id === t.recipientId)?.isHuman === false;
  const note = el('p', 'muted small trade-note', isAi ? 'Thinking it over…' : '');
  note.classList.toggle('counting', !isAi);
  const actions = el('div', 'modal-actions');
  if (toMe) {
    const answer = (action) => () => { answering = t.expiresAt; send(action); hideCard(); };
    actions.append(button('Decline', '', answer('rejectTrade')), button('Accept', 'btn-primary', answer('acceptTrade')));
  } else {
    actions.append(button('Withdraw offer', 'btn-ghost', () => send('withdrawTrade')));
  }
  const title = toMe ? `${name(t.initiatorId)} wants to trade` : `Waiting for ${name(t.recipientId)} to answer…`;
  showCard(key, el('h3', '', title), grid, note, actions);
  countdown();
}

function countdown() {
  const note = document.querySelector('#tradeoffer .trade-note.counting');
  const t = state.lastGameState?.trade;
  if (!note || !t?.expiresAt) return;
  const left = Math.min(60, Math.max(0, Math.ceil((t.expiresAt - Date.now()) / 1000)));
  note.textContent = `The game waits ${left} more second${left === 1 ? '' : 's'} for an answer.`;
}
setInterval(countdown, 1000);

function showResult(result) {
  const title = { accepted: 'Trade accepted', declined: 'Trade declined', expired: 'No answer', withdrawn: 'Offer withdrawn', cancelled: 'Trade cancelled' }[result.result] || 'Trade';
  const actions = el('div', 'modal-actions');
  actions.append(button('OK', 'btn-primary', hideCard));
  showCard(result.id, el('h3', '', title), el('p', '', result.message), actions);
  hideTimer = setTimeout(hideCard, RESULT_SHOWS_MS);
}
