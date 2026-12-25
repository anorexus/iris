/** The two size fields and the preset menu, shared by the resize pill, the panel and the popup. */
// Sizes as in Figma's frame presets where it has the device.
const PRESETS: [string, number, number][] = [
  ['Desktop', 1920, 1080],
  ['MacBook Pro 16″', 1728, 1117],
  ['MacBook Pro 14″', 1512, 982],
  ['Laptop', 1366, 768],
  ['MacBook Air', 1280, 832],
  ['iPad Pro 11″', 834, 1194],
  ['iPad mini', 744, 1133],
  ['iPhone 16 Pro Max', 440, 956],
  ['Android', 412, 917],
  ['iPhone 16 Pro', 402, 874],
  ['iPhone 16', 393, 852],
  ['iPhone 13 mini', 375, 812],
];

export interface SizeControls {
  /** Show the current viewport size, without disturbing a field that is being typed in. */
  refresh(): void;
  closeMenu(): void;
  /** Whether the user is typing a size or being asked about one. */
  editing(): boolean;
  /** Cancel typing or the question, or close the menu. False if there was nothing to cancel. */
  escape(): boolean;
}

/**
 * `root` holds two inputs, a `.more` button, and an empty `.menu` and `.confirm`.
 * `resize` answers true when the user must first agree to a small window.
 */
export function sizeControls(root: ShadowRoot | Document, viewport: () => number[], resize: (width: number, height: number, confirmed: boolean) => Promise<boolean>): SizeControls {
  const inputs = Array.from(root.querySelectorAll('input'));
  const menu = root.querySelector('.menu') as HTMLElement;
  const more = root.querySelector('.more') as HTMLButtonElement;
  menu.innerHTML = PRESETS.map(([name, x, y]) => `<button data-size="${x},${y}">${name}<span>${x} × ${y}</span></button>`).join('');
  const confirm = root.querySelector('.confirm') as HTMLElement;
  confirm.innerHTML = '<strong>Open in a small window?</strong><p></p><div><button class="cancel">Cancel</button><button class="go">Continue</button></div>';
  const go = confirm.querySelector('.go') as HTMLButtonElement;
  let asked = [0, 0];
  let cancelled = false;

  async function request(width: number, height: number, confirmed = false) {
    if (!(await resize(width, height, confirmed))) return;
    asked = [width, height];
    confirm.querySelector('p')!.textContent = `Chrome windows with tabs cannot be ${width}px wide. Iris will move this page to a small window without tabs. Choose a larger size to move it back.`;
    confirm.hidden = false;
    go.focus({ preventScroll: true });
  }

  function dismiss() {
    confirm.hidden = true;
    refresh();
  }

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
    if (!confirm.hidden) {
      dismiss();
      more.focus();
    } else if (input) {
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
      void request(size[0], size[1]);
    });
  });
  root.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Escape' && escape()) e.preventDefault();
  });
  root.addEventListener('pointerdown', (e) => {
    const path = e.composedPath();
    if (!path.includes(menu) && !path.includes(more)) toggleMenu(false);
    if (!path.includes(confirm) && !confirm.hidden) dismiss();
  });
  more.addEventListener('click', () => toggleMenu(menu.hidden));
  menu.addEventListener('click', (e) => {
    const size = (e.target as HTMLElement).closest('button')?.dataset.size?.split(',').map(Number);
    if (!size) return;
    toggleMenu(false);
    void request(size[0], size[1]);
  });
  confirm.querySelector('.cancel')!.addEventListener('click', dismiss);
  go.addEventListener('click', () => {
    confirm.hidden = true;
    void request(asked[0], asked[1], true);
  });

  return { refresh, closeMenu: () => (toggleMenu(false), (confirm.hidden = true)), editing: () => !!current() || !confirm.hidden, escape };
}
