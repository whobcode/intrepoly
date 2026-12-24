// How each edition looks: icons, wording, center scene and title. The names and cards
// themselves come from the server (src/editions.ts); colors live in editions.css.
import { send } from './api.js';
import { state } from './state.js';

const KEY = 'edition';

const classic = { id: 'classic', name: 'Classic', blurb: 'The Atlantic City original', icons: {}, ride: 'Railroad', jailed: 'In jail', jailHint: "You're in jail.", labels: {} };

const christmas = {
  id: 'christmas',
  name: 'Christmas',
  blurb: 'Coal Lump Lane to the North Pole',
  title: 'Christmas Edition',
  font: 'Berkshire+Swash',
  ride: 'Ride',
  jailed: 'Naughty',
  jailHint: "You're on the Naughty List.",
  labels: { railroad: '🛷 Ride', chance: '🎁 Secret Santa', 'community-chest': '🧦 Stocking Stuffer', 'go-to-jail': '😈 Go To Naughty List', jail: '📜 Naughty List / Just Visiting', 'free-parking': '🔥 Cozy Fireside' },
  icons: {
    1: '🪨', 2: '🧦', 3: '🍪', 4: '✂️', 5: '🛷', 6: '☃️', 7: '🎁', 8: '🧊', 9: '⛸️', 10: '📜',
    11: '🍭', 12: '💡', 13: '🍬', 14: '🧁', 15: '🚂', 16: '🏠', 17: '🧦', 18: '🥛', 19: '☕', 20: '🔥',
    21: '🧶', 22: '🎁', 23: '🎀', 24: '💋', 25: '🦌', 26: '🔔', 27: '🎶', 28: '💧', 29: '⭐', 30: '😈',
    31: '🌲', 32: '🌿', 33: '🧦', 34: '✨', 35: '🚡', 36: '🎁', 37: '🧸', 38: '📦', 39: '🎅',
  },
  scene: christmasScene,
};

const memphis = {
  id: 'memphis',
  name: 'Memphis',
  blurb: 'Summer Avenue to Beale Street',
  title: 'Memphis',
  font: 'Yellowtail',
  ride: 'Transit stop',
  jailed: 'At 201',
  jailHint: "You're at 201 Poplar.",
  labels: { railroad: '🚋 Transit', chance: '💪 Grit', 'community-chest': '🐻 Grind', 'go-to-jail': '🚔 Go To 201', jail: '🔒 201 Poplar / Just Visiting', 'free-parking': '🌅 Tom Lee Park' },
  icons: {
    1: '🛍️', 2: '🐻', 3: '🚛', 4: '🧾', 5: '🚆', 6: '🎨', 7: '💪', 8: '🎪', 9: '🍽️', 10: '🔒',
    11: '🖼️', 12: '💡', 13: '🏢', 14: '🏛️', 15: '🚋', 16: '🎛️', 17: '🐻', 18: '🎙️', 19: '🎷', 20: '🌅',
    21: '🌳', 22: '💪', 23: '🦁', 24: '🏈', 25: '✈️', 26: '⚾', 27: '🎭', 28: '💧', 29: '🦆', 30: '🚔',
    31: '🦬', 32: '🛶', 33: '🐻', 34: '🔺', 35: '⛴️', 36: '💪', 37: '🎸', 38: '🚗', 39: '🎺',
  },
  scene: memphisScene,
};

export const EDITIONS = [classic, christmas, memphis];
const byId = (id) => EDITIONS.find((e) => e.id === id) || classic;

let current = null;

/** The edition on the board right now. */
export const edition = () => current || classic;

// ---------- Choosing one ----------

export function savedEdition() {
  try { return byId(localStorage.getItem(KEY)).id; } catch { return 'classic'; }
}

function saveEdition(id) {
  try { localStorage.setItem(KEY, id); } catch {}
}

/** Adds every edition to a dropdown that remembers the last pick. */
export function initEditionSelect(select) {
  if (!select) return;
  select.prepend(...EDITIONS.map((e) => new Option(e.name, e.id)));
  select.value = savedEdition();
  select.addEventListener('change', () => saveEdition(select.value));
}

/** The menu's picture cards. */
export function initEditionCards(box) {
  if (!box) return;
  const chosen = savedEdition();
  for (const e of EDITIONS) {
    const label = document.createElement('label');
    label.className = `ed-card ed-${e.id}`;
    const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'edition', value: e.id, checked: e.id === chosen });
    input.addEventListener('change', () => saveEdition(e.id));
    const art = document.createElement('span');
    art.className = 'ed-art';
    art.append(Object.assign(document.createElement('span'), { className: 'ed-name', textContent: e.name }));
    label.append(input, art, Object.assign(document.createElement('span'), { className: 'ed-blurb', textContent: e.blurb }));
    box.append(label);
    loadFont(e);
  }
}

