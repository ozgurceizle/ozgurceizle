import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeAll, beforeEach, expect, it, vi} from 'vitest';

import type {EsitlemeDurumu} from './esitle/esitleme';
import {SunucuHatasi} from './esitle/ag';
import {EslemeHatasi} from './esitle/esle';

const KOD = 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG';
const s = vi.hoisted(() => {
  const dinleyenler = new Set<() => void>();
  return {
    durum: {} as EsitlemeDurumu,
    yerel: false,
    dinle: (fn: () => void) => (dinleyenler.add(fn), () => void dinleyenler.delete(fn)),
    yaz(yeni: Partial<EsitlemeDurumu>) {
      s.durum = {...s.durum, ...yeni};
      dinleyenler.forEach(fn => fn());
    },
    basla: async () => undefined as void,
    hesapAc: vi.fn(), baglantiKodu: vi.fn(), kurtar: vi.fn(), koduYazdim: vi.fn(),
    cizilen: [] as {dur: ReturnType<typeof vi.fn>; tamam: ReturnType<typeof vi.fn>}[],
  };
});
vi.mock('./esitle/baslat', () => ({esitlemeVar: true}));
vi.mock('./esitle/kopru', () => ({yerelVeriVar: () => s.yerel}));
vi.mock('./bulut', () => ({
  kodla: (v: Uint8Array) => v,
  bulutCiz: () => {
    const c = {calisir: true, dur: vi.fn(), tamam: vi.fn(async () => undefined)};
    s.cizilen.push(c);
    return c;
  },
}));
vi.mock('./esitle/esitleme', () => ({
  anlik: () => s.durum, dinle: s.dinle, basla: () => s.basla(), esitle: async () => undefined, hataMetni: () => 'Sunucuya ulaşılamadı',
  hesapAc: (i?: AbortSignal) => s.hesapAc(i), baglantiKodu: (i: AbortSignal) => s.baglantiKodu(i), kurtar: (...x: unknown[]) => s.kurtar(...x), koduYazdim: () => s.koduYazdim(),
}));

let Ekran: typeof import('./IlkAcilis').IlkAcilis;
beforeAll(async () => {
  Ekran = (await import('./IlkAcilis')).IlkAcilis;
}, 60_000);

