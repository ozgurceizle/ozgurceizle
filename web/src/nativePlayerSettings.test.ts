import {beforeEach, describe, expect, it, vi} from 'vitest';

import {applyNativeSettings, NATIVE_SETTINGS_EVENT, nativePlayerSettings} from './nativePlayerSettings';
import {playNatively} from './nativePlayer';
import {DEFAULT_SUBTITLE_STYLE, normalizeSubtitleStyle, savedSubtitleStyle, SUBTITLE_STYLE_KEY, withCurrent} from './player/subtitleStyle';
import {maxVideoHeight} from './quality';
import {getSettings, reloadSettings} from './settings';

import type {StreamResult} from './api';

beforeEach(() => {
  window.localStorage.clear();
  reloadSettings();
});

describe('altyazı görünümü', () => {
  it('kayıt yokken ve bozukken varsayılanı verir', () => {
    expect(savedSubtitleStyle()).toEqual(DEFAULT_SUBTITLE_STYLE);
    window.localStorage.setItem(SUBTITLE_STYLE_KEY, '{bozuk');
    expect(savedSubtitleStyle()).toEqual(DEFAULT_SUBTITLE_STYLE);
  });

  it('opaklığı 0–100 arasında tutar, sayı olmayanı yok sayar', () => {
    expect(normalizeSubtitleStyle({background: -20}).background).toBe(0);
    expect(normalizeSubtitleStyle({background: 0}).background).toBe(0);
    expect(normalizeSubtitleStyle({background: 250}).background).toBe(100);
    expect(normalizeSubtitleStyle({background: '40'}).background).toBe(62);
    expect(normalizeSubtitleStyle({background: Number.NaN}).background).toBe(62);
  });

  it('boyut ve konumu sınırlar, eski ve bilinmeyen renkleri çevirir', () => {
    expect(normalizeSubtitleStyle({size: 900, position: 99})).toMatchObject({size: 200, position: 80});
    expect(normalizeSubtitleStyle({color: '#ffe66d'}).color).toBe('yellow');
    expect(normalizeSubtitleStyle({color: 'constructor'}).color).toBe('white');
  });

  it('ara değeri hazır seçeneklerin arasına koyar', () => {
    expect(withCurrent([[0, 'Yok'], [62, 'Koyu']], 40)).toEqual([[0, 'Yok'], [40, '%40'], [62, 'Koyu']]);
    expect(withCurrent([[0, 'Yok']], 0)).toEqual([[0, 'Yok']]);
  });
});

describe('yerel oynatıcı köprüsü', () => {
  it('masaüstüyle aynı varsayılanları gönderir', () => {
    expect(nativePlayerSettings('movie')).toEqual({
      language: 'tr',
      videoFit: 'smart',
      rateScope: 'movie',
      rate: 1,
      subtitle: DEFAULT_SUBTITLE_STYLE,
      audio: {normalize: false, night: false, mono: false, delayMs: 0, balance: 0},
    });
  });

  it('gelen değişikliği aynı kayda yazar, diğer alanlara dokunmaz', () => {
    const changed = vi.fn();
    window.addEventListener(NATIVE_SETTINGS_EVENT, changed, {once: true});
    applyNativeSettings({subtitle: {background: 0}});
    expect(JSON.parse(window.localStorage.getItem(SUBTITLE_STYLE_KEY)!)).toEqual({...DEFAULT_SUBTITLE_STYLE, background: 0});
    expect(changed).toHaveBeenCalledOnce();

    applyNativeSettings({subtitle: {color: 'cyan'}, audio: {night: true, delayMs: 900, balance: -4}, videoFit: 'fill', maxHeight: 1080});
    expect(savedSubtitleStyle()).toMatchObject({background: 0, color: 'cyan'});
    expect(getSettings()).toMatchObject({nightMode: true, audioDelayMs: 500, audioBalance: -1, videoFit: 'fill', monoAudio: false});
    expect(maxVideoHeight()).toBe(1080);
  });

  it('hızı film ve dizi için ayrı saklar', () => {
    applyNativeSettings({rate: 1.5, rateScope: 'series'});
    expect(nativePlayerSettings('series').rate).toBe(1.5);
    expect(nativePlayerSettings('movie').rate).toBe(1);
  });

  it('geçersiz değerleri yazmaz', () => {
    const before = getSettings();
    const height = maxVideoHeight();
    applyNativeSettings(null);
    applyNativeSettings('x');
    applyNativeSettings({rate: 9, rateScope: 'movie', videoFit: 'zoom', maxHeight: 333, audio: {night: 'evet', delayMs: null}});
    expect(nativePlayerSettings('movie').rate).toBe(1);
    expect(getSettings()).toEqual(before);
    expect(maxVideoHeight()).toBe(height);
  });

  it('oynatıcıyı kayıtlı ayarlarla açar', () => {
    const play = vi.fn((_payload: string) => true);
    vi.stubGlobal('OzgurceizlePlayer', {play});
    applyNativeSettings({subtitle: {background: 35}});
    const stream = {
      streamUrl: 'http://127.0.0.1/a.m3u8', label: 'A', subtitles: [], headers: {}, sources: [],
    } as unknown as StreamResult;
    expect(playNatively('Film', stream)).toBe(true);
    const payload = JSON.parse(play.mock.calls[0]![0]);
    expect(payload.settings).toMatchObject({rateScope: 'other', subtitle: {background: 35}});
    vi.unstubAllGlobals();
  });
});
