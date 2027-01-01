import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeAll, beforeEach, expect, it, vi} from 'vitest';

const k = vi.hoisted(() => ({
  durum: 'eslesmemis' as string,
  dinle: new Set<() => void>(),
  cikardi: false,
  kopru: {ip: '127.0.0.1', ad: 'Bilgisayar'} as {ip: string; ad: string; uyumsuz?: boolean} | null,
  basla: vi.fn(),
  bitir: vi.fn(),
  iptal: vi.fn(),
  dene: vi.fn(async () => false),
  yokla: vi.fn(async () => true),
  inmedi: vi.fn(),
}));
vi.mock('./kopruModu', () => ({
  kopruModu: () => true,
  kopruArayuzu: () => 'tel',
  ozellikVar: () => false,
  arayuzSec: vi.fn(),
  parcaInmedi: k.inmedi,
  kopruIstemcisi: async () => ({
    kopruDurumu: () => k.durum,
    kopruyuDinle: (fn: () => void) => (k.dinle.add(fn), () => k.dinle.delete(fn)),
    sayfaKoprusu: async () => k.kopru,
    baskasiCikardi: () => k.cikardi,
    kopruKaydi: () => ({ad: 'Bilgisayar'}),
    esleBasla: k.basla, esleBitir: k.bitir, esleIptal: k.iptal, simdiDene: k.dene, yokla: k.yokla,
  }),
}));