/** Öteki cihazın katılması testin elindedir. */
let katil: (k: {sayi: string; onayla(ayri: boolean): Promise<void>}) => void;
let sinyaller: AbortSignal[];
beforeEach(() => {
  localStorage.clear();
  s.durum = {durum: 'kapali', calisiyor: false, cihazlar: []};
  s.yerel = false;
  s.cizilen = [];
  s.basla = async () => undefined;
  sinyaller = [];
  s.hesapAc.mockReset().mockImplementation(async () => s.yaz({durum: 'acik', bekleyenKod: KOD}));
  s.koduYazdim.mockReset().mockImplementation(async () => s.yaz({bekleyenKod: undefined}));
  s.kurtar.mockReset().mockImplementation(async () => (s.yaz({durum: 'acik'}), true));
  s.baglantiKodu.mockReset().mockImplementation(async (i: AbortSignal) => {
    sinyaller.push(i);
    return {kod: 'DHZ2-FFE0', bulut: new Uint8Array(16), katilim: () => new Promise(t => { katil = t; })};
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete document.documentElement.dataset.tv;
});

const metin = () => document.body.textContent ?? '';
const bekle = (ms = 0) => act(async () => void await new Promise(t => setTimeout(t, ms)));
const bas = (ad: string) => act(async () => void fireEvent.click(screen.getByRole('button', {name: ad})));
const ac = async () => {
  const bitti = vi.fn();
  render(<Ekran onDone={bitti} />);
  await bekle();
  return bitti;
};
const soruldu = () => localStorage.getItem('ozgurceizle.hesapSoruldu');

it('"Şimdi değil" sunucu hiç yanıt vermezken de geçer ve bir daha sorulmaz', async () => {
  s.basla = () => new Promise(() => undefined);
  const bitti = await ac();
  expect(soruldu()).toBeNull();
  await bas('Şimdi değil');
  expect(bitti).toHaveBeenCalledExactlyOnceWith(false);
  expect(soruldu()).toBe('1');
  expect(s.baglantiKodu).not.toHaveBeenCalled();
});

it('yeni hesap tek dokunuşla açılır; kod "Sonra" denince durumda bekler', async () => {
  const bitti = await ac();
  await bas('Yeni hesap aç');
  expect(metin()).toContain(KOD);
  expect(bitti).not.toHaveBeenCalled();
  await bas('Sonra');
  expect(bitti).toHaveBeenCalledExactlyOnceWith(false);
  expect(s.durum.bekleyenKod).toBe(KOD);
});

it('"Yazdım" denince kod unutulur ve uygulama açılır', async () => {
  const bitti = await ac();
  await bas('Yeni hesap aç');
  await bas('Yazdım');
  expect(s.koduYazdim).toHaveBeenCalledOnce();
  expect(bitti).toHaveBeenCalledOnce();
});

it('hesap açılamazsa nedeni görünür, soru yerinde kalır', async () => {
  s.hesapAc.mockRejectedValue(new SunucuHatasi('ag'));
  const bitti = await ac();
  await bas('Yeni hesap aç');
  expect(metin()).toContain('Sunucuya ulaşılamadı');
  expect(soruldu()).toBeNull();
  await bas('Şimdi değil');
  expect(bitti).toHaveBeenCalledOnce();
});

it('bulut, kod, sayı ve bilete dönüşme; bağlanınca kendiliğinden ilerler', async () => {
  const bitti = await ac();
  await bas('Hesabım var');
  await bekle(20);
  expect(metin()).toContain('DHZ2-FFE0');
  const onayla = vi.fn(async () => s.yaz({durum: 'acik'}));
  await act(async () => katil({sayi: '123 456', onayla}));
  expect(metin()).toContain('123 456');
  expect(metin()).not.toContain('DHZ2-FFE0');
  expect(s.cizilen[0]!.tamam).toHaveBeenCalledOnce();
  await bas('Sayılar aynı');
  expect(onayla).toHaveBeenCalledWith(false);
  expect(bitti).not.toHaveBeenCalled();
  await bekle(1_300);
  expect(bitti).toHaveBeenCalledExactlyOnceWith(true);
});

it('cihazda kayıt varsa birleştirmeden önce sorar', async () => {
  s.yerel = true;
  await ac();
  await bas('Hesabım var');
  const onayla = vi.fn(async () => undefined);
  await act(async () => katil({sayi: '123 456', onayla}));
  screen.getByRole('button', {name: 'Sayılar aynı'}).focus();
  await bas('Sayılar aynı');
  expect(onayla).not.toHaveBeenCalled();
  expect(metin()).toContain('Bu cihazda izlediklerin ne olsun?');
  expect(document.activeElement?.textContent).toContain('ne olsun?');
  await act(async () => void fireEvent.click(screen.getByRole('radio', {name: /Ayrı profil/})));
  await bas('Devam');
  expect(onayla).toHaveBeenCalledWith(true);
});

it('geri dönünce bekleyen bağlantı iptal edilir, bulut durur', async () => {
  await ac();
  await bas('Hesabım var');
  await bekle(20);
  act(() => void fireEvent.keyDown(document.body, {key: 'Escape'}));
  expect(sinyaller[0]!.aborted).toBe(true);
  expect(s.cizilen[0]!.dur).toHaveBeenCalledOnce();
  expect(metin()).toContain('Kaldığın yer her cihazında');
});

it('5 dakikası dolan kod kendiliğinden yenilenir, hemen düşen yenilenmez', async () => {
  vi.useFakeTimers();
  let dus: (e: unknown) => void = () => undefined;
  s.baglantiKodu.mockImplementation(async () => ({kod: 'DHZ2-FFE0', bulut: new Uint8Array(16), katilim: () => new Promise((_, r) => { dus = r; })}));
  render(<Ekran onDone={vi.fn()} />);
  await bas('Hesabım var');
  await act(async () => void await vi.advanceTimersByTimeAsync(300_000));
  await act(async () => dus(new EslemeHatasi('sure')));
  expect(s.baglantiKodu).toHaveBeenCalledTimes(2);
  await act(async () => dus(new SunucuHatasi('yok')));
  expect(s.baglantiKodu).toHaveBeenCalledTimes(2);
  expect(metin()).toContain('Bağlanamadı');
});

it('TV düzeninde bulut baştan ekrandadır ve katılan cihaz soruyu kapatmaz', async () => {
  document.documentElement.dataset.tv = '';
  const bitti = await ac();
  await bekle(20);
  expect(metin()).toContain('DHZ2-FFE0');
  expect(document.activeElement?.textContent).toContain('Yeni hesap aç');
  await act(async () => katil({sayi: '123 456', onayla: async () => s.yaz({durum: 'acik'})}));
  expect(document.activeElement?.textContent).toContain('Sayılar aynı');
  await bas('Sayılar aynı');
  expect(bitti).not.toHaveBeenCalled();
  expect(metin()).toContain('Bağlandı');
});

it('basılı tutulan OK düğmeye basmaz', async () => {
  await ac();
  const dugme = screen.getByRole('button', {name: 'Yeni hesap aç'});
  expect(fireEvent.keyDown(dugme, {key: 'Enter', repeat: true})).toBe(false);
  expect(fireEvent.keyDown(dugme, {key: 'Enter'})).toBe(true);
});

it('öteki pencere açıkken geçer ama cevaplanmış saymaz; hesabı olan cihazda hiç durmaz', async () => {
  const bitti = await ac();
  act(() => s.yaz({durum: 'mesgul'}));
  expect(bitti).toHaveBeenCalledOnce();
  expect(soruldu()).toBeNull();
  cleanup();
  s.durum = {...s.durum, durum: 'acik'};
  expect(await ac()).toHaveBeenCalledOnce();
  expect(soruldu()).toBe('1');
});

it('hesap açılırken "Şimdi değil" denirse hesap açma iptal edilir', async () => {
  let iptal: AbortSignal | undefined;
  s.hesapAc.mockImplementation((i: AbortSignal) => (iptal = i, new Promise(() => undefined)));
  const bitti = vi.fn();
  const {unmount} = render(<Ekran onDone={bitti} />);
  await bekle();
  await bas('Yeni hesap aç');
  expect(iptal?.aborted).toBe(false);
  await bas('Şimdi değil');
  expect(bitti).toHaveBeenCalledExactlyOnceWith(false);
  unmount();
  expect(iptal?.aborted).toBe(true);
});

it('sayfa gizliyken süresi dolan kod yenilenmez, geri gelince yenilenir', async () => {
  vi.useFakeTimers();
  let dus: (e: unknown) => void = () => undefined;
  s.baglantiKodu.mockImplementation(async () => ({kod: 'DHZ2-FFE0', bulut: new Uint8Array(16), katilim: () => new Promise((_, r) => { dus = r; })}));
  render(<Ekran onDone={vi.fn()} />);
  await bas('Hesabım var');
  const gizli = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  await act(async () => void await vi.advanceTimersByTimeAsync(300_000));
  await act(async () => dus(new EslemeHatasi('sure')));
  expect(s.baglantiKodu).toHaveBeenCalledTimes(1);
  gizli.mockRestore();
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
  expect(s.baglantiKodu).toHaveBeenCalledTimes(2);
});
