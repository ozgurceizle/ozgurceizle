import {act, render} from '@testing-library/react';
import {useRef} from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {useGridWindow, visibleRows} from './gridWindow';

describe('visibleRows', () => {
  it('ekranı ve iki yanında birer ekranı kapsar', () => {
    // 900 px ekran, 300 px satır: 3 satır görünür.
    expect(visibleRows(100, 900, 300, 1000)).toEqual([0, 6]);
    expect(visibleRows(-30_000, 900, 300, 1000)).toEqual([97, 106]);
  });

  it('listenin sonunu aşmaz ve hiç boş kalmaz', () => {
    expect(visibleRows(-299_400, 900, 300, 1000)).toEqual([995, 1000]);
    // Süzgeç listeyi kısalttı, kaydırma henüz eski yerinde.
    expect(visibleRows(-30_000, 900, 300, 4)).toEqual([1, 4]);
    // Izgara ekranın çok altında (üstünde başka içerik var).
    expect(visibleRows(5000, 900, 300, 1000)).toEqual([0, 3]);
  });
});

describe('useGridWindow', () => {
  let top = 0;
  const ROW = 300;
  function setup(count: number) {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('innerHeight', 900);
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => (el as HTMLElement).id === 'izgara'
      ? {gridTemplateColumns: '100px 100px', rowGap: '0px', columnGap: '10px'} as CSSStyleDeclaration
      : real(el, pseudo));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const index = Number(this.dataset.index ?? 0);
      return {top: top + Math.floor(index / 2) * ROW, height: ROW} as DOMRect;
    });
    function Test() {
      const ref = useRef<HTMLDivElement>(null);
      const {start, end, kept, style, placeOf} = useGridWindow(ref, count, 8, '');
      const shown = Array.from({length: count}, (_, i) => i).filter(i => (i >= start && i < end) || kept.includes(`u${i}`));
      return (
        <div id="izgara" ref={ref} style={style}>
          {shown.map(i => <button key={i} data-index={i} data-media-url={`u${i}`} style={i < start || i >= end ? placeOf(i) : undefined} />)}
        </div>
      );
    }
    const {container} = render(<Test />);
    return {
      grid: container.firstElementChild as HTMLElement,
      scrollTo: (y: number) => act(async () => { top = -y; document.dispatchEvent(new Event('scroll')); }),
    };
  }
  afterEach(() => { top = 0; vi.unstubAllGlobals(); });

  it('on binlik listede DOM sabit kalır, toplam yükseklik değişmez', async () => {
    const {grid, scrollTo} = setup(10_000);
    for (const y of [0, 30_000, 900_000, 1_499_100]) {
      await scrollTo(y);
      expect(grid.children.length).toBeLessThanOrEqual(20);
      const rows = grid.children.length / 2;
      expect(parseFloat(grid.style.paddingBlockStart || '0') + parseFloat(grid.style.paddingBlockEnd || '0') + rows * ROW).toBe(5000 * ROW);
    }
  });

  it('odaktaki ve işi süren kart ekrandan çıkınca sökülmez, yerinde durur', async () => {
    const {grid, scrollTo} = setup(1000);
    const focused = grid.querySelector<HTMLElement>('[data-media-url=u3]')!;
    focused.focus();
    grid.querySelector<HTMLElement>('[data-media-url=u4]')!.dataset.keep = '';
    await scrollTo(60_000);
    expect(document.activeElement).toBe(focused);
    expect(focused.style.position).toBe('absolute');
    expect(focused.style.top).toBe(`${ROW}px`);
    expect(grid.querySelector('[data-media-url=u4]')).not.toBeNull();
    expect(grid.querySelector('[data-media-url=u5]')).toBeNull();
  });
});
