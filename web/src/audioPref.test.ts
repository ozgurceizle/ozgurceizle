import {beforeEach, describe, expect, it, vi} from 'vitest';

import type {StreamResult, StreamVariant} from './api';

const KEY = 'ozgurceizle.audioPref.v1';
const SETTINGS_KEY = 'ozgurceizle.settings.v1';

async function freshAudioPref(audio: 'any' | 'dub' | 'sub' = 'any') {
  vi.resetModules();
  window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({audio}));
  return import('./audioPref');
}

function variant(label: string): StreamVariant {
  return {label, streamUrl: `https://ornek.test/${encodeURIComponent(label)}`, referer: '', quality: '', isHls: true, subtitles: []};
}

function stream(...labels: string[]): StreamResult {
  const sources = labels.map(variant);
  return {...sources[0]!, sources};
}

const labelsOf = (s: StreamResult | null) => s?.sources.map(x => x.label);

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('audioKindOf', () => {
  it('Türkçe ve İngilizce etiketleri tanır, büyük/küçük harfe bakmaz', async () => {
    const {audioKindOf} = await freshAudioPref();
    expect(audioKindOf('Türkçe Dublaj')).toBe('Dublaj');
    expect(audioKindOf('TÜRKÇE DUBLAJ')).toBe('Dublaj');
    expect(audioKindOf('Dual Audio 1080p')).toBe('Dublaj');
    expect(audioKindOf('Türkçe Altyazılı')).toBe('Altyazılı');
    expect(audioKindOf('ALTYAZILI')).toBe('Altyazılı');
    expect(audioKindOf('English Sub')).toBe('Altyazılı');
    expect(audioKindOf('Kaynak 1')).toBeNull();
    expect(audioKindOf('')).toBeNull();
  });

  it('hem dublaj hem altyazı geçen etiket dublaj sayılır', async () => {
    const {audioKindOf} = await freshAudioPref();
    expect(audioKindOf('Dublaj + Altyazı')).toBe('Dublaj');
  });
});

describe('preferAudio', () => {
  it('ayar "dub" ise dublajlılar öne gelir, kendi aralarındaki sıra korunur', async () => {
    const {preferAudio} = await freshAudioPref('dub');
    const result = preferAudio(stream('Altyazılı A', 'Dublaj A', 'Kaynak', 'Dublaj B'), null);
    expect(labelsOf(result)).toEqual(['Dublaj A', 'Dublaj B', 'Altyazılı A', 'Kaynak']);
  });

  it('tercih yoksa, tek kaynak varsa ya da hepsi aynı türdeyse akış aynen döner', async () => {
    const any = await freshAudioPref('any');
    const s = stream('Altyazılı', 'Dublaj');
    expect(any.preferAudio(s, null)).toBe(s);
    const sub = await freshAudioPref('sub');
    const single = stream('Dublaj');
    expect(sub.preferAudio(single, null)).toBe(single);
    const allSub = stream('Altyazılı 1', 'Altyazılı 2');
    expect(sub.preferAudio(allSub, null)).toBe(allSub);
    const noneSub = stream('Dublaj 1', 'Dublaj 2');
    expect(sub.preferAudio(noneSub, null)).toBe(noneSub);
    expect(sub.preferAudio(null, null)).toBeNull();
  });

  it('dizide hatırlanan tür ayardaki tercihi geçer', async () => {
    const {preferAudio, rememberAudio} = await freshAudioPref('dub');
    rememberAudio('https://ornek.test/dizi', variant('Türkçe Altyazılı'));
    expect(labelsOf(preferAudio(stream('Dublaj', 'Altyazılı'), 'https://ornek.test/dizi'))).toEqual(['Altyazılı', 'Dublaj']);
    expect(labelsOf(preferAudio(stream('Altyazılı', 'Dublaj'), 'https://ornek.test/baska'))).toEqual(['Dublaj', 'Altyazılı']);
  });
});

describe('rememberAudio', () => {
  it('türü belirsiz ya da eksik kaynak kaydedilmez', async () => {
    const {rememberAudio} = await freshAudioPref();
    rememberAudio('https://ornek.test/dizi', undefined);
    rememberAudio('https://ornek.test/dizi', variant('Kaynak 2'));
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it('bozuk kayıt üzerine yeni tercih yazılır', async () => {
    window.localStorage.setItem(KEY, '{bozuk');
    const {rememberAudio} = await freshAudioPref();
    rememberAudio('https://ornek.test/dizi', variant('Dublaj'));
    expect(JSON.parse(window.localStorage.getItem(KEY)!)).toEqual({'https://ornek.test/dizi': 'Dublaj'});
  });

  it('kayıt null ya da dizi ise çökmez', async () => {
    for (const raw of ['null', '[]', '42']) {
      window.localStorage.setItem(KEY, raw);
      const {rememberAudio, preferAudio} = await freshAudioPref('sub');
      expect(() => rememberAudio('https://ornek.test/dizi', variant('Dublaj'))).not.toThrow();
      window.localStorage.setItem(KEY, raw);
      expect(labelsOf(preferAudio(stream('Dublaj', 'Altyazılı'), 'https://ornek.test/dizi'))).toEqual(['Altyazılı', 'Dublaj']);
    }
  });

  it('ek profilin tercihi kendi anahtarında durur', async () => {
    vi.resetModules();
    const profiles = await import('./profiles');
    const kid = profiles.createProfile('Çocuk', 'funEmoji', 's')!;
    profiles.selectProfile(kid.id);
    const {rememberAudio} = await import('./audioPref');
    rememberAudio('https://ornek.test/dizi', variant('Altyazılı'));
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(window.localStorage.getItem(`${KEY}@${kid.id}`)).toContain('Altyazılı');
  });
});
