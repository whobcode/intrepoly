// Board build + token/owner updates
import { state, markBoardBuilt } from './state.js';
import { groupColor } from './icons.js';
import { edition } from './editions.js';

export function buildBoard(squares) {
  if (state.boardBuilt) return;
  for (let i = 0; i < squares.length; i++) {
    const s = squares[i];
    const cell = document.getElementById(`cell${i}`);
    if (!cell) continue;

    cell.innerHTML = '';
    cell.classList.remove('has-band', 'has-icon');
    cell.title = s.name;
    cell.onclick = () => showPropertyInfo(i);

    const anchor = document.createElement('div');
    anchor.id = `cell${i}anchor`;
    anchor.className = 'cell-anchor';
    cell.appendChild(anchor);

    const name = document.createElement('div');
    name.id = `cell${i}name`;
    name.className = 'cell-name';
    name.textContent = s.name;
    // Shrink names whose longest word wouldn't fit across a narrow top or bottom square
    const longest = Math.max(...s.name.split(/[\s-]/).map(w => w.length));
    if (longest > 8 && /board-(top|bottom)/.test(cell.className)) name.style.setProperty('--fit', (8.2 / longest).toFixed(2));
    anchor.appendChild(name);

    // Icons for special squares (and utilities/railroads)
    const icon = edition().icons[i];
    const asset = assetForSquare(s);
    if (icon || asset) {
      const center = document.createElement('div');
      center.className = 'cell-center';
      if (icon) {
        const span = document.createElement('span');
        span.className = 'cell-icon';
        cell.classList.add('has-icon');
        span.textContent = icon;
        center.appendChild(span);
      } else {
        const img = document.createElement('img');
        img.src = `/images/${asset}`;
        img.alt = '';
        center.appendChild(img);
      }
      anchor.appendChild(center);
    }

    if (s.price) {
      const price = document.createElement('div');
      price.className = 'cell-price';
      price.textContent = `$${s.price}`;
      anchor.appendChild(price);
    }

    if (s.type === 'property' || s.type === 'railroad' || s.type === 'utility') {
      const owner = document.createElement('div');
      owner.id = `cell${i}owner`;
      owner.className = 'cell-owner';
      cell.appendChild(owner);
    }

    // Streets get a color band on their inside edge
    if (s.type === 'property') {
      cell.classList.add('has-band');
      cell.style.setProperty('--band-color', groupColor(s.group));
      const houses = document.createElement('div');
      houses.id = `cell${i}houses`;
      houses.className = 'cell-houses';
      cell.appendChild(houses);
    }

    // Tokens sit above everything else in the cell
    const holder = document.createElement('div');
    holder.id = `cell${i}positionholder`;
    holder.className = 'cell-position-holder';
    cell.appendChild(holder);
  }
  markBoardBuilt();
}

function assetForSquare(square) {
  switch (square.type) {
    case 'go': return 'board_go.svg';
    case 'jail': return 'board_jail.svg';
    case 'free-parking': return 'board_free_parking.svg';
    case 'go-to-jail': return 'board_go_to_jail.svg';
    case 'railroad': return 'board_railroad.svg';
    case 'utility':
        if (square.name === 'Water Works') {
            return 'board_water.svg';
        }
        return 'board_electric.svg';
    case 'chance': return 'board_chance.svg';
    case 'community-chest': return 'board_community_chest.svg';
    case 'tax': return 'board_tax.svg';
    default: return null;
  }
}