/** The host's switch in the top bar: changes the board for everyone, even mid-game. */
export function initEditionSwitch() {
  const select = document.getElementById('edition-switch');
  if (!select) return;
  select.append(...EDITIONS.map((e) => new Option(e.name, e.id)));
  select.addEventListener('change', () => { send('set-edition', { edition: select.value }); select.blur(); });
}

// ---------- Showing it ----------

function loadFont(e) {
  if (!e.font || document.getElementById(`font-${e.id}`)) return;
  const link = document.createElement('link');
  link.id = `font-${e.id}`;
  link.rel = 'stylesheet';
  link.href = `https://fonts.googleapis.com/css2?family=${e.font}&display=swap`;
  document.head.append(link);
}

/** Dresses the page for a game's edition. Returns true when the board has to be redrawn. */
export function showEdition(gameState) {
  const select = document.getElementById('edition-switch');
  if (select) {
    select.hidden = state.playerId === undefined || gameState.hostPlayerId !== state.playerId;
    if (document.activeElement !== select) select.value = byId(gameState.edition).id;
  }
  const next = byId(gameState.edition);
  if (next === current) return false;
  current = next;
  document.body.dataset.edition = next.id;
  loadFont(next);
  const title = document.getElementById('edition-title');
  if (title) { title.textContent = next.title || ''; title.hidden = !next.title; }
  const scene = document.getElementById('board-scene');
  if (scene) scene.innerHTML = next.scene ? next.scene() : '';
  return true;
}

// ---------- Scenes behind the dice ----------

function christmasScene() {
  const colors = ['#e23b3b', '#ffc94a', '#3fbf6b', '#4aa8ff', '#ff8ad0'];
  const swags = 6, w = 600 / swags;
  let wire = 'M0 6', bulbs = '';
  for (let i = 0; i < swags; i++) {
    wire += ` q${w / 2} 26 ${w} 0`;
    for (let k = 0; k < 3; k++) {
      const t = 0.2 + k * 0.3;
      const x = i * w + t * w, y = 6 + 52 * t * (1 - t);
      const n = i * 3 + k;
      bulbs += `<ellipse class="bulb" style="--d:${(n * 0.37) % 2.4}s" cx="${x.toFixed(1)}" cy="${(y + 7).toFixed(1)}" rx="3.6" ry="5.4" fill="${colors[n % 5]}"/>`;
    }
  }
  const tree = (x, base, h, fill) => {
    const tier = (top, half, height) => `<path d="M${x} ${top} l${half} ${height} h${-2 * half} z" fill="${fill}"/>`;
    return `<rect x="${x - h * 0.03}" y="${base - h * 0.1}" width="${h * 0.06}" height="${h * 0.12}" fill="#3b2a1c"/>`
      + tier(base - h * 0.55, h * 0.3, h * 0.47) + tier(base - h * 0.8, h * 0.23, h * 0.42) + tier(base - h, h * 0.16, h * 0.34);
  };
  const back = [20, 62, 108, 170, 236, 300, 352, 410, 470, 520, 575].map((x, i) => tree(x, 118 - (i % 3) * 4, 44 + (i * 17) % 22, '#0f3a29')).join('');
  const lights = [[505, 84, 0], [521, 92, 1], [496, 104, 2], [513, 110, 3], [531, 113, 4], [508, 66, 1], [518, 74, 2]]
    .map(([x, y, c]) => `<circle class="bulb" style="--d:${c * 0.4}s" cx="${x}" cy="${y}" r="2.6" fill="${colors[c]}"/>`).join('');
  const flakes = Array.from({ length: 34 }, (_, i) => {
    const size = 2 + (i * 7) % 4;
    return `<i style="left:${(i * 37) % 100}%;width:${size}px;height:${size}px;--t:${9 + (i * 5) % 9}s;--s:${-((i * 13) % 18)}s;--x:${((i * 29) % 50) - 25}px"></i>`;
  }).join('');
  return `
    <svg class="scene-top" viewBox="0 0 600 40" aria-hidden="true"><path d="${wire}" fill="none" stroke="#062015" stroke-width="1.6"/>${bulbs}</svg>
    <svg class="scene-bottom" viewBox="0 0 600 150" aria-hidden="true">
      ${back}
      <path d="M0 122 Q90 98 200 116 T400 112 T600 118 V150 H0z" fill="#cfe0de"/>
      <path d="M70 116 v-24 l18 -14 l18 14 v24z" fill="#5a3421"/><path d="M64 95 l24 -19 l24 19 l-4 3 l-20 -15 l-20 15z" fill="#f4f8f7"/>
      <rect x="82" y="99" width="12" height="10" rx="1" fill="#ffd36b"/><path d="M88 99 v10 M82 104 h12" stroke="#5a3421" stroke-width="1.4"/>
      ${tree(513, 124, 78, '#15573b')}${lights}<path d="M513 38 l2.6 6 6.4 .5 -4.9 4.2 1.5 6.3 -5.6 -3.4 -5.6 3.4 1.5 -6.3 -4.9 -4.2 6.4 -.5z" fill="#ffd36b"/>
      <path d="M0 134 Q140 114 300 130 T600 128 V150 H0z" fill="#f4f8f7"/>
    </svg>
    <div class="snow">${flakes}</div>`;
}

