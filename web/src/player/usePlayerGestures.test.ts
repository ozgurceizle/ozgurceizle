import {act, renderHook} from '@testing-library/react';
import type {PointerEvent} from 'react';
import {afterEach, expect, it, vi} from 'vitest';
import {usePlayerGestures} from './usePlayerGestures';

function touch(id = 1, x = 80) {
  return {
    pointerId: id, pointerType: 'touch', isPrimary: id === 1, clientX: x, clientY: 0,
    currentTarget: {getBoundingClientRect: () => ({left: 0, width: 100})},
  } as unknown as PointerEvent<HTMLElement>;
}
function setup() {
  vi.useFakeTimers();
  const props = {enabled: true, canSeek: true, getTime: () => 10, getDuration: () => 100,
    onTap: vi.fn(), onSeek: vi.fn(), onLongPress: vi.fn()};
  const hook = renderHook(usePlayerGestures, {initialProps: props});
  return {props, ...hook, ...hook.result.current.handlers};
}

afterEach(() => { vi.useRealTimers(); });

it('cancels the first finger when a second one arrives', () => {
  const h = setup();
  act(() => {
    h.onPointerDown(touch());
    h.onPointerDown(touch(2));
    vi.advanceTimersByTime(550);
    h.onPointerUp(touch());
  });
  expect(h.props.onLongPress).not.toHaveBeenCalled();
  expect(h.props.onTap).not.toHaveBeenCalled();
  h.unmount();
});

it('ends speed exactly once on capture loss or blur', () => {
  const h = setup();
  act(() => {
    h.onPointerDown(touch());
    vi.advanceTimersByTime(550);
    h.onLostPointerCapture(touch());
    window.dispatchEvent(new Event('blur'));
    h.onPointerUp(touch());
  });
  expect(h.props.onLongPress.mock.calls).toEqual([[true], [false]]);
  expect(h.result.current.feedback).toBeNull();
  h.unmount();
});

it('clears the preview without seeking when gestures become disabled', () => {
  const h = setup();
  act(() => { h.onPointerDown(touch()); h.onPointerMove(touch(1, 30)); });
  expect(h.result.current.feedback?.kind).toBe('swipe');
  h.rerender({...h.props, canSeek: false});
  act(() => h.onPointerUp(touch()));
  expect(h.props.onSeek).not.toHaveBeenCalled();
  expect(h.result.current.feedback).toBeNull();
  h.unmount();
});
