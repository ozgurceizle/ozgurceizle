import {describe, expect, it, vi} from 'vitest';

import {bufferProfile, bufferedUntil, gapTarget, clamp, cueAt, finiteOr, formatTime, parseWebVTT, spokenTime, watchMediaError} from './playerUtils';

it('HLS kurtarmasını bekler, yalnız kalıcı medya hatasını bir kez bildirir', () => {
  vi.useFakeTimers();
  const video = document.createElement('video');
  const fail = vi.fn();
  const stop = watchMediaError(video, fail);
  let error: object | null = {};
  Object.defineProperty(video, 'error', {get: () => error});
  try {
    video.dispatchEvent(new Event('error'));
    vi.advanceTimersByTime(500);
    error = null;
    vi.advanceTimersByTime(3000);
    expect(fail).not.toHaveBeenCalled();
    error = {};
    video.dispatchEvent(new Event('error'));
    video.dispatchEvent(new Event('error'));
    vi.advanceTimersByTime(3000);
    expect(fail).toHaveBeenCalledOnce();
    video.dispatchEvent(new Event('error'));
    stop();
    video.dispatchEvent(new Event('error'));
    vi.advanceTimersByTime(3000);
    expect(fail).toHaveBeenCalledOnce();
  } finally {
    stop();
    vi.useRealTimers();
  }
});

describe('kopuk tampon aralıkları', () => {
  const ranges = (...pairs: [number, number][]): TimeRanges => ({
    length: pairs.length,
    start: i => pairs[i][0],
    end: i => pairs[i][1],
  });
  it('önceki aramadan kalan uzak parçayı dolu göstermez', () => {
    expect(bufferedUntil(ranges([0, 4], [4.01, 10], [50, 70]), 2)).toBe(10);
    expect(bufferedUntil(ranges([0, 4], [50, 70]), 30)).toBe(30);
  });
  it('oynatılabilir kareyi veya uzun bir boşluğu atlamaz', () => {
    expect(gapTarget(ranges([0, 4], [5, 6]), 3)).toBeNull();
    expect(gapTarget(ranges([8, 10]), 4)).toBeNull();
    expect(gapTarget(ranges(), 0)).toBeNull();
  });
  it('çok kısa parçanın içine sarar', () => {
    expect(gapTarget(ranges([0, 4], [5, 5.04]), 4)).toBeCloseTo(5.02);
  });
});

describe('süre biçimleri', () => {
  it('formatTime dakika ve saat olarak yazar', () => {
    expect(formatTime(75)).toBe('1:15');
    expect(formatTime(3725)).toBe('1:02:05');
    expect(formatTime(59.9)).toBe('0:59');
  });

  it('formatTime geçersiz değerde 0:00 verir', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(Number.NaN)).toBe('0:00');
    expect(formatTime(Number.POSITIVE_INFINITY)).toBe('0:00');
    expect(formatTime(-5)).toBe('0:00');
  });

  it('spokenTime ekran okuyucu için sözle yazar', () => {
    expect(spokenTime(75)).toBe('1 dakika 15 saniye');
    expect(spokenTime(3600)).toBe('1 saat 0 saniye');
    expect(spokenTime(Number.NaN)).toBe('0 saniye');
  });
});

describe('tampon profili', () => {
  it('az bellekli cihazda küçülür, hiçbir kademede taşmaz', () => {
    const small = bufferProfile(true);
    const desktop = bufferProfile(false);
    expect(small.megabytes).toBeLessThan(desktop.megabytes);
    expect(small.maxAheadSeconds).toBeLessThan(desktop.maxAheadSeconds);
    expect(small.backSeconds).toBeLessThan(desktop.backSeconds);
    for (const profile of [small, desktop]) {
      expect(profile.aheadSeconds).toBeLessThanOrEqual(profile.maxAheadSeconds);
      expect(profile.megabytes).toBeLessThanOrEqual(100);
    }
  });
});

describe('sayı yardımcıları', () => {
  it('clamp değeri aralıkta tutar', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-1, 0, 10)).toBe(0);
    expect(clamp(11, 0, 10)).toBe(10);
  });

  it('finiteOr sonlu olmayan değerde yedeği verir', () => {
    expect(finiteOr(3)).toBe(3);
    expect(finiteOr(Number.NaN, 7)).toBe(7);
    expect(finiteOr(null, 7)).toBe(7);
    expect(finiteOr(undefined)).toBe(0);
  });
});

describe('altyazı', () => {
  const vtt = [
    'WEBVTT',
    '',
    '1',
    '00:00:01.000 --> 00:00:03.500 align:middle',
    '<i>Merhaba</i>',
    'dünya',
    '',
    '01:05,000 --> 01:07,000',
    'SRT virgülü',
    '',
    'bozuk --> satır',
    'atlanır',
    '',
  ].join('\r\n');

  it('WebVTT ipuçlarını okur, etiketleri ve bozuk satırları atar', () => {
    expect(parseWebVTT(vtt)).toEqual([
      {start: 1, end: 3.5, text: 'Merhaba\ndünya'},
      {start: 65, end: 67, text: 'SRT virgülü'},
    ]);
    expect(parseWebVTT('')).toEqual([]);
  });

  it('çakışan satırları birlikte gösterir ve tam sınırda eski satırı kaldırır', () => {
    const cues = parseWebVTT('00:02 --> 00:03\nİki\n\n00:01 --> 00:10\nBir\n\n00:03 --> 00:04\nÜç');
    expect(cueAt(cues, 2)).toBe('Bir\nİki');
    expect(cueAt(cues, 3)).toBe('Bir\nÜç');
    expect(cueAt(cues, 5)).toBe('Bir');
    expect(cueAt(cues, 10)).toBe('');
  });

  it('Türkçe karakterleri ve SRT satırlarını çözer, ters zamanları atlar', () => {
    const cues = parseWebVTT('1\r\n00:00:00,100 --> 00:00:01,000\r\n&Gbreve;&#x131;&#351; &amp; İ<br>Çözüldü\r\n\r\n2\r\n00:02 --> 00:01\r\nX');
    expect(cues).toEqual([{start: 0.1, end: 1, text: 'Ğış & İ\nÇözüldü'}]);
  });

  it('cueAt o andaki ipucunu bulur', () => {
    const cues = parseWebVTT(vtt);
    expect(cueAt(cues, 2)).toBe('Merhaba\ndünya');
    expect(cueAt(cues, 66)).toBe('SRT virgülü');
    expect(cueAt(cues, 10)).toBe('');
    expect(cueAt([], 1)).toBe('');
  });
});
