// Lobby page: list open rooms, create one, resume the last game.
import { initEditionSelect } from './editions.js';

const roomsEl = document.getElementById('rooms');
const statusEl = document.getElementById('lobbystatus');

function setStatus(text, clearAfterMs = 0) {
  statusEl.textContent = text;
  if (clearAfterMs) setTimeout(() => { if (statusEl.textContent === text) statusEl.textContent = ''; }, clearAfterMs);
}

function button(label, className, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `btn btn-small ${className}`.trim();
  b.textContent = label;
  b.onclick = onClick;
  return b;
}

async function listRooms() {
  let rooms = [];
  try {
    const res = await fetch('/api/lobby/list');
    rooms = (await res.json()).rooms || [];
  } catch {
    setStatus('Could not load rooms. Try Refresh.');
  }
  roomsEl.replaceChildren();
  if (!rooms.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No open rooms right now. Create one and share the link.';
    roomsEl.append(empty);
    return;
  }
  for (const r of rooms) {
    const row = document.createElement('div');
    row.className = 'room';
    const name = document.createElement('a');
    name.className = 'room-name';
    name.href = `/#${encodeURIComponent(r.id)}`;
    name.textContent = r.id;
    const count = document.createElement('span');
    count.className = 'room-count';
    count.textContent = r.members ? `${r.members} here` : 'empty';
    const copy = button('Copy link', 'btn-ghost', async () => {
      try {
        await navigator.clipboard.writeText(`${location.origin}/#${r.id}`);
        setStatus(`Copied the link to ${r.id}.`, 1800);
      } catch {
        setStatus('Copy failed. Long-press the room name to copy it.', 2500);
      }
    });
    const watch = button('Watch', '', () => { location.href = `/?spectate=1#${encodeURIComponent(r.id)}`; });
    const join = button('Join', 'btn-primary', async () => {
      try {
        await fetch('/api/lobby/join', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ room: r.id, user: window.__user || 'anon' }),
        });
      } catch {}
      location.href = `/#${encodeURIComponent(r.id)}`;
    });
    row.append(name, count, copy, watch, join);
    roomsEl.append(row);
  }
}

async function createRoom() {
  try {
    const res = await fetch('/api/lobby/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ edition: document.getElementById('room-edition').value }),
    });
    const data = await res.json();
    if (!res.ok || !data.id) throw new Error(data.error || 'failed');
    setStatus(`Created room ${data.id}.`, 2500);
    await listRooms();
  } catch {
    setStatus('Could not create a room. Are you signed in?');
  }
}

async function resumeLast() {
  try {
    const data = await (await fetch('/api/games/recent')).json();
    if (data.id) { location.href = `/#${encodeURIComponent(data.id)}`; return; }
  } catch {}
  setStatus('No recent game to resume.', 2500);
}

async function showUser() {
  try {
    const info = await (await fetch('/auth/whoami')).json();
    if (info?.user) {
      window.__user = info.user;
      document.getElementById('whoami').textContent = `Signed in as ${info.user}`;
    }
  } catch {}
}

document.getElementById('createroom').onclick = createRoom;
document.getElementById('refreshrooms').onclick = listRooms;
document.getElementById('resumelast').onclick = resumeLast;
initEditionSelect(document.getElementById('room-edition'));
showUser();
listRooms();
