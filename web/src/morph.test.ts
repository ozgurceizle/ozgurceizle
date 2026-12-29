import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {Morph, springStep} from './morph';

function rect(element: Element, x: number, y: number, w: number, h: number) {
  element.getBoundingClientRect = () => ({left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, x, y, toJSON: () => ''});
}

describe('yay', () => {
  it('hedefe oturur ve belirgin sekme yapmaz', () => {
    let p = 0, v = 0, peak = 0;
    for (let i = 0; i < 90; i++) { [p, v] = springStep(p, v, 1, 1 / 60); peak = Math.max(peak, p); }
    expect(p).toBeCloseTo(1, 3);
    expect(peak).toBeLessThan(1.01);
  });
  it('yarıda dönünce konum sıçramaz, hız korunur', () => {
    let p = 0, v = 0;
    for (let i = 0; i < 8; i++) [p, v] = springStep(p, v, 1, 1 / 60);
    const [next, speed] = springStep(p, v, 0, 1 / 60);
    expect(speed).toBeLessThan(v);
    expect(Math.abs(next - p)).toBeLessThan(0.1);
  });
});

describe('karttan sayfaya', () => {
  let clock = 0;
  let frames: FrameRequestCallback[] = [];
  const run = (count: number) => {
    for (let i = 0; i < count && frames.length; i++) { clock += 1000 / 60; frames.splice(0).forEach(f => f(clock)); }
  };
  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f));
    vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
    document.body.innerHTML = '<div data-media-url="a"><button>Aç</button><div data-morph=""><img src="x"></div></div><section></section>';
  });
  afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

  function start() {
    const card = document.querySelector<HTMLElement>('[data-morph]')!;
    rect(card, 100, 200, 160, 240);
    document.querySelector('button')!.click();
    const page = document.querySelector('section')!;
    const onSettled = vi.fn();
    return {card, page, onSettled, morph: new Morph(page, {mediaUrl: 'a', onSettled})};
  }

  it('kartın yerinden başlar, oturunca iz bırakmaz', () => {
    const {card, page, onSettled} = start();
    expect(page.style.clipPath).toContain('inset(');
    expect(card.style.visibility).toBe('hidden');
    run(120);
    expect(onSettled).toHaveBeenCalledOnce();
    expect(page.style.transform).toBe('');
    expect(page.style.clipPath).toBe('');
    expect(page.children).toHaveLength(0);
  });

  it('açılırken kapatılınca karta döner ve bir kez kapanır', () => {
    const {card, morph, onSettled} = start();
    run(6);
    const done = vi.fn();
    morph.close(done);
    morph.close(done);
    run(120);
    expect(done).toHaveBeenCalledOnce();
    expect(onSettled).not.toHaveBeenCalled();
    expect(card.style.visibility).toBe('');
    morph.dispose();
  });

  it('kapanırken dokunulursa yeniden açılır', () => {
    const {page, morph, onSettled} = start();
    run(120);
    const done = vi.fn();
    morph.close(done);
    run(5);
    page.dispatchEvent(new Event('pointerdown', {bubbles: true, cancelable: true}));
    run(120);
    expect(done).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledTimes(2);
    morph.dispose();
  });
});
