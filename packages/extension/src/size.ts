/** The two size fields and the preset menu, shared by the resize pill, the panel and the popup. */
const PRESETS = [[1920, 1080], [1440, 900], [1280, 800], [1024, 768], [768, 1024]];

export interface SizeControls {
  /** Show the current viewport size, without disturbing a field that is being typed in. */
  refresh(): void;
  closeMenu(): void;
  /** Whether the user is typing a size. */
  editing(): boolean;
  /** Cancel typing, or close the menu. False if there was nothing to cancel. */
  escape(): boolean;
}

/** `root` holds two inputs, a `.more` button and an empty `.menu`. */
export function sizeControls(root: ShadowRoot | Document, viewport: () => number[], resize: (width: number, height: number) => void): SizeControls {
  const inputs = Array.from(root.querySelectorAll('input'));
  const menu = root.querySelector('.menu') as HTMLElement;
  const more = root.querySelector('.more') as HTMLButtonElement;
  menu.innerHTML = PRESETS.map(([x, y]) => `<button data-size="${x},${y}">${x} × ${y}</button>`).join('');
  let cancelled = false;

  const current = () => inputs.find((input) => input === root.activeElement);

  function toggleMenu(open: boolean) {
    menu.hidden = !open;
    more.setAttribute('aria-expanded', String(open));
  }

  function refresh() {
    viewport().forEach((v, i) => {
      if (inputs[i] === current()) inputs[i].placeholder = String(v);
      else inputs[i].value = String(v);
    });
  }

  function escape() {
    const input = current();
    if (input) {
      cancelled = true;
      input.blur();
    } else if (!menu.hidden) {
      toggleMenu(false);
      more.focus();
    } else return false;
    return true;
  }

  inputs.forEach((input, i) => {
    input.addEventListener('focus', () => {
      cancelled = false;
      input.placeholder = input.value;
      input.value = '';
    });
    input.addEventListener('input', () => (input.value = input.value.replace(/\D/g, '')));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') input.blur();
    });
    input.addEventListener('blur', () => {
      const size = viewport();
      const typed = cancelled ? 0 : Number(input.value);
      input.value = String(typed || size[i]);
      if (!typed || typed === size[i]) return;
      size[i] = typed;
      resize(size[0], size[1]);
    });
  });
  root.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Escape' && escape()) e.preventDefault();
  });
  root.addEventListener('pointerdown', (e) => {
    const path = e.composedPath();
    if (!path.includes(menu) && !path.includes(more)) toggleMenu(false);
  });
  more.addEventListener('click', () => toggleMenu(menu.hidden));
  menu.addEventListener('click', (e) => {
    const size = (e.target as HTMLElement).dataset.size?.split(',').map(Number);
    if (!size) return;
    toggleMenu(false);
    resize(size[0], size[1]);
  });

  return { refresh, closeMenu: () => toggleMenu(false), editing: () => !!current(), escape };
}
