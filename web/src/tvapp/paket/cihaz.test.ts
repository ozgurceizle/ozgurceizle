import {afterEach, describe, expect, it, vi} from 'vitest';
import {agAdresleri, dinleyiciSinyali, rakam, tusAdi, tuslariIste, uygulamadanCik} from './cihaz';

const tus = (keyCode: number, key = 'Unidentified') => ({keyCode, key}) as KeyboardEvent;
afterEach(() => vi.unstubAllGlobals());

describe('kumanda', () => {
  it('Samsung ve LG kodları ada çevrilir, bilinmeyende tuşun adı kalır', () => {
    expect([10009, 461, 415, 19, 10252, 412, 417, 413, 13, 37].map(k => tusAdi(tus(k)))).toEqual(
      ['GoBack', 'GoBack', 'MediaPlay', 'MediaPause', 'MediaPlayPause', 'MediaRewind', 'MediaFastForward', 'MediaStop', 'Enter', 'ArrowLeft']);
    expect(tusAdi(tus(65, 'a'))).toBe('a');
  });
  it('rakamlar', () => {
    expect([tus(48), tus(57), tus(96), tus(0, '7'), tus(13, 'Enter'), tus(37)].map(rakam)).toEqual(['0', '9', '0', '7', '', '']);
  });
  it('kumandada olmayan tuş ötekilerin kaydını durdurmaz', () => {
    const istenen: string[] = [];
    vi.stubGlobal('tizen', {tvinputdevice: {registerKey: (ad: string) => { if (ad === 'MediaPause') throw new Error(); istenen.push(ad); }}});
    tuslariIste();
    expect(istenen).toContain('MediaPlay');
    expect(istenen).toContain('9');
  });
});

describe('ağ adresi', () => {
  it('Samsung: bağlı olan ağın adresi', async () => {
    vi.stubGlobal('tizen', {systeminfo: {getPropertyValue: (ad: string, tamam: (a: object) => void, yok: () => void) =>
      ad === 'WIFI_NETWORK' ? tamam({ipAddress: '192.168.1.7'}) : yok()}});
    expect(await agAdresleri()).toEqual(['192.168.1.7']);
  });
  it('LG: sistem servisinden', async () => {
    vi.stubGlobal('PalmServiceBridge', class {
      onservicecallback = (_: string) => undefined;
      call() { setTimeout(() => this.onservicecallback(JSON.stringify({wired: {state: 'disconnected'}, wifi: {ipAddress: '10.0.0.4'}}))); }
    });
    expect(await agAdresleri()).toEqual(['10.0.0.4']);
  });
  it('öğrenilemezse boş döner', async () => expect(await agAdresleri()).toEqual([]));
});

it('çıkış: Samsung kendi yoluyla, LG pencereyi kapatarak', () => {
  const exit = vi.fn(), close = vi.fn();
  vi.stubGlobal('close', close);
  uygulamadanCik();
  expect(close).toHaveBeenCalledOnce();
  vi.stubGlobal('tizen', {application: {getCurrentApplication: () => ({exit})}});
  uygulamadanCik();
  expect(exit).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it('dinleyicide signal tanımayan motorda kapanan oynatıcının dinleyicisi kalkar', () => {
  const asil = EventTarget.prototype.addEventListener;
  try {
    EventTarget.prototype.addEventListener = function (tur: string, is: never, s?: boolean | AddEventListenerOptions) {
      asil.call(this, tur, is, typeof s === 'object' ? {once: s.once, capture: s.capture} : s);
    };
    dinleyiciSinyali();
    const is = vi.fn(), dur = new AbortController();
    window.addEventListener('deneme', is, {signal: dur.signal});
    window.dispatchEvent(new Event('deneme'));
    dur.abort();
    window.dispatchEvent(new Event('deneme'));
    window.addEventListener('deneme', is, {signal: dur.signal});
    window.dispatchEvent(new Event('deneme'));
    expect(is).toHaveBeenCalledOnce();
  } finally {
    EventTarget.prototype.addEventListener = asil;
  }
});
