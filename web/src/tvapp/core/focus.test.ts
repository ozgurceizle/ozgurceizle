// @vitest-environment jsdom
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {focused, hurried, installRemote, popScreen, pushScreen, setFocus} from './focus';

let uninstall: () => void;
let size: number;
const edge = vi.fn(() => true);
const rows = () => [
  {id: 'large', size: () => size, onEdge: edge},
  {id: 'empty', size: () => 0},
  {id: 'small', size: () => 2, wrap: true},
];

function press(key: string, repeat = false) {
  const event = new KeyboardEvent('keydown', {key, cancelable: true, repeat});
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
}

beforeEach(() => {
  size = 12;
  pushScreen({id: 'root', rows});
  uninstall = installRemote();
});
afterEach(() => {
  uninstall();
  while (focused().screen) popScreen();
  vi.useRealTimers();
});

it('skips empty rows and preserves independent columns', () => {
  setFocus('large', 6);
  press('ArrowDown');
  expect(focused()).toMatchObject({row: 'small', index: 1});
  press('ArrowRight');
  expect(focused().index).toBe(0);
  press('ArrowUp');
  expect(focused().index).toBe(6);
  press('ArrowDown');
  expect(focused().index).toBe(0);
});

it('delegates edges, clamps indices and restores a resized row after Back', () => {
  press('ArrowLeft');
  expect(edge).toHaveBeenCalledWith('left');
  setFocus('large', 100);
  expect(focused().index).toBe(11);
  const onBack = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  pushScreen({id: 'details', rows, onBack});
  size = 3;
  press('BrowserBack');
  expect(focused().screen).toBe('details');
  press('Escape');
  expect(focused()).toEqual({screen: 'root', row: 'large', index: 2});
});

it('recovers from no available rows', () => {
  size = 0;
  pushScreen({id: 'result', rows: () => rows().slice(0, 2)});
  press('ArrowDown');
  expect(focused().row).toBe('');
  size = 2;
  press('ArrowRight');
  expect(focused().row).toBe('large');
});

it('coalesces repeated keydowns per frame and accelerates long presses', () => {
  vi.useFakeTimers();
  press('ArrowRight');
  for (const [delay, index] of [[0, 2], [450, 4], [550, 7]]) {
    vi.advanceTimersByTime(delay);
    press('ArrowRight', true);
    press('ArrowRight', true);
    vi.advanceTimersByTime(20);
    expect(focused().index).toBe(index);
  }
});
it('enters an episode row at its requested column, then remembers navigation', () => {
  pushScreen({id:'detail',rows:()=>[
    {id:'season',size:()=>4}, {id:'episode',size:()=>8,initialIndex:0},
  ]});
  setFocus('season',3);
  press('ArrowDown');
  expect(focused().index).toBe(0);
  press('ArrowRight');
  press('ArrowUp');
  expect(focused().index).toBe(3);
  press('ArrowDown');
  expect(focused().index).toBe(1);
});

it('basılı tutup hızla geçerken görsel yüklemeyi durdurur, tuş bırakılınca açar', () => {
  vi.useFakeTimers();
  press('ArrowRight');
  press('ArrowRight', true);
  vi.advanceTimersByTime(20);
  expect(hurried()).toBe(false);
  vi.advanceTimersByTime(450);
  press('ArrowRight', true);
  vi.advanceTimersByTime(20);
  expect(hurried()).toBe(true);
  window.dispatchEvent(new KeyboardEvent('keyup', {key: 'ArrowRight'}));
  expect(hurried()).toBe(false);
  // Bırakma olayı hiç gelmese de kendiliğinden biter.
  press('ArrowRight');
  press('ArrowRight', true);
  vi.advanceTimersByTime(450);
  press('ArrowRight', true);
  vi.advanceTimersByTime(20);
  expect(hurried()).toBe(true);
  vi.advanceTimersByTime(200);
  expect(hurried()).toBe(false);
});

it('üstünde başka ekran varken kapanan ekran üsttekinin odağını almaz', () => {
  const close = pushScreen({id: 'page', rows});
  pushScreen({id: 'nav', rows});
  close();
  expect(focused().screen).toBe('nav');
  close();
  popScreen();
  expect(focused().screen).toBe('root');
});
