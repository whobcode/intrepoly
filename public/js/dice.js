// Dice drawn with CSS pips; they tumble whenever a new roll comes in.
const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
let lastKey = null;

function paint(el, value) {
  if (!el) return;
  if (el.children.length !== 9) {
    el.replaceChildren(...Array.from({ length: 9 }, () => Object.assign(document.createElement('span'), { className: 'pip' })));
  }
  const on = PIPS[value] || [];
  [...el.children].forEach((pip, i) => pip.classList.toggle('on', on.includes(i)));
  el.classList.toggle('blank', !value);
  el.title = value ? `Die showing ${value}` : 'Die';
}

export function renderDice(dice) {
  const [d0, d1] = dice || [0, 0];
  const el0 = document.getElementById('die0');
  const el1 = document.getElementById('die1');
  paint(el0, d0);
  paint(el1, d1);
  el0?.parentElement?.classList.toggle('doubles', !!d0 && d0 === d1);

  const key = `${d0}-${d1}`;
  if (lastKey !== null && key !== lastKey && d0 && d1) {
    for (const el of [el0, el1]) {
      if (!el) continue;
      el.classList.remove('rolling');
      void el.offsetWidth; // restart the animation
      el.classList.add('rolling');
    }
  }
  lastKey = key;
}
