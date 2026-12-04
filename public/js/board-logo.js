// Board center logo: the cftwit group mark (public/icon.svg)

export function initBoardLogoCycling() {
  const slot = document.getElementById('board-logo-slot');
  if (!slot || slot.dataset.ready) return;
  slot.dataset.ready = '1';
  const img = document.createElement('img');
  img.src = '/icon.svg';
  img.alt = 'whoBmonopoly';
  slot.replaceChildren(img);
}

export function stopLogoCycling() {}
