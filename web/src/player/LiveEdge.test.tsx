import {act, fireEvent, render} from '@testing-library/react';
import {expect, it, vi} from 'vitest';
import {LiveEdge, liveTarget} from './LiveEdge';

function stream() {
  const video = document.createElement('video');
  Object.defineProperty(video, 'seekable', {
    value: {length: 2, start: (i: number) => i ? 80 : 0, end: (i: number) => i ? 120 : 50},
  });
  video.play = vi.fn().mockResolvedValue(undefined);
  return video;
}

it('uses the latest range, avoids gaps and leaves native HLS headroom', () => {
  const video = stream();
  expect(liveTarget(video, () => 105)).toBe(105);
  for (const value of [null, 65, 120, Infinity, NaN]) {
    expect(liveTarget(video, () => value)).toBe(117);
  }
  video.currentTime = 99;
  expect(liveTarget(video, () => 108)).toBeNull();
  expect(liveTarget(document.createElement('video'), () => 100)).toBeNull();
});

it('rechecks the moving window when pressed and releases the timer on unmount', () => {
  vi.useFakeTimers();
  try {
    const video = stream();
    video.currentTime = 95;
    let sync = 101;
    const view = render(<LiveEdge video={video} getSyncPosition={() => sync} />);
    expect(view.getByText('CANLI')).toBeDefined();
    sync = 106;
    act(() => vi.advanceTimersByTime(2000));
    sync = 108;
    fireEvent.click(view.getByText('Canlıya dön'));
    expect(video.currentTime).toBe(108);
    expect(video.play).toHaveBeenCalledOnce();
    expect(view.getByText('CANLI')).toBeDefined();
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
