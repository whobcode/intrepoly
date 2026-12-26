import { state } from './state.js';
import { edition } from './editions.js';
import { groupColor } from './icons.js';

const lastMoney = new Map();

// Player list: one card per player, current player highlighted, money changes float up.
export function updateMoneybar(gameState) {
  const box = document.getElementById('moneybar');
  if (!box || !Array.isArray(gameState.players)) return;

  const cards = new Map([...box.querySelectorAll('.player-card')].map(el => [el.dataset.id, el]));
  const order = [];

  for (const p of gameState.players) {
    const key = String(p.id);
    let card = cards.get(key);
    if (!card) {
      card = document.createElement('div');
      card.className = 'player-card';
      card.dataset.id = key;
      card.innerHTML = '<span class="pc-token"></span><div class="pc-main"><div class="pc-name"><span class="pc-name-text"></span><span class="pc-tag"></span></div><div class="pc-sub"></div><div class="pc-props"></div></div><div class="pc-money"></div>';
    }
    cards.delete(key);
    order.push(card);

    card.style.setProperty('--pc', p.color || '#888');
    card.classList.toggle('is-current', p.id === gameState.currentPlayerId && gameState.status !== 'finished');
    card.classList.toggle('is-bankrupt', !!p.bankrupt);
    card.querySelector('.pc-token').textContent = (p.name || '?').trim().charAt(0).toUpperCase();
    card.querySelector('.pc-name-text').textContent = p.name;

    const tag = card.querySelector('.pc-tag');
    const isMe = p.id === state.playerId;
    tag.textContent = isMe ? 'You' : p.isHuman === false ? 'AI' : p.bankrupt ? '' : p.aiPlaying ? 'Away · AI' : p.leftAt ? 'Away' : '';
    tag.classList.toggle('me', isMe);
    tag.hidden = !tag.textContent;
    const token = card.querySelector('.pc-token');
    token.classList.toggle('mine', isMe);
    token.title = isMe ? 'Change your color' : '';

    const owned = gameState.squares ? gameState.squares.filter(s => s.ownerId === p.id) : [];
    const sub = card.querySelector('.pc-sub');
    sub.replaceChildren();
    if (p.bankrupt) {
      sub.textContent = 'Bankrupt';
    } else {
      sub.textContent = `${owned.length} ${owned.length === 1 ? 'property' : 'properties'}`;
      if (p.inJail) {
        const j = document.createElement('span');
        j.className = 'jail';
        j.textContent = ` · ${edition().jailed}`;
        sub.appendChild(j);
      }
    }

    const props = card.querySelector('.pc-props');
    props.replaceChildren(...owned.map(s => {
      const pip = document.createElement('span');
      pip.className = 'pc-prop' + (s.mortgaged ? ' mortgaged' : '');
      pip.style.setProperty('--g', groupColor(s.group || s.type));
      pip.title = s.name;
      return pip;
    }));
    props.hidden = owned.length === 0;

    const money = p.money ?? 0;
    card.querySelector('.pc-money').textContent = `$${money.toLocaleString()}`;
    const prev = lastMoney.get(p.id);
    if (prev !== undefined && prev !== money) {
      const d = document.createElement('span');
      const diff = money - prev;
      d.className = `money-delta ${diff > 0 ? 'up' : 'down'}`;
      d.textContent = `${diff > 0 ? '+' : '−'}$${Math.abs(diff).toLocaleString()}`;
      card.appendChild(d);
      setTimeout(() => d.remove(), 1900);
    }
    lastMoney.set(p.id, money);
  }

  for (const stale of cards.values()) stale.remove();
  order.forEach((card, i) => { if (box.children[i] !== card) box.insertBefore(card, box.children[i] || null); });
}

export function updateQuickStats(gameState) {
  const current = gameState.players.find(p => p.id === gameState.currentPlayerId);
  if (!current) return;
  document.getElementById('pname').textContent = current.id === state.playerId ? `${current.name} (you)` : current.name;
  document.getElementById('pmoney').textContent = `$${(current.money ?? 0).toLocaleString()}`;
  document.getElementById('quickstats').style.borderColor = current.color;
  const dot = document.getElementById('turn-dot');
  if (dot) dot.style.background = current.color;
}

export function updateEventLog(gameState, limit = 60) {
  const list = document.getElementById('eventlog-list');
  if (!list || !Array.isArray(gameState.log)) return;
  const items = gameState.log.slice(-limit);
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  list.replaceChildren(...items.map(text => {
    const li = document.createElement('li');
    li.textContent = text;
    return li;
  }));
  if (nearBottom) list.scrollTop = list.scrollHeight;
  // cache last state for trade UI
  try { state.lastGameState = gameState; } catch {}
}
