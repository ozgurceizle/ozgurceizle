import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeAll, beforeEach, expect, it, vi} from 'vitest';

import type {EsitlemeDurumu} from './esitle/esitleme';

const KOD = 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG';
const BAGLANTI = 'ozgurceizle://esle?k=ABCD2345&t=taahhut';

const sahte = vi.hoisted(() => {
  const dinleyenler = new Set<() => void>();
  const s = {
    durum: {} as EsitlemeDurumu,
    dinle: (fn: () => void) => (dinleyenler.add(fn), () => void dinleyenler.delete(fn)),
    yaz(yeni: Partial<EsitlemeDurumu>) {
      s.durum = {...s.durum, ...yeni};
      dinleyenler.forEach(fn => fn());
    },
    islem: {} as Record<'hesapAc' | 'yeniKurtarmaKodu' | 'koduYazdim' | 'kurtar' | 'cihazEkle' | 'cihazCikar', ReturnType<typeof vi.fn>>,
  };
  return s;
});
vi.mock('./esitle/kopru', () => ({yerelVeriVar: () => false}));
vi.mock('./esitle/esitleme', () => ({
  anlik: () => sahte.durum, dinle: sahte.dinle, basla: async () => undefined, esitle: async () => undefined,
  gunMetni: () => 'Bugün kullanıldı', neZaman: () => 'az önce', hataMetni: () => 'Hata', kapat: vi.fn(), hesabiSil: vi.fn(), baglantiKodu: vi.fn(),
  ...Object.fromEntries(['hesapAc', 'yeniKurtarmaKodu', 'koduYazdim', 'kurtar', 'cihazEkle', 'cihazCikar']
    .map(ad => [ad, (...x: unknown[]) => sahte.islem[ad as keyof typeof sahte.islem](...x)])),
}));

const cihazlar = [{ad: 'ben', isim: 'Telefon', buCihaz: true}, {ad: 'tv', isim: 'TV', buCihaz: false}];
let baslat: typeof import('./esitle/baslat');
let Bolum: typeof import('./HesapBolumu').HesapBolumu;
beforeAll(async () => {
  // jsdom pencereyi açamıyor.
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true; };
  HTMLDialogElement.prototype.close ??= function () { this.open = false; };
  baslat = await import('./esitle/baslat');
  Bolum = (await import('./HesapBolumu')).HesapBolumu;
}, 60_000);
beforeEach(() => {
  sahte.durum = {durum: 'kapali', calisiyor: false, cihazlar: []};
  // Gerçeğinde de kod, hesabın açıldığı anda durumda görünür; işlem daha sonra döner.
  const kodGelir = async () => {
    await Promise.resolve();
    sahte.yaz({durum: 'acik', cihazlar, bekleyenKod: KOD});
    await Promise.resolve();
    return KOD;
  };
  sahte.islem = {
    hesapAc: vi.fn(kodGelir), yeniKurtarmaKodu: vi.fn(kodGelir),
    koduYazdim: vi.fn(async () => sahte.yaz({bekleyenKod: undefined})),
    kurtar: vi.fn(async () => (sahte.yaz({durum: 'acik', cihazlar}), true)),
    cihazEkle: vi.fn(async () => ({sayi: '123 456', onayla: async () => undefined})),
    cihazCikar: vi.fn(async () => undefined),
  };
});
afterEach(() => {
  cleanup();
  baslat.kodKullanildi();
  vi.useRealTimers();
});

const ac = () => render(<Bolum />);
const metin = () => document.body.textContent ?? '';
const bas = async (ad: string | RegExp) => {
  await act(async () => void fireEvent.click(screen.getAllByRole('button', {name: ad, hidden: true}).at(-1)!));
};
/** Android'in verdiği bağlantı gelir. */
function baglantiGelsin(link = BAGLANTI) {
  let verilecek = link;
  (window as any).OzgurceizleLink = {take: () => { const x = verilecek; verilecek = ''; return x; }};
  baslat.baglantiDinle(() => undefined)();
}