function memphisScene() {
  // The "M" bridge over the river, with its arches lit up at night
  const deck = 92, top = 4, from = 236, span = 130;
  const arcs = `M${from} ${deck} Q${from + span / 2} ${top} ${from + span} ${deck} Q${from + span * 1.5} ${top} ${from + 2 * span} ${deck}`;
  let hangers = '';
  for (let a = 0; a < 2; a++) {
    for (let k = 1; k < 10; k++) {
      const t = k / 10, x = from + a * span + t * span;
      const y = deck * (1 - t) ** 2 + 2 * top * t * (1 - t) + deck * t ** 2;
      hangers += `M${x} ${y.toFixed(1)} V${deck} `;
    }
  }
  const piers = [from, from + span, from + 2 * span, from + 2 * span + 62, from - 50].map((x) => `<rect x="${x - 3}" y="${deck}" width="6" height="26" fill="#0a0f22"/>`).join('');
  const towers = [[2, 62, 22], [26, 48, 18], [46, 70, 16], [156, 76, 16], [174, 66, 12]];
  const skyline = towers.map(([x, y, w]) => `<rect x="${x}" y="${y}" width="${w}" height="${118 - y}" fill="#0b1026"/>`).join('');
  const windows = towers.flatMap(([x, y, w], i) => Array.from({ length: 9 }, (_, k) => [x + 4 + (k % 3) * ((w - 8) / 2), y + 6 + Math.floor(k / 3) * 11, (k + i) % 3]))
    .filter(([, , off]) => off).map(([x, y]) => `<rect x="${(x - 1).toFixed(1)}" y="${y}" width="2.4" height="3.4" fill="#ffcb5c" opacity=".75"/>`).join('');
  const ripples = Array.from({ length: 16 }, (_, i) => `M${(i * 83) % 560} ${124 + (i * 7) % 24} h${18 + (i * 11) % 34}`).join(' ');
  return `
    <svg class="scene-bottom" viewBox="0 0 600 150" aria-hidden="true">
      <defs>
        <linearGradient id="mlights" gradientUnits="userSpaceOnUse" x1="${from}" y1="0" x2="${from + 2 * span}" y2="0">
          <stop offset="0" stop-color="#ffb21e"/><stop offset=".35" stop-color="#ff4d6d"/><stop offset=".7" stop-color="#8f7bff"/><stop offset="1" stop-color="#4cc9f0"/>
        </linearGradient>
      </defs>
      ${skyline}${windows}
      <path d="M66 118 L110 46 L154 118z" fill="#131a3a"/><path d="M110 46 L154 118 H122z" fill="#1d2650"/><path d="M110 46 l5 8 h-10z" fill="#ffcb5c"/>
      <rect x="0" y="118" width="600" height="32" fill="#0c1430"/>
      <g transform="matrix(1 0 0 -.34 0 158)" opacity=".28"><path d="${arcs}" fill="none" stroke="url(#mlights)" stroke-width="7"/></g>
      <path d="${ripples}" stroke="#5f77c9" stroke-width="1" opacity=".4"/>
      ${piers}
      <path d="${hangers}" stroke="#39457c" stroke-width="1"/>
      <path d="${arcs}" fill="none" stroke="#1c2654" stroke-width="7"/>
      <path class="mlights" d="${arcs}" fill="none" stroke="url(#mlights)" stroke-width="3.4" stroke-linecap="round" stroke-dasharray="0.1 8"/>
      <rect x="176" y="${deck - 2}" width="424" height="5" fill="#26315f"/>
    </svg>`;
}