export function updateOwners(gameState) {
  if (!state.boardBuilt) return;
  for (const sq of gameState.squares) {
    const cell = document.getElementById(`cell${sq.id}`);
    const ownerEl = document.getElementById(`cell${sq.id}owner`);
    if (!cell || !ownerEl) continue;
    const owner = sq.ownerId === undefined ? null : gameState.players.find(p => p.id === sq.ownerId);
    cell.classList.toggle('owned', !!owner);
    cell.classList.toggle('mortgaged', !!sq.mortgaged);
    cell.style.setProperty('--owner', owner ? owner.color : 'transparent');
    ownerEl.style.display = owner ? 'block' : 'none';
    cell.title = owner ? `${sq.name} (owned by ${owner.name})` : sq.name;

    const housesEl = document.getElementById(`cell${sq.id}houses`);
    if (housesEl) {
      const n = sq.houses || 0;
      const key = String(n);
      if (housesEl.dataset.n !== key) {
        housesEl.dataset.n = key;
        housesEl.replaceChildren(...(n >= 5
          ? [Object.assign(document.createElement('span'), { className: 'hotel' })]
          : Array.from({ length: n }, () => Object.assign(document.createElement('span'), { className: 'house' }))));
      }
    }
  }
}

// Tokens are kept between updates and only moved when a player's square changes,
// so the drop-in animation plays for the token that actually moved.
const tokens = new Map();

export function updateTokens(gameState) {
  const seen = new Set();
  document.querySelectorAll('.cell.is-current-cell').forEach(el => el.classList.remove('is-current-cell'));
  for (const p of gameState.players) {
    if (p.bankrupt) continue;
    const holder = document.getElementById(`cell${p.position}positionholder`);
    if (!holder) continue;
    seen.add(p.id);
    let token = tokens.get(p.id);
    if (!token) {
      token = document.createElement('div');
      token.className = 'cell-position';
      tokens.set(p.id, token);
    }
    token.title = p.name;
    token.textContent = (p.name || '?').trim().charAt(0).toUpperCase();
    token.style.backgroundColor = p.color;
    if (token.parentElement !== holder) holder.appendChild(token);
    const isCurrent = p.id === gameState.currentPlayerId;
    token.classList.toggle('is-current', isCurrent);
    if (isCurrent) document.getElementById(`cell${p.position}`)?.classList.add('is-current-cell');
  }
  for (const [id, token] of tokens) {
    if (!seen.has(id)) { token.remove(); tokens.delete(id); }
  }
}

