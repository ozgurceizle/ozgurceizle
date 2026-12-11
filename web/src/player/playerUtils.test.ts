import {describe, expect, it} from 'vitest';

import {bufferProfile, clamp, cueAt, finiteOr, formatTime, parseWebVTT, spokenTime} from './playerUtils';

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

  it('cueAt o andaki ipucunu bulur', () => {
    const cues = parseWebVTT(vtt);
    expect(cueAt(cues, 2)).toBe('Merhaba\ndünya');
    expect(cueAt(cues, 66)).toBe('SRT virgülü');
    expect(cueAt(cues, 10)).toBe('');
    expect(cueAt([], 1)).toBe('');
  });
});
