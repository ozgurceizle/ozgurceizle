import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {griYap, kameraAc, KameraHatasi, kareBoyu} from './kamera';

class Iz extends EventTarget {
  stop = vi.fn();
}
type Akis = MediaStream & {iz: Iz};
const akis = () => {
  const iz = new Iz();
  return {iz, getTracks: () => [iz], getVideoTracks: () => [iz]} as unknown as Akis;
};
const gizle = (gizli: boolean) => {
  Object.defineProperty(document, 'hidden', {configurable: true, value: gizli});
  document.dispatchEvent(new Event('visibilitychange'));
};
const olsun = () => new Promise<void>(t => setTimeout(t));
const hata = (ad: string) => Object.assign(new Error(ad), {name: ad});

let acilan: Akis[];
let iste: ReturnType<typeof vi.fn<(c: MediaStreamConstraints) => Promise<MediaStream>>>;
let video: HTMLVideoElement;
let kareler: ((simdi: number, bilgi: {captureTime?: number}) => void)[];
let iptal: AbortController;
const kare = vi.fn<(gri: Uint8ClampedArray, en: number, boy: number, tMs: number) => void>();

beforeEach(() => {
  acilan = [];
  iste = vi.fn(async () => {
    const a = akis();
    acilan.push(a);
    return a;
  });
  Object.defineProperty(navigator, 'mediaDevices', {configurable: true, value: {getUserMedia: iste}});
  video = document.createElement('video');
  video.play = vi.fn(async () => undefined);
  video.pause = vi.fn();
  Object.defineProperties(video, {srcObject: {writable: true, value: null}, videoWidth: {value: 640}, videoHeight: {value: 480}, readyState: {value: 4}});
  kareler = [];
  Object.assign(video, {requestVideoFrameCallback: (fn: never) => kareler.push(fn), cancelVideoFrameCallback: () => void (kareler = [])});
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: () => undefined, getImageData: (_x: number, _y: number, en: number, boy: number) => ({data: new Uint8ClampedArray(en * boy * 4).fill(200)}),
  } as never);
  iptal = new AbortController();
  kare.mockReset();
});
afterEach(() => {
  iptal.abort();
  gizle(false);
  delete (window as any).OzgurceizleKamera;
});
const kareGelsin = async (simdi: number, captureTime?: number) => {
  kareler.splice(0).forEach(fn => fn(simdi, {captureTime}));
  await olsun();
};

it('arka kamera, sessiz; kare gri ve en çok 480 kısa kenar', async () => {
  await kameraAc(video, {kare, iptal: iptal.signal});
  expect(iste).toHaveBeenCalledOnce();
  expect(iste.mock.calls[0]![0]).toMatchObject({audio: false, video: {facingMode: {ideal: 'environment'}, width: {ideal: 640}, height: {ideal: 480}}});
  expect(video.srcObject).toBe(acilan[0]);
  await kareGelsin(1000, 990);
  expect(kare).toHaveBeenCalledWith(expect.any(Uint8ClampedArray), 640, 480, 990);
  expect(kare.mock.calls[0]![0]).toHaveLength(640 * 480);
  expect(kare.mock.calls[0]![0][7]).toBe(200);
});

it('kare boyu ve gri dönüşüm', () => {
  expect(kareBoyu(640, 480)).toEqual([640, 480]);
  expect(kareBoyu(1080, 1920)).toEqual([480, 852]);
  expect(kareBoyu(320, 240)).toEqual([320, 240]);
  const gri = new Uint8ClampedArray(3);
  griYap(Uint8ClampedArray.of(255, 255, 255, 255, 0, 0, 0, 255, 0, 255, 0, 255), gri);
  expect([...gri]).toEqual([255, 0, 149]);
});

it('geri giden ya da yinelenen an verilmez; iş bitmeden yeni kare istenmez', async () => {
  let bitsin!: () => void;
  await kameraAc(video, {kare: (...x) => (kare(...x), kare.mock.calls.length === 3 ? new Promise<void>(t => { bitsin = t; }) : undefined), iptal: iptal.signal});
  await kareGelsin(1000, 1000);
  await kareGelsin(1033, 1000);
  await kareGelsin(1066, 990);
  expect(kare).toHaveBeenCalledTimes(1);
  await kareGelsin(2000);
  await kareGelsin(3000);
  expect(kare).toHaveBeenCalledTimes(3);
  expect(kareler).toHaveLength(0);
  bitsin();
  await olsun();
  expect(kareler).toHaveLength(1);
});

it('işi uzun süren kareden sonra arayüze de süre kalır', async () => {
  let an = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => an);
  await kameraAc(video, {kare: (...x) => { kare(...x); an += 50; }, iptal: iptal.signal});
  await kareGelsin(1, 1);
  an = 70;
  await kareGelsin(70, 70);
  expect(kare).toHaveBeenCalledTimes(1);
  an = 101;
  await kareGelsin(101, 101);
  expect(kare).toHaveBeenCalledTimes(2);
});

it('requestVideoFrameCallback yoksa ekran karesiyle sürer', async () => {
  Object.assign(video, {requestVideoFrameCallback: undefined});
  const ekran: FrameRequestCallback[] = [];
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(fn => ekran.push(fn));
  await kameraAc(video, {kare, iptal: iptal.signal});
  Object.defineProperty(video, 'currentTime', {configurable: true, value: 1});
  ekran.splice(0).forEach(fn => fn(500));
  await olsun();
  expect(kare).toHaveBeenCalledWith(expect.anything(), 640, 480, 500);
  // Kamera yeni kare vermedi.
  ekran.splice(0).forEach(fn => fn(516));
  await olsun();
  expect(kare).toHaveBeenCalledTimes(1);
});

