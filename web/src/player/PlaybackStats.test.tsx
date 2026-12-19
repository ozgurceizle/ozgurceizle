import {act, cleanup, fireEvent, render} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {PlaybackStats} from './PlaybackStats';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('samples only the current range and stops sampling when closed', () => {
  vi.useFakeTimers();
  const video = document.createElement('video');
  const quality = vi.fn(() => ({droppedVideoFrames: 3, totalVideoFrames: 120}));
  Object.defineProperties(video, {
    videoWidth: {value: 1920},
    videoHeight: {value: 1080},
    buffered: {value: {length: 2, start: (i: number) => [0, 40][i], end: (i: number) => [18, 60][i]}},
    getVideoPlaybackQuality: {value: quality},
  });
  video.currentTime = 10.5;
  video.playbackRate = 1.5;
  const onClose = vi.fn();
  const view = render(<PlaybackStats video={video} onClose={onClose} />);
  expect(view.getByText('1920 × 1080 · 1,5×')).toBeTruthy();
  expect(view.getByText('Tampon: 7,5 sn')).toBeTruthy();
  expect(view.getByText('Atlanan kare: 3 / 120')).toBeTruthy();
  video.currentTime = 25;
  act(() => vi.advanceTimersByTime(1000));
  expect(view.getByText('Tampon: 0,0 sn')).toBeTruthy();
  fireEvent.click(view.getByRole('button', {name: 'Yayın istatistiklerini kapat'}));
  expect(onClose).toHaveBeenCalledOnce();
  view.unmount();
  quality.mockClear();
  act(() => vi.advanceTimersByTime(3000));
  expect(quality).not.toHaveBeenCalled();
});

it.each([undefined, () => { throw new Error('unsupported'); }])('handles unavailable playback quality', method => {
  const video = document.createElement('video');
  Object.defineProperty(video, 'getVideoPlaybackQuality', {value: method});
  const view = render(<PlaybackStats video={video} onClose={vi.fn()} />);
  expect(view.getByText('Kare bilgisi yok')).toBeTruthy();
  expect(view.getByText('Çözünürlük bekleniyor · 1×')).toBeTruthy();
});
