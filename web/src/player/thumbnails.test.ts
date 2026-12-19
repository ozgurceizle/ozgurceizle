// @vitest-environment jsdom
import {act, createElement} from 'react';
import {createRoot} from 'react-dom/client';
import {expect, it, vi} from 'vitest';
import {useThumbnail} from './thumbnails';

it('skips transient hovers, releases idle media and keeps the cached frame', () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('main');
  const root = createRoot(host);
  const create = vi.spyOn(document, 'createElement');
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({drawImage: vi.fn()} as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('cached');
  function Preview({time}: {time: number | null}) {
    return useThumbnail({url: '/media.mp4', isFile: true}, time);
  }
  const hover = (time: number | null) => act(() => root.render(createElement(Preview, {time})));
  try {
    hover(12);
    hover(null);
    act(() => vi.advanceTimersByTime(500));
    expect(create).not.toHaveBeenCalledWith('video');
    hover(12);
    act(() => vi.advanceTimersByTime(500));
    const video = create.mock.results.find(r => r.value instanceof HTMLVideoElement)!.value;
    Object.defineProperties(video, {videoWidth: {value: 640}, duration: {value: 13}});
    video.dispatchEvent(new Event('loadedmetadata'));
    expect(video.currentTime).toBeLessThan(13);
    act(() => { video.dispatchEvent(new Event('seeked')); });
    hover(null);
    act(() => vi.advanceTimersByTime(5000));
    expect(load).toHaveBeenCalledOnce();
    expect(video.hasAttribute('src')).toBe(false);
    hover(12);
    act(() => vi.advanceTimersByTime(500));
    expect(host.textContent).toBe('cached');
    expect(create.mock.calls.filter(([tag]) => tag === 'video')).toHaveLength(1);
  } finally {
    act(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