let Kapi: typeof import('./KopruKapisi').KopruKapisi;
let izle: typeof import('./KopruKapisi').parcalariIzle;
beforeAll(async () => {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
  ({KopruKapisi: Kapi, parcalariIzle: izle} = await import('./KopruKapisi'));
}, 60_000);
beforeEach(() => {
  Object.assign(k, {durum: 'eslesmemis', cikardi: false, kopru: {ip: '127.0.0.1', ad: 'Bilgisayar'}});
  k.dinle.clear();
  k.basla.mockReset().mockResolvedValue({istek: 'i1', hane: 6, sureSn: 120, kalanDeneme: 5});
  k.bitir.mockReset();
  k.iptal.mockReset();
  k.yokla.mockReset().mockImplementation(async () => k.durum === 'bagli');
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const metin = () => document.body.textContent ?? '';
const ac = async () => {
  render(<Kapi>{() => <p>uygulama</p>}</Kapi>);
  for (let i = 0; i < 5; i++) await act(async () => undefined);
};
const durum = (yeni: string) => act(async () => {
  k.durum = yeni;
  k.dinle.forEach(fn => fn());
});
const bas = (ad: string) => act(async () => void fireEvent.click(screen.getByRole('button', {name: ad, hidden: true})));
const yaz = (kod: string) => act(async () => void fireEvent.change(screen.getByLabelText('Kod'), {target: {value: kod}}));

it('eşlenmeden uygulama çizilmez; kod tamamlanınca gönderilir, eşlenince açılır', async () => {
  await ac();
  expect(metin()).toContain('Bu cihazı bilgisayara bağla');
  expect(metin()).not.toContain('uygulama');
  await bas('Kod iste');
  await yaz('12 34a');
  expect(k.bitir).not.toHaveBeenCalled();
  k.bitir.mockImplementation(async () => { k.durum = 'bagli'; k.dinle.forEach(fn => fn()); });
  await yaz('123456');
  expect(k.bitir).toHaveBeenCalledWith(k.kopru, 'i1', '123456');
  expect(screen.getByText('uygulama')).toBeTruthy();
  expect(metin()).not.toContain('Kod');
  expect(k.iptal).not.toHaveBeenCalled();
});

it('yanlış kodda hak sayısını söyler ve aynı kodla denetir; hak bitince baştan ister', async () => {
  await ac();
  await bas('Kod iste');
  k.bitir.mockRejectedValue({kod: 'kod_yanlis', kalanDeneme: 4});
  await yaz('111111');
  expect(metin()).toContain('4 deneme hakkın kaldı');
  expect(screen.getByLabelText<HTMLInputElement>('Kod').value).toBe('');
  k.bitir.mockRejectedValue({kod: 'deneme_bitti', tekrarSn: 300});
  await yaz('222222');
  expect(metin()).toContain('5 dakika sonra yeniden dene');
  expect(screen.getByRole('button', {name: 'Kod iste'})).toBeTruthy();
});

it('süre dolunca ve vazgeçince koda dönülmez', async () => {
  vi.useFakeTimers();
  k.basla.mockResolvedValue({istek: 'i2', hane: 6, sureSn: 2, kalanDeneme: 5});
  await ac();
  await bas('Kod iste');
  expect(metin()).toContain('0:02 kaldı');
  await act(async () => void vi.advanceTimersByTime(2000));
  expect(metin()).toContain('Kodun süresi doldu');
  await bas('Kod iste');
  await bas('Vazgeç');
  expect(k.iptal).toHaveBeenCalledWith('127.0.0.1', 'i2');
  expect(screen.queryByLabelText('Kod')).toBeNull();
});

it('köprü yoksa ve bağlantı kaldırıldıysa nedenini yazar', async () => {
  k.kopru = null;
  await ac();
  expect(metin()).toContain('ulaşılamıyor');
  k.kopru = {ip: '127.0.0.1', ad: 'Telefon'};
  await bas('Tekrar dene');
  expect(metin()).toContain('Bu cihazı telefona bağla');
  cleanup();
  k.cikardi = true;
  await ac();
  expect(metin()).toContain('bağlantısı kaldırılmış');
});

it('bağlantı kopunca uygulama yerinde kalır; uzarsa pencere açılır, gelince kapanır', async () => {
  vi.useFakeTimers();
  k.durum = 'bagli';
  await ac();
  await durum('kopuk');
  await act(async () => void vi.advanceTimersByTime(3000));
  expect(metin()).toBe('uygulama');
  await act(async () => void vi.advanceTimersByTime(2000));
  expect(metin()).toContain('Bilgisayar yanıt vermiyor');
  expect(metin()).toContain('uygulama');
  await bas('Şimdi dene');
  expect(k.dene).toHaveBeenCalled();
  await durum('bagli');
  expect(metin()).toBe('uygulama');
});

const inmedi = () => act(async () => void window.dispatchEvent(new Event('vite:preloadError')));

it('ekranın parçası köprü yokken inmezse pencere beklemeden açılır', async () => {
  vi.useFakeTimers();
  k.durum = 'bagli';
  await ac();
  k.yokla.mockImplementation(async () => { k.durum = 'kopuk'; k.dinle.forEach(fn => fn()); return false; });
  await inmedi();
  expect(metin()).toContain('Bilgisayar yanıt vermiyor');
  expect(metin()).toContain('sayfa yenilenir');
  expect(k.inmedi).toHaveBeenCalled();
});

it('inmeyen parça köprü gelince sayfayı bir kez yeniler; oynayan video beklenir, hemen yinelenmez', async () => {
  vi.useFakeTimers();
  const yenile = vi.fn();
  const gecsin = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const istemci = {kopruDurumu: () => k.durum, yokla: k.yokla, kopruyuDinle: (fn: () => void) => (k.dinle.add(fn), () => void k.dinle.delete(fn))};
  const birak = izle(istemci as unknown as Parameters<typeof izle>[0], () => undefined, yenile);
  // Parça eksik değilken kopup gelen bağlantı sayfayı yenilemez.
  k.durum = 'kopuk';
  await durum('bagli');
  await gecsin(5_000);
  expect(yenile).not.toHaveBeenCalled();
  k.durum = 'kopuk';
  await inmedi();
  await gecsin(60_000);
  expect(yenile).not.toHaveBeenCalled();
  const video = document.body.appendChild(document.createElement('video'));
  Object.defineProperties(video, {paused: {value: false}, ended: {value: false}, readyState: {value: 4}});
  await durum('bagli');
  await gecsin(5_000);
  expect(yenile).not.toHaveBeenCalled();
  video.remove();
  await gecsin(1_000);
  expect(yenile).toHaveBeenCalledTimes(1);
  // Yenilenen sayfada parça yine yok (köprü ayakta): döngüye girmez, aralık dolunca yeniden denenir.
  await inmedi();
  await gecsin(20_000);
  expect(yenile).toHaveBeenCalledTimes(1);
  await gecsin(15_000);
  expect(yenile).toHaveBeenCalledTimes(2);
  birak();
  await inmedi();
  await gecsin(60_000);
  expect(yenile).toHaveBeenCalledTimes(2);
});
