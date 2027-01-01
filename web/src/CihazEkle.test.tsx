import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeAll, beforeEach, expect, it, vi} from 'vitest';

import type {KameraAyari} from './kamera';

const VERI = new Uint8Array(16).fill(7);
const s = vi.hoisted(() => ({
  ayar: undefined as KameraAyari | undefined,
  ac: async () => undefined as void,
  okunan: null as Uint8Array | null,
  cihazEkle: vi.fn(),
}));
vi.mock('./bulut', () => ({BulutOkuyucu: class { kilit = 0.5; kare = () => s.okunan; }}));
vi.mock('./esitle/kopru', () => ({yerelVeriVar: () => false}));
vi.mock('./kamera', async asil => ({
  ...await asil<typeof import('./kamera')>(),
  kameraAc: (_: unknown, ayar: KameraAyari) => (s.ayar = ayar, s.ac()),
}));
vi.mock('./esitle/esitleme', () => ({hataMetni: () => 'Kod bulunamadı', cihazEkle: (...x: unknown[]) => s.cihazEkle(...x)}));

let Ekle: typeof import('./CihazEkle').CihazEkle;
let KameraHatasi: typeof import('./kamera').KameraHatasi;
beforeAll(async () => {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
  ({KameraHatasi} = await import('./kamera'));
  Ekle = (await import('./CihazEkle')).CihazEkle;
}, 60_000);

const telefon = (ua: string) => {
  Object.defineProperty(navigator, 'userAgent', {value: ua, configurable: true});
  Object.defineProperty(navigator, 'mediaDevices', {value: {getUserMedia: vi.fn()}, configurable: true});
};
beforeEach(() => {
  telefon('Mozilla/5.0 (Linux; Android 14; Pixel) Mobile');
  s.ayar = undefined;
  s.ac = async () => undefined;
  s.okunan = null;
  s.cihazEkle.mockReset().mockResolvedValue({sayi: '123 456', onayla: async () => undefined});
  navigator.vibrate = vi.fn(() => true);
});
afterEach(cleanup);

const metin = () => document.body.textContent ?? '';
const ac = async () => {
  const bitti = vi.fn();
  render(<Ekle onDone={bitti} />);
  await act(async () => void await new Promise(t => setTimeout(t, 20)));
  return bitti;
};
const bas = (ad: string) => act(async () => void fireEvent.click(screen.getByRole('button', {name: ad, hidden: true})));
const kare = () => act(async () => void s.ayar!.kare(new Uint8ClampedArray(4), 2, 2, 1));

it('telefonda doğrudan kamera açılır; okunan bulut bir kez gönderilir, sayı sorulur', async () => {
  await ac();
  await kare();
  expect(s.cihazEkle).not.toHaveBeenCalled();
  s.okunan = VERI;
  await kare();
  expect(s.ayar!.iptal.aborted).toBe(true);
  await kare();
  expect(s.cihazEkle).toHaveBeenCalledExactlyOnceWith(VERI, expect.any(AbortSignal));
  expect(navigator.vibrate).toHaveBeenCalledOnce();
  expect(metin()).toContain('123 456');
});

it.each([['izin', 'Kamera izni kapalı'], ['yok', 'kamera bulunamadı'], ['mesgul', 'Kamera açılamadı']] as const)('%s: elle yazmaya düşer ve nedeni yazar', async (kod, not) => {
  s.ac = async () => { throw new KameraHatasi(kod); };
  await ac();
  expect(metin()).toContain(not);
  expect(screen.getByLabelText('8 karakterlik kod')).toBeTruthy();
});

it('elle yazmaya geçince ve ekran kapanınca kamera kapanır', async () => {
  await ac();
  const ilk = s.ayar!.iptal;
  await bas('Kodu elle yaz');
  expect(ilk.aborted).toBe(true);
  await bas('Kamerayla okut');
  const ikinci = s.ayar!.iptal;
  expect(ikinci.aborted).toBe(false);
  cleanup();
  expect(ikinci.aborted).toBe(true);
});

it('okunan kod geçmezse nedeni görünür ve yeniden okutulur', async () => {
  s.cihazEkle.mockRejectedValueOnce(new Error());
  await ac();
  s.okunan = VERI;
  await kare();
  expect(metin()).toContain('Kod bulunamadı');
  // Dolu bilet başarı işaretidir, hatada durmaz.
  expect(document.querySelector('[data-okundu]')).toBeNull();
  await bas('Yeniden okut');
  expect(s.ayar!.iptal.aborted).toBe(false);
  await kare();
  expect(metin()).toContain('123 456');
});

it('bilgisayarda elle yazma öndedir, Mac’te ve TV düzeninde kamera önerilmez', async () => {
  telefon('Mozilla/5.0 (Windows NT 10.0)');
  await ac();
  expect(s.ayar).toBeUndefined();
  expect(metin()).toContain('Kamerayla okut');
  cleanup();
  telefon('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)');
  await ac();
  expect(metin()).not.toContain('Kamerayla okut');
  cleanup();
  telefon('Mozilla/5.0 (Linux; Android 11) OzgurceizleTV');
  document.documentElement.dataset.tv = '';
  await ac();
  expect(s.ayar).toBeUndefined();
  expect(metin()).not.toContain('Kamerayla okut');
  delete document.documentElement.dataset.tv;
});
