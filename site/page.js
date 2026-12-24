// Hero demo: LAYERS (layers.js) is the real capture of site/demo. Rows are [depth, type, name, x, y, width, height].
const list = document.getElementById('layers');
const canvas = document.getElementById('canvas');
const mark = document.getElementById('mark');
const [, , , , , W, H] = LAYERS[0];

const rows = LAYERS.map(([depth, type, name], i) => {
  const li = document.createElement('li');
  const b = document.createElement('button');
  b.type = 'button';
  b.style.paddingLeft = `${8 + depth * 10}px`;
  for (const text of [type, name]) b.append(Object.assign(document.createElement('span'), { textContent: text }));
  for (const ev of ['pointerenter', 'focus', 'click']) b.addEventListener(ev, () => { stopTour(); select(i, false); });
  li.append(b);
  list.append(li);
  return b;
});

function select(i, reveal) {
  rows.forEach((r, j) => r.classList.toggle('on', j === i));
  const [, type, name, x, y, w, h] = LAYERS[i];
  mark.hidden = false;
  mark.style.cssText = `left:${(x / W) * 100}%;top:${(y / H) * 100}%;width:${(w / W) * 100}%;height:${(h / H) * 100}%`;
  mark.classList.toggle('inside', y < 40); // no room above
  mark.firstElementChild.textContent = type === 'text' ? 'text' : name;
  // Same precision as the Iris result tab.
  for (const [k, v] of Object.entries({ name, type, x, y, w, h })) {
    document.getElementById(`in-${k}`).textContent = typeof v === 'number' ? String(+v.toFixed(3)) : v;
  }
  // Scroll only the list, never the page.
  if (reveal) list.scrollTop = rows[i].offsetTop - list.clientHeight / 2;
}

function pick(e) {
  stopTour();
  const r = canvas.getBoundingClientRect();
  const px = ((e.clientX - r.left) / r.width) * W;
  const py = ((e.clientY - r.top) / r.height) * H;
  // Later layers paint on top, so the last hit wins.
  const i = LAYERS.findLastIndex(([, , , x, y, w, h]) => px >= x && px <= x + w && py >= y && py <= y + h);
  if (i >= 0) select(i, true);
}
canvas.addEventListener('pointermove', pick);
canvas.addEventListener('pointerdown', pick);

// Show a few layers once, then rest on the cashflow amount. Any interaction ends it.
const find = (t, n) => LAYERS.findIndex(([, type, name]) => type === t && name.startsWith(n));
const stops = [find('frame', 'sidebar'), find('svg', 'gauge'), find('svg', 'chart'), find('text', 'Rp10,845')].filter((i) => i >= 0);
let tour = 0;
function stopTour() { clearInterval(tour); }
select(stops.at(-1), true);
if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
  tour = setInterval(() => {
    select(stops.shift(), true);
    if (!stops.length) stopTour();
  }, 1200);
}

// Install steps: remember what is ticked. Storage can be blocked; the page works without it.
for (const box of document.querySelectorAll('.done input')) {
  try { box.checked = localStorage.getItem(`iris-${box.id}`) === '1'; } catch {}
  box.addEventListener('change', () => {
    try { localStorage.setItem(`iris-${box.id}`, box.checked ? '1' : '0'); } catch {}
  });
}

for (const b of document.querySelectorAll('[data-copy]')) {
  b.addEventListener('click', async () => {
    const label = b.querySelector('span');
    label.textContent = await navigator.clipboard.writeText(b.dataset.copy).then(() => 'Copied', () => 'Copy failed');
    setTimeout(() => (label.textContent = 'Copy'), 1500);
  });
}