it('ekran kapanınca kamera kapanır, kare gelmez', async () => {
  await kameraAc(video, {kare, iptal: iptal.signal});
  iptal.abort();
  expect(acilan[0]!.iz.stop).toHaveBeenCalled();
  expect(video.srcObject).toBeNull();
  await kareGelsin(1);
  gizle(true);
  gizle(false);
  await olsun();
  expect(kare).not.toHaveBeenCalled();
  expect(iste).toHaveBeenCalledOnce();
});

it('izin beklenirken kapanan ekranın kamerası gelir gelmez kapanır', async () => {
  let ver!: (a: MediaStream) => void;
  iste.mockImplementation(() => new Promise(t => { ver = t; }));
  const acilis = kameraAc(video, {kare, iptal: iptal.signal}).catch(e => e);
  await olsun();
  iptal.abort();
  expect(await acilis).toMatchObject({kod: 'iptal'});
  const gec = akis();
  ver(gec);
  await olsun();
  expect(gec.iz.stop).toHaveBeenCalled();
  expect(video.srcObject).toBeNull();
});

it('önceden iptal edilmişse kamera hiç istenmez', async () => {
  iptal.abort();
  await expect(kameraAc(video, {kare, iptal: iptal.signal})).rejects.toMatchObject({kod: 'iptal'});
  expect(iste).not.toHaveBeenCalled();
});

it('gizlenince kapanır, dönünce yeniden açılır', async () => {
  await kameraAc(video, {kare, iptal: iptal.signal});
  gizle(true);
  expect(acilan[0]!.iz.stop).toHaveBeenCalled();
  expect(video.srcObject).toBeNull();
  gizle(false);
  await olsun();
  expect(acilan).toHaveLength(2);
  expect(video.srcObject).toBe(acilan[1]);
});

it('Android izin penceresi sayfayı gizler: açılış düşmez, gizliyken gelen kamera tutulmaz', async () => {
  let ver!: (a: MediaStream) => void;
  iste.mockImplementationOnce(() => new Promise(t => { ver = t; }));
  let acildi = false;
  const acilis = kameraAc(video, {kare, iptal: iptal.signal}).then(() => { acildi = true; });
  gizle(true);
  const ilk = akis();
  ver(ilk);
  await olsun();
  expect(ilk.iz.stop).toHaveBeenCalled();
  expect(acildi).toBe(false);
  gizle(false);
  await acilis;
  expect(video.srcObject).toBe(acilan[0]);
  expect(acilan[0]!.iz.stop).not.toHaveBeenCalled();
});

it('oynatma başlarken gizlenip dönen sayfada kamera yeniden açılır', async () => {
  let dusur!: (e: Error) => void;
  vi.mocked(video.play).mockImplementationOnce(() => new Promise((_, h) => { dusur = h; }));
  const acilis = kameraAc(video, {kare, iptal: iptal.signal});
  await olsun();
  gizle(true);
  gizle(false);
  dusur(hata('AbortError'));
  await acilis;
  expect(acilan[0]!.iz.stop).toHaveBeenCalled();
  expect(video.srcObject).toBe(acilan[1]);
});

it.each([
  ['NotAllowedError', 'izin'], ['SecurityError', 'izin'], ['NotFoundError', 'yok'], ['OverconstrainedError', 'yok'],
  ['NotReadableError', 'mesgul'], ['AbortError', 'mesgul'],
])('%s: %s', async (ad, kod) => {
  iste.mockRejectedValue(hata(ad));
  const e = await kameraAc(video, {kare, iptal: iptal.signal}).catch(x => x);
  expect(e).toBeInstanceOf(KameraHatasi);
  expect(e.kod).toBe(kod);
});

it('kamera arayüzü olmayan cihazda kamera yoktur', async () => {
  Object.defineProperty(navigator, 'mediaDevices', {configurable: true, value: undefined});
  await expect(kameraAc(video, {kare, iptal: iptal.signal})).rejects.toMatchObject({kod: 'yok'});
});

it('sonradan kaybedilen kamera bildirilir', async () => {
  const kapandi = vi.fn();
  await kameraAc(video, {kare, iptal: iptal.signal, kapandi});
  acilan[0]!.iz.dispatchEvent(new Event('ended'));
  expect(kapandi).toHaveBeenCalledWith(expect.objectContaining({kod: 'mesgul'}));
  expect(acilan[0]!.iz.stop).toHaveBeenCalled();

  kapandi.mockClear();
  await kameraAc(video, {kare, iptal: iptal.signal, kapandi});
  gizle(true);
  iste.mockRejectedValue(hata('NotReadableError'));
  gizle(false);
  await olsun();
  expect(kapandi).toHaveBeenCalledOnce();
});

it('Android kapısı yalnız kamera istenirken açılır', async () => {
  const sira: string[] = [];
  (window as any).OzgurceizleKamera = {ac: () => sira.push('ac'), kapat: () => sira.push('kapat')};
  iste.mockImplementation(async () => (sira.push('iste'), akis()));
  await kameraAc(video, {kare, iptal: iptal.signal});
  expect(sira).toEqual(['ac', 'iste', 'kapat']);
  iste.mockRejectedValue(hata('NotAllowedError'));
  sira.length = 0;
  await kameraAc(video, {kare, iptal: iptal.signal}).catch(() => undefined);
  expect(sira).toEqual(['ac', 'kapat']);
});
