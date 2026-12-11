// Token color: remembered on this device, and changeable mid-game by clicking your own token.
import { state } from './state.js';
import { send } from './api.js';

const KEY = 'tokenColor';
const COLORS = ['Red', 'Blue', 'Green', 'Orange', 'Purple', 'Aqua', 'Fuchsia', 'Yellow',
  'Lime', 'Teal', 'Maroon', 'Navy', 'Olive', 'Silver', 'Gray', 'Black'];

/** The color this player picked, or '' to let the game choose a free one. */
export function savedColor() {
  try { return localStorage.getItem(KEY) || ''; } catch { return ''; }
}

function saveColor(color) {
  try { color ? localStorage.setItem(KEY, color) : localStorage.removeItem(KEY); } catch {}
}

/** Fills a color dropdown and keeps it in step with the saved choice. */
export function initColorSelect(select) {
  if (!select) return;
  select.replaceChildren(new Option('Pick for me', ''), ...COLORS.map((c) => new Option(c, c)));
  select.value = savedColor();
  select.addEventListener('change', () => saveColor(select.value));
}

/** Clicking your own token in the player list opens a row of colors. */
export function initColorPicker() {
  const list = document.getElementById('moneybar');
  if (!list) return;
  let open = null;
  const close = () => { open?.remove(); open = null; };

  list.addEventListener('click', (e) => {
    const token = e.target.closest('.pc-token.mine');
    if (!token || open) return;
    e.stopPropagation();
    const taken = new Map((state.lastGameState?.players || [])
      .filter((p) => p.id !== state.playerId && p.isHuman)
      .map((p) => [p.color.toLowerCase(), p.name]));
    open = document.createElement('div');
    open.className = 'color-pop';
    for (const c of COLORS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'color-dot';
      b.style.background = c;
      const owner = taken.get(c.toLowerCase());
      b.disabled = !!owner;
      b.title = owner ? `${c}: taken by ${owner}` : c;
      b.setAttribute('aria-label', b.title);
      b.onclick = () => { saveColor(c); send('set-color', { color: c }); close(); };
      open.append(b);
    }
    const at = token.getBoundingClientRect();
    open.style.left = `${at.left}px`;
    open.style.top = `${at.bottom + 8}px`;
    document.body.append(open);
  });
  document.addEventListener('click', (e) => { if (open && !open.contains(e.target)) close(); });
}
