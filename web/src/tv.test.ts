import {afterEach, describe, expect, it, vi} from 'vitest';

function setRect(el: HTMLElement, left: number, top: number, width: number, height: number) {
  Object.defineProperty(el, 'getBoundingClientRect', {
    value: () =>
      ({
        left,
        top,
        right: left + width,
        bottom: top + height,
        width,
        height,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect,
  });
  Object.defineProperty(el, 'scrollIntoView', {value: vi.fn()});
}

function addButton(parent: HTMLElement, label: string, rect: [number, number, number, number]) {
  const button = document.createElement('button');
  button.textContent = label;
  parent.append(button);
  setRect(button, ...rect);
  return button;
}

function press(key: string) {
  window.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true}));
}

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.removeAttribute('data-tv');
  vi.resetModules();
});

describe('TV row navigation', () => {
  it('moves up to the previous row before the header, then exits to the selected tab from the first row', async () => {
    document.documentElement.setAttribute('data-tv', '');
    const tabs = document.createElement('div');
    tabs.setAttribute('data-tv-tabs', '');
    const selectedTab = addButton(tabs, 'Ana sayfa', [500, 20, 40, 50]);
    selectedTab.setAttribute('aria-selected', 'true');
    document.body.append(tabs);

    const previousRow = document.createElement('section');
    previousRow.setAttribute('data-tv-row', '');
    Object.defineProperty(previousRow, 'scrollIntoView', {value: vi.fn()});
    const previousCard = addButton(previousRow, 'Üstteki kart', [0, 30, 40, 44]);
    document.body.append(previousRow);

    const currentRow = document.createElement('section');
    currentRow.setAttribute('data-tv-row', '');
    Object.defineProperty(currentRow, 'scrollIntoView', {value: vi.fn()});
    const currentCard = addButton(currentRow, 'Odaktaki kart', [500, 150, 40, 50]);
    document.body.append(currentRow);
    currentCard.focus();

    const {installTvNavigation} = await import('./tv');
    const uninstall = installTvNavigation();
    try {
      press('ArrowUp');
      expect(document.activeElement).toBe(previousCard);

      press('ArrowDown');
      expect(document.activeElement).toBe(currentCard);

      press('ArrowUp');
      expect(document.activeElement).toBe(previousCard);

      press('ArrowUp');
      expect(document.activeElement).toBe(selectedTab);
    } finally {
      uninstall();
    }
  });
});