// Show property info modal when a cell is clicked
function showPropertyInfo(squareId) {
  const gs = window.__state?.lastGameState;
  if (!gs || !gs.squares) return;

  const sq = gs.squares[squareId];
  if (!sq) return;

  const modal = document.getElementById('propertymodal');
  if (!modal) return;

  const header = document.getElementById('property-header');
  const nameEl = document.getElementById('property-name');
  const typeEl = document.getElementById('property-type');
  const priceSection = document.getElementById('property-price-section');
  const priceEl = document.getElementById('property-price');
  const rentSection = document.getElementById('property-rent-section');
  const rentList = document.getElementById('property-rent-list');
  const houseCostEl = document.getElementById('property-house-cost');
  const mortgageEl = document.getElementById('property-mortgage');
  const ownerEl = document.getElementById('property-owner');
  const housesEl = document.getElementById('property-houses');
  const currentRentEl = document.getElementById('property-current-rent');
  const mortgagedEl = document.getElementById('property-mortgaged');
  const squareIdEl = document.getElementById('property-square-id');

  // Set name
  nameEl.textContent = sq.name;

  // Set header color based on property group
  const color = groupColor(sq.group) || '#333';
  header.style.backgroundColor = color;

  // Set type label
  const typeLabels = {
    'go': '🎯 Start Square',
    'property': '🏠 Property',
    'railroad': '🚂 Railroad',
    'utility': '💡 Utility',
    'chance': '❓ Chance',
    'community-chest': '📦 Community Chest',
    'tax': '💰 Tax',
    'go-to-jail': '🚔 Go To Jail',
    'jail': '🔒 Jail / Just Visiting',
    'free-parking': '🅿️ Free Parking'
  };
  typeEl.textContent = edition().labels[sq.type] || typeLabels[sq.type] || sq.type;

  // Show/hide sections based on type
  const isProperty = sq.type === 'property';
  const isRailroad = sq.type === 'railroad';
  const isUtility = sq.type === 'utility';
  const isPurchasable = isProperty || isRailroad || isUtility;

  priceSection.style.display = isPurchasable ? 'block' : 'none';
  rentSection.style.display = isPurchasable ? 'block' : 'none';
  houseCostEl.style.display = isProperty ? 'block' : 'none';
  mortgageEl.style.display = isPurchasable ? 'block' : 'none';

  if (isPurchasable) {
    priceEl.textContent = sq.price || 0;
    mortgageEl.textContent = `Mortgage Value: $${Math.floor((sq.price || 0) / 2)}`;
  }

  // Build rent list
  rentList.innerHTML = '';
  if (isProperty && sq.rent) {
    const rentLabels = ['Base Rent', '1 House', '2 Houses', '3 Houses', '4 Houses', 'Hotel'];
    sq.rent.forEach((r, idx) => {
      const div = document.createElement('div');
      div.style.display = 'flex';
      div.style.justifyContent = 'space-between';
      div.innerHTML = `<span>${rentLabels[idx]}:</span><span>$${r}</span>`;
      rentList.appendChild(div);
    });
  } else if (isRailroad) {
    const railroadRents = [
      { label: `1 ${edition().ride} owned`, rent: 25 },
      { label: `2 ${edition().ride}s owned`, rent: 50 },
      { label: `3 ${edition().ride}s owned`, rent: 100 },
      { label: `4 ${edition().ride}s owned`, rent: 200 }
    ];
    railroadRents.forEach(r => {
      const div = document.createElement('div');
      div.style.display = 'flex';
      div.style.justifyContent = 'space-between';
      div.innerHTML = `<span>${r.label}:</span><span>$${r.rent}</span>`;
      rentList.appendChild(div);
    });
  } else if (isUtility) {
    rentList.innerHTML = `
      <div>If one Utility owned: 4× dice roll</div>
      <div>If both Utilities owned: 10× dice roll</div>
    `;
  }

  // House cost
  if (isProperty) {
    houseCostEl.innerHTML = `<strong>House Cost:</strong> $${sq.houseCost || 0} each`;
  }

  // Current status
  const owner = sq.ownerId !== undefined ? gs.players.find(p => p.id === sq.ownerId) : null;
  ownerEl.innerHTML = '<strong>Owner:</strong> ';
  if (owner) {
    const span = document.createElement('span');
    span.textContent = owner.name;
    span.style.color = owner.color; // assigned as a style value, so it cannot inject markup
    ownerEl.appendChild(span);
  } else {
    ownerEl.appendChild(document.createTextNode('Unowned'));
  }

  if (isProperty) {
    const houses = sq.houses || 0;
    if (houses === 5) {
      housesEl.innerHTML = '<strong>Buildings:</strong> 🏨 Hotel';
    } else if (houses > 0) {
      housesEl.innerHTML = `<strong>Buildings:</strong> ${'🏠'.repeat(houses)} (${houses} house${houses > 1 ? 's' : ''})`;
    } else {
      housesEl.innerHTML = '<strong>Buildings:</strong> None';
    }
    housesEl.style.display = 'block';

    // Calculate current rent
    if (owner && sq.rent) {
      const currentRent = sq.rent[houses] || sq.rent[0];
      currentRentEl.innerHTML = `<strong>Current Rent:</strong> $${currentRent}`;
      currentRentEl.style.display = 'block';
    } else {
      currentRentEl.style.display = 'none';
    }
  } else {
    housesEl.style.display = 'none';
    currentRentEl.style.display = 'none';
  }

  // Mortgaged status
  if (sq.mortgaged) {
    mortgagedEl.textContent = '⚠️ MORTGAGED';
    mortgagedEl.style.display = 'block';
  } else {
    mortgagedEl.style.display = 'none';
  }

  // Square ID
  squareIdEl.textContent = `Square ID: ${squareId}`;

  // Show modal
  modal.style.display = 'block';

  // Close button handler
  document.getElementById('propertymodal-close').onclick = () => {
    modal.style.display = 'none';
  };

  // Close on background click
  modal.onclick = (e) => {
    if (e.target === modal) {
      modal.style.display = 'none';
    }
  };
}
