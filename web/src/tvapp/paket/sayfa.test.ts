import {beforeEach, expect, it, vi} from 'vitest';

vi.mock('../../kopruModu', async asil => ({...await asil<object>(), arayuzSec: vi.fn()}));

const gelen: string[] = [];
let sayfa: typeof import('./sayfa');
let an = 0;
/** Tarayıcının kendi basışı; kurulumun yolladığı tuşlar dinleyiciden okunur. */
function bas(key: string, keyCode = 0) {
  const e = new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true});
  Object.defineProperty(e, 'keyCode', {value: keyCode});
  document.body.dispatchEvent(e);
  return e;
}
const geri = (tv: number) => window.dispatchEvent(new PopStateEvent('popstate', {state: {tv}}));
const gecsin = (ms = 1000) => { an += ms; };

const kol = {connected: true, mapping: 'standard', buttons: Array.from({length: 16}, () => ({pressed: false})), axes: [0, 0]};
let kareler: FrameRequestCallback[] = [];
const kare = () => { const k = kareler; kareler = []; k.forEach(f => f(an)); };
const dugme = (n: number, pressed: boolean) => { kol.buttons[n]!.pressed = pressed; kare(); };

let kurulu = false;
beforeEach(async () => {
  vi.spyOn(performance, 'now').mockImplementation(() => an);
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => kareler.push(f));
  vi.stubGlobal('cancelAnimationFrame', () => { kareler = []; });
  if (!kurulu) {
    kurulu = true;
    Object.defineProperty(navigator, 'getGamepads', {value: () => [kol], configurable: true});
    sayfa = await import('./sayfa');
    sayfa.sayfayiKur();
    window.addEventListener('keydown', e => { gelen.push(e.key + (e.repeat ? '*' : '')); e.preventDefault(); });
  }
  gecsin();
  gelen.length = 0;
});

it('basılınca geçmişte Geri için yer açılır, Geri tuşu yer açmaz', () => {
  bas('Escape', 27);
  expect(history.state).toBeNull();
  bas('ArrowDown', 40);
  expect(history.state).toEqual({tv: 8});
});
it('tarayıcının Geri’si TV arayüzünün Geri’sidir; tuşla birlikte gelen ikinci kez sayılmaz', () => {
  geri(7);
  expect(gelen).toEqual(['GoBack']);
  gecsin(50);
  geri(6);
  expect(gelen).toEqual(['GoBack', 'GoBack']);
  gecsin();
  bas('GoBack', 461);
  gecsin(40);
  geri(5);
  expect(gelen).toHaveLength(3);
  // İleri, Geri değildir.
  gecsin();
  geri(6);
  expect(gelen).toHaveLength(3);
});
it('Xbox kol kodları ve yalnız kodu olan tuşlar çevrilir, tarayıcıya kalmaz', () => {
  expect(bas('GamepadDPadDown', 204).defaultPrevented).toBe(true);
  bas('Unidentified', 195);
  bas('Unidentified', 461);
  bas('a', 65);
  expect(gelen).toEqual(['ArrowDown', 'Enter', 'GoBack', 'a']);
});
it('tıklamadan hemen sonraki OK sayılır', () => {
  const tiklandi = vi.fn();
  document.body.addEventListener('click', tiklandi, {once: true});
  document.body.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, detail: 1}));
  bas('Enter', 13);
  expect(tiklandi).toHaveBeenCalledOnce();
  expect(gelen).toEqual(['Enter']);
});
it('tekerlek bir adım götürür', () => {
  window.dispatchEvent(new WheelEvent('wheel', {deltaY: 100}));
  window.dispatchEvent(new WheelEvent('wheel', {deltaY: 100}));
  gecsin();
  window.dispatchEvent(new WheelEvent('wheel', {deltaX: -100}));
  expect(gelen).toEqual(['ArrowDown', 'ArrowLeft']);
});
it('kol: basış bir kez, yön basılı tutulunca yinelenir; aynı basış tuş olarak da gelirse kol bırakılır', () => {
  dugme(0, true);
  gecsin(600);
  kare();
  dugme(0, false);
  expect(gelen).toEqual(['Enter']);
  dugme(13, true);
  gecsin(300);
  kare();
  expect(gelen).toEqual(['Enter', 'ArrowDown']);
  gecsin(200);
  kare();
  expect(gelen).toEqual(['Enter', 'ArrowDown', 'ArrowDown*']);
  dugme(13, false);
  gecsin();
  gelen.length = 0;
  dugme(15, true);
  bas('ArrowRight', 39);
  expect(gelen).toEqual(['ArrowRight']);
  dugme(15, false);
  gecsin();
  dugme(12, true);
  expect(gelen).toEqual(['ArrowRight']);
});
