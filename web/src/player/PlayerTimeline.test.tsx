import {cleanup, fireEvent, render} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import PlayerTimeline from './PlayerTimeline';

afterEach(cleanup);

function setup() {
  const onSeek = vi.fn();
  const onScrub = vi.fn();
  const view = render(<PlayerTimeline duration={400} currentTime={60} onSeek={onSeek} onScrub={onScrub} />);
  const slider = view.getByRole('slider');
  vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 180, 400, 40));
  function touch(type: string, clientX: number, clientY = 200, pointerId = 1) {
    fireEvent(slider, new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerType: 'touch', pointerId, isPrimary: pointerId === 1, clientX, clientY,
    }));
  }
  return {slider, onSeek, onScrub, touch};
}

it.each(['pointercancel', 'lostpointercapture'])('drops the pending seek on %s', event => {
  const {slider, touch, onSeek, onScrub} = setup();
  touch('pointerdown', 120);
  touch('pointermove', 220);
  expect(slider.getAttribute('aria-valuenow')).toBe('200');
  touch(event, 220);
  touch('pointerup', 220);
  expect(onScrub).toHaveBeenLastCalledWith(null);
  expect(slider.getAttribute('aria-valuenow')).toBe('60');
  expect(onSeek).not.toHaveBeenCalled();
});

it('keeps the precise position across sensitivity changes and finger release', () => {
  const {slider, touch, onSeek, onScrub} = setup();
  touch('pointerdown', 120);
  touch('pointermove', 160, 150);
  expect(onScrub).toHaveBeenLastCalledWith(110);
  touch('pointermove', 160, 100);
  expect(onScrub).toHaveBeenLastCalledWith(110);
  touch('pointermove', 176, 100);
  touch('pointermove', 208, 50);
  expect(slider.getAttribute('aria-valuenow')).toBe('113');
  touch('pointerup', 320, 50, 2);
  expect(onSeek).not.toHaveBeenCalled();
  touch('pointerup', 208);
  expect(onSeek.mock.calls).toEqual([[113]]);
  expect(onScrub).toHaveBeenLastCalledWith(null);
});

it('uses keyboard steps and keeps handled events out of the player shortcuts', () => {
  const {slider, onSeek} = setup();
  expect(fireEvent.keyDown(slider, {key: 'ArrowRight'})).toBe(false);
  fireEvent.keyDown(slider, {key: 'ArrowLeft', shiftKey: true});
  fireEvent.keyDown(slider, {key: 'Home'});
  fireEvent.keyDown(slider, {key: 'End'});
  expect(fireEvent.keyDown(slider, {key: 'Tab'})).toBe(true);
  expect(onSeek.mock.calls).toEqual([[65], [50], [0], [400]]);
});
