import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {installTvNavigation, resetRemoteNavigated} from './tv';

describe('TV rail navigation', () => {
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

  function player() {
    const stage = document.createElement('section');
    stage.dataset.playerStage = '';
    const video = document.createElement('video');
    Object.defineProperty(video, 'duration', {value: 90});
    video.play = vi.fn(async () => {});
    video.pause = vi.fn();
    stage.append(video);
    document.body.append(stage);
    return video;
  }

  it('seeks only the active player, ignoring previews and live channels', () => {
    const preview = document.createElement('video');
    document.body.append(preview);
    const video = player();
    move('MediaFastForward');
    expect(video.currentTime).toBe(10);
    expect(preview.currentTime).toBe(0);
    video.dataset.live = 'true';
    move('MediaRewind');
    expect(video.currentTime).toBe(10);
  });

  it('routes both seek keys through the player without applying a second seek', () => {
    const video = player();
    video.currentTime = 30;
    const offsets: number[] = [];
    video.addEventListener('ozgurceizle:seek-by', event => {
      offsets.push((event as CustomEvent<number>).detail);
      event.preventDefault();
    });
    move('MediaFastForward');
    expect(video.currentTime).toBe(30);
    move('MediaRewind');
    expect(video.currentTime).toBe(30);
    video.dataset.live = 'true';
    move('MediaRewind');
    expect(offsets).toEqual([10, -10]);
  });

  it('keeps play and pause idempotent and ignores repeated OK presses', () => {
    const video = player();
    move('MediaPause');
    expect(video.play).not.toHaveBeenCalled();
    move('MediaPlay');
    expect(video.play).toHaveBeenCalledOnce();
    Object.defineProperty(video, 'paused', {value: false});
    move('MediaPlay');
    expect(video.pause).not.toHaveBeenCalled();
    move('Enter');
    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', repeat: true}));
    expect(video.pause).toHaveBeenCalledOnce();
  });

  it('leaves OK to focused controls and open dialogs', () => {
    const video = player();
    const button = document.createElement('button');
    document.body.append(button);
    button.focus();
    move('Enter');
    button.blur();
    const dialog = document.createElement('dialog');
    dialog.open = true;
    document.body.append(dialog);
    move('Enter');
    expect(video.play).not.toHaveBeenCalled();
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
});

describe('TV row navigation', () => {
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
    resetRemoteNavigated();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('data-tv');
    vi.resetModules();
  });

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

    const {installTvNavigation: installNav} = await import('./tv');
    const uninstall = installNav();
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
