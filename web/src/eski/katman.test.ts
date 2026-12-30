import {beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {installLayers, placeBeside, type Box} from './katman';

const box = (left: number, top: number, width: number, height: number): Box =>
  ({left, top, width, height, right: left + width, bottom: top + height});
const view = {width: 400, height: 600};
const none = {t: '', b: '', s: '', e: ''};

describe('açılır pencere yerleşimi', () => {
  it('altta yer varsa altına, yoksa üstüne açılır', () => {
    const size = {width: 100, height: 200};
    expect(placeBeside(box(50, 100, 80, 40), size, {...none, t: 'dis', s: 'ic'}, 4, view)).toEqual({left: 50, top: 144});
    expect(placeBeside(box(50, 500, 80, 40), size, {...none, t: 'dis', s: 'ic'}, 4, view)).toEqual({left: 50, top: 296});
  });
  it('sağ kenara hizalanır ve ekrandan taşmaz', () => {
    expect(placeBeside(box(300, 100, 80, 40), {width: 200, height: 50}, {...none, t: 'dis', e: 'ic'}, 0, view).left).toBe(180);
    expect(placeBeside(box(0, 100, 30, 40), {width: 200, height: 50}, {...none, t: 'dis'}, 0, view).left).toBe(8);
  });
  it('yana açılan alt menü yer yoksa öbür yana geçer', () => {
    expect(placeBeside(box(300, 100, 90, 40), {width: 150, height: 50}, {...none, s: 'dis', t: 'ic'}, 0, view)).toEqual({left: 150, top: 100});
  });
});

describe('popover karşılığı', () => {
  type P = HTMLElement & {showPopover(): void; hidePopover(): void};
  const isOpen = (el: HTMLElement) => el.hasAttribute('data-ec-acik');
  const make = (id: string, parent: HTMLElement = document.body) => {
    const el = document.createElement('div') as unknown as P;
    el.id = id;
    el.setAttribute('popover', 'auto');
    parent.appendChild(el);
    return el;
  };
  beforeAll(() => {
    for (const name of ['showPopover', 'hidePopover', 'togglePopover']) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
    installLayers();
  });
  beforeEach(() => { document.body.innerHTML = ''; });

  it('açılıp kapanırken olaylarını duyurur, ikinci menü ilkini kapatır', () => {
    vi.useFakeTimers();
    const a = make('a');
    const b = make('b');
    const seen: string[] = [];
    a.addEventListener('toggle', e => seen.push((e as Event & {newState: string}).newState));
    a.showPopover();
    vi.runAllTimers();
    expect(isOpen(a)).toBe(true);
    b.showPopover();
    vi.runAllTimers();
    expect([isOpen(a), isOpen(b)]).toEqual([false, true]);
    expect(seen).toEqual(['open', 'closed']);
    b.hidePopover();
    vi.useRealTimers();
  });

  it('içinden açılan alt menü üstünü kapatmaz; dışarı dokununca ikisi de kapanır', () => {
    const outer = make('dis');
    const inner = make('ic', outer);
    outer.showPopover();
    inner.showPopover();
    expect([isOpen(outer), isOpen(inner)]).toEqual([true, true]);
    document.body.dispatchEvent(new Event('pointerup', {bubbles: true}));
    expect([isOpen(outer), isOpen(inner)]).toEqual([false, false]);
  });

  it('Escape yalnız en üsttekini kapatır', () => {
    const outer = make('dis');
    const inner = make('ic', outer);
    outer.showPopover();
    inner.showPopover();
    window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', cancelable: true}));
    expect([isOpen(outer), isOpen(inner)]).toEqual([true, false]);
  });
});
