import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeAll, beforeEach, expect, it, vi} from 'vitest';

const s = vi.hoisted(() => ({
  durum: {} as Record<string, unknown>,
  olay: undefined as (() => void) | undefined,
  birak: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', async asil => ({...await asil<object>(), invoke: (...x: unknown[]) => s.invoke(...x), isTauri: () => true}));
vi.mock('@tauri-apps/api/event', () => ({listen: async (_: string, fn: () => void) => (s.olay = fn, s.birak)}));

let Ekran: typeof import('./Televizyonlar').Televizyonlar;
beforeAll(async () => {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
  Ekran = (await import('./Televizyonlar')).Televizyonlar;
}, 60_000);

const KAPALI = {acik: false, calisiyor: false, adres: null, kod: null, tvler: [], hata: null};
const ACIK = {...KAPALI, acik: true, calisiyor: true, adres: '192.0.2.10:47330'};
const TV = {id: 'a1', ad: 'Samsung TV', eklendi: 1, sonGorulme: Date.now()};
const KOD = {kod: '123456', ad: 'LG TV', kalanSn: 2};

beforeEach(() => {
  s.durum = KAPALI;
  s.birak.mockClear();
  s.invoke.mockReset().mockImplementation(async (komut: string, veri?: {acik?: boolean}) => {
    if (komut === 'kopru_ayarla') s.durum = veri?.acik ? ACIK : KAPALI;
    if (komut === 'kopru_tv_kaldir') s.durum = ACIK;
    if (komut === 'kopru_kod_iptal') s.durum = {...s.durum, kod: null};
    return s.durum;
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const metin = () => document.body.textContent ?? '';
const ac = async (durum: object = KAPALI) => {
  s.durum = durum as typeof s.durum;
  const cikti = render(<Ekran />);
  await act(async () => undefined);
  return cikti;
};
const olay = (durum: object) => act(async () => {
  s.durum = durum as typeof s.durum;
  s.olay!();
});
const dugme = (ad: string) => screen.getByRole('button', {name: ad, hidden: true});
const bas = (ad: string) => act(async () => void fireEvent.click(dugme(ad)));
const anahtar = () => screen.getByRole<HTMLInputElement>('switch');

it('kapalı başlar; açılınca açık kalma notu, boş liste, adres ve karekod görünür', async () => {
  await ac();
  expect(anahtar().checked).toBe(false);
  expect(metin()).not.toContain('açık kalmalı');
  await act(async () => void fireEvent.click(anahtar()));
  expect(s.invoke).toHaveBeenCalledWith('kopru_ayarla', {acik: true});
  expect(anahtar().checked).toBe(true);
  expect(metin()).toContain('açık kalmalı');
  expect(metin()).toContain('Henüz bağlı cihaz yok');
  expect(metin()).toContain('http://192.0.2.10:47330');
  expect(screen.getByRole('img', {name: /karekod/, hidden: true})).toBeTruthy();
});

it('TV isteyince kod çıkar, süresi dolunca olay beklemeden kapanır', async () => {
  vi.useFakeTimers();
  await ac(ACIK);
  await olay({...ACIK, kod: KOD});
  expect(metin()).toContain('LG TV bağlanmak istiyor');
  expect(metin()).toContain('123\u00a0456');
  expect(metin()).toContain('0:02 kaldı');
  await act(async () => void vi.advanceTimersByTime(1000));
  expect(metin()).toContain('0:01 kaldı');
  await act(async () => void vi.advanceTimersByTime(1000));
  expect(metin()).not.toContain('123\u00a0456');
});

it('ekran açık kaldıkça köprüye bildirir', async () => {
  vi.useFakeTimers();
  await ac(ACIK);
  const say = () => s.invoke.mock.calls.filter(([komut, veri]) => komut === 'kopru_ekran' && veri.acik).length;
  expect(say()).toBe(1);
  await act(async () => void vi.advanceTimersByTime(80_000));
  expect(say()).toBe(4);
});

it('kod iptal edilir', async () => {
  await ac({...ACIK, kod: KOD});
  await bas('İptal et');
  expect(s.invoke).toHaveBeenCalledWith('kopru_kod_iptal', undefined);
  expect(metin()).not.toContain('bağlanmak istiyor');
});

it('TV sorulduktan sonra kaldırılır', async () => {
  await ac({...ACIK, tvler: [TV]});
  expect(metin()).toContain('Son bağlantı: bugün');
  await bas('Samsung TV bağlantısını kaldır');
  expect(s.invoke).not.toHaveBeenCalledWith('kopru_tv_kaldir', expect.anything());
  await bas('Kaldır');
  expect(s.invoke).toHaveBeenCalledWith('kopru_tv_kaldir', {id: 'a1'});
  expect(metin()).not.toContain('Samsung TV bağlantı');
  expect(metin()).toContain('Henüz bağlı cihaz yok');
});

it('açılamazsa nedenini yazar, anahtar kapalı kalır', async () => {
  await ac();
  s.invoke.mockImplementation(async (komut: string) => {
    if (komut === 'kopru_ayarla') throw '47330 numaralı port başka bir uygulamada açık.';
    return KAPALI;
  });
  await act(async () => void fireEvent.click(anahtar()));
  expect(metin()).toContain('port başka bir uygulamada açık');
  expect(anahtar().checked).toBe(false);
});

it('açık ama çalışmıyorsa "Tekrar dene" yeniden açar', async () => {
  await ac({...ACIK, calisiyor: false, adres: null, hata: 'Köprü açılamadı'});
  await bas('Tekrar dene');
  expect(s.invoke).toHaveBeenCalledWith('kopru_ayarla', {acik: true});
  expect(metin()).not.toContain('Köprü açılamadı');
});

it('geç gelen eski durum yenisini ezmez; kapanınca dinleme bırakılır', async () => {
  const {unmount} = await ac(ACIK);
  let eski!: (d: object) => void;
  s.invoke.mockImplementationOnce(() => new Promise(ok => (eski = ok)));
  await olay(ACIK);
  await olay({...ACIK, tvler: [TV]});
  await act(async () => eski(ACIK));
  expect(metin()).toContain('Samsung TV');
  unmount();
  expect(s.invoke).toHaveBeenLastCalledWith('kopru_ekran', {acik: false});
  expect(s.birak).toHaveBeenCalledOnce();
});
