import {expect, it, vi} from 'vitest';
import {networkRetryLimit, receivedBytes, watchFileStall} from './playerUtils';

it('açılmayan kaynakta beklemez, film ortasındaki kopmada denemeyi sürdürür', () => {
  expect(networkRetryLimit('manifestLoadError', 404)).toBe(0);
  expect(networkRetryLimit('manifestLoadTimeOut')).toBe(0);
  expect(networkRetryLimit('manifestParsingError', 200)).toBe(0);
  expect(networkRetryLimit('manifestLoadError', 503)).toBe(2);
  expect(networkRetryLimit('manifestLoadError', 429)).toBe(2);
  expect(networkRetryLimit('fragLoadError', 404)).toBe(5);
});

it('süren parçaların inen baytını toplar', () => {
  expect(receivedBytes([])).toBe(0);
  expect(receivedBytes([{stats: {loaded: 10}}, undefined, {stats: {loaded: 5}}])).toBe(15);
});

it('yanıt vermeyen dosyayı bir kez bildirir; veri geldikçe ve duraklatılınca bekler', () => {
  vi.useFakeTimers();
  const video = document.createElement('video');
  let readyState = 0;
  Object.defineProperty(video, 'readyState', {get: () => readyState});
  const stalled = vi.fn();
  try {
    const stop = watchFileStall(video, stalled, 20_000);
    for (let i = 0; i < 6; i += 1) {
      vi.advanceTimersByTime(10_000);
      video.dispatchEvent(new Event('progress'));
    }
    expect(stalled).not.toHaveBeenCalled();
    readyState = 1; // duraklatılmış (jsdom'da paused hep true)
    vi.advanceTimersByTime(60_000);
    expect(stalled).not.toHaveBeenCalled();
    readyState = 0;
    vi.advanceTimersByTime(60_000);
    expect(stalled).toHaveBeenCalledOnce();
    stop();

    const closed = vi.fn();
    watchFileStall(video, closed, 20_000)();
    vi.advanceTimersByTime(60_000);
    expect(closed).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
