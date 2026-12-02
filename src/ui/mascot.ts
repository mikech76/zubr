export type MascotSize = 'small' | 'medium' | 'large';

/** Маскот «Зубрёжик»: эмодзи + шарф, полностью офлайн. */
export function createMascot(size: MascotSize = 'large'): HTMLElement {
  const element = document.createElement('div');
  element.className = `mascot mascot-${size}`;
  element.setAttribute('aria-hidden', 'true');
  element.innerHTML = `
    <span class="mascot-scarf"></span>
    <span class="mascot-character">🦬</span>
    <span class="mascot-shadow"></span>
  `;
  return element;
}
