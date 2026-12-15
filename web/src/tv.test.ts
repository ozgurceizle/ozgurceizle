import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {installTvNavigation, resetRemoteNavigated} from './tv';

let uninstall: () => void;
beforeEach(() => {
  document.documentElement.dataset.tv = '';
  uninstall = installTvNavigation();
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => run(0));
});
afterEach(() => {
  uninstall();
  resetRemoteNavigated();
  document.body.replaceChildren();
  delete document.documentElement.dataset.tv;
  vi.unstubAllGlobals();
});

function row(y: number) {
  const rail = document.createElement('section');
  rail.dataset.tvRow = '';
  rail.scrollIntoView = vi.fn();
  document.body.append(rail);
  return [0, 100, 200].map(x => {
    const card = document.createElement('button');
    card.dataset.tvCard = '';
    card.style.opacity = '1';
    card.getBoundingClientRect = vi.fn(() => new DOMRect(x, y, 90, 90));
    card.scrollIntoView = vi.fn();
    rail.append(card);
    return card;
  });
}

function move(key: string) {
  window.dispatchEvent(new KeyboardEvent('keydown', {key, cancelable: true}));
}

it('measures only the current rail for horizontal navigation, including at its edge', () => {
  const first = row(0);
  const other = row(150);
  first[1].focus();
  move('ArrowRight');
  expect(document.activeElement).toBe(first[2]);
  expect(first[2].scrollIntoView).toHaveBeenCalledOnce();
  move('ArrowRight');
  expect(document.activeElement).toBe(first[2]);
  expect(other[0].getBoundingClientRect).not.toHaveBeenCalled();
});

it('stays in column on the adjacent rail without probing distant rows', () => {
  const first = row(0);
  const second = row(150);
  const third = row(300);
  first[1].focus();
  move('ArrowDown');
  expect(document.activeElement).toBe(second[1]);
  expect(third[1].getBoundingClientRect).not.toHaveBeenCalled();
  move('ArrowUp');
  expect(document.activeElement).toBe(first[1]);
});

it('skips disabled and hidden targets', () => {
  const first = row(0);
  first[1].disabled = true;
  first[0].focus();
  move('ArrowRight');
  expect(document.activeElement).toBe(first[2]);
  first[0].setAttribute('aria-hidden', 'true');
  move('ArrowLeft');
  expect(document.activeElement).toBe(first[2]);
});

it('does not mistake a scrolled poster behind the sticky tabs for the header', () => {
  const header = document.createElement('header');
  header.dataset.tvHeader = '';
  header.dataset.tvTabs = '';
  header.getBoundingClientRect = () => new DOMRect(0, 0, 300, 40);
  const tab = document.createElement('button');
  tab.setAttribute('aria-selected', 'true');
  header.append(tab);
  document.body.append(header);
  const upper = row(0);
  const lower = row(150);
  lower[0].focus();
  move('ArrowUp');
  expect(document.activeElement).toBe(upper[0]);
});