it('kurtarma kodu, ayarlar kapanıp açılsa da "Yazdım" denene dek görünür', async () => {
  const ilk = ac();
  await bas(/Yeni hesap aç/);
  expect(metin()).toContain(KOD);
  ilk.unmount();
  ac();
  expect(metin()).toContain(KOD);
  await bas(/Yazdım/);
  expect(sahte.islem.koduYazdim).toHaveBeenCalledOnce();
  expect(metin()).not.toContain(KOD);
  expect(metin()).toContain('Cihazların');
});

it('kod yoldayken ayarlar kapanırsa sonraki açılışta görünür', async () => {
  const ilk = ac();
  fireEvent.click(screen.getAllByRole('button', {name: /Yeni hesap aç/})[0]!);
  ilk.unmount();
  await act(async () => undefined);
  ac();
  expect(metin()).toContain(KOD);
});

it('gelen bağlantı hesap açılırken bekler; kodu ve kaynağı görülüp onaylanmadan hiçbir şey gönderilmez', async () => {
  baglantiGelsin();
  ac();
  expect(metin()).toContain('ABCD-2345');
  await bas(/Yeni hesap aç/);
  await bas(/Yazdım/);
  expect(metin()).toContain('ABCD-2345');
  expect(metin()).toContain('uygulamanın dışından');
  expect(metin()).not.toContain('Karekod okundu');
  expect(sahte.islem.cihazEkle).not.toHaveBeenCalled();
  await bas(/Kod aynı/);
  expect(sahte.islem.cihazEkle).toHaveBeenCalledWith(BAGLANTI, expect.any(AbortSignal));
  expect(baslat.bekleyenKod()).toBe('');
});

it('vazgeçilen ya da süresi geçen bağlantı bir daha sorulmaz', async () => {
  sahte.durum = {durum: 'acik', calisiyor: false, cihazlar};
  baglantiGelsin();
  const ilk = ac();
  await bas('Vazgeç');
  expect(baslat.bekleyenKod()).toBe('');
  ilk.unmount();
  vi.useFakeTimers({toFake: ['Date']});
  baglantiGelsin();
  expect(baslat.bekleyenKod()).toBe(BAGLANTI);
  vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
  expect(baslat.bekleyenKod()).toBe('');
});

it('kurtarma sürerken vazgeçmek işlemi iptal eder', async () => {
  let iptal: AbortSignal | undefined;
  sahte.islem.kurtar.mockImplementation((_kod, _ayri, sinyal) => {
    iptal = sinyal;
    return new Promise(() => undefined);
  });
  ac();
  await bas(/Kurtarma koduyla gir/);
  fireEvent.change(screen.getByLabelText('Kurtarma kodu'), {target: {value: KOD}});
  await bas('Hesaba gir');
  expect(iptal?.aborted).toBe(false);
  await bas('Vazgeç');
  expect(iptal?.aborted).toBe(true);
});

it('kurtarınca cihazları denetlemek, cihaz çıkarınca kodu yenilemek önerilir', async () => {
  ac();
  await bas(/Kurtarma koduyla gir/);
  fireEvent.change(screen.getByLabelText('Kurtarma kodu'), {target: {value: KOD}});
  await bas('Hesaba gir');
  expect(metin()).toContain('Tanımadığın cihaz var mı?');
  expect(metin()).toContain('Cihazların');
  await bas('TV cihazını çıkar');
  await bas('Çıkar');
  expect(sahte.islem.cihazCikar).toHaveBeenCalledWith('tv');
  expect(metin()).toContain('Çıkardığın cihaz kurtarma kodunu biliyor olabilir');
  await bas('Yeni kod al');
  await bas('Yeni kod al');
  expect(metin()).toContain(KOD);
  await bas(/Yazdım/);
  expect(metin()).not.toContain('biliyor olabilir');
});
