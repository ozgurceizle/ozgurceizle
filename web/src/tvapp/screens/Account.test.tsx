/** @jsxImportSource solid-js */
import {createSignal} from 'solid-js';
import {render} from 'solid-js/web';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

import type {EsitlemeDurumu} from '../../esitle/esitleme';
import {installRemote} from '../core/focus';
import type {AccountTask} from './Account';

const KOD = 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG';
const sahte = vi.hoisted(() => ({api: {} as Record<string, any>, durum: (() => undefined) as () => unknown, telefon: undefined as undefined | (() => void),
  yerel: false, bulut: [] as string[]}));
vi.mock('../../esitle/kopru', () => ({yerelVeriVar: () => sahte.yerel}));
vi.mock('../data/account', () => ({sync: () => sahte.api, account: () => sahte.durum(), loadAccount: async () => undefined}));
vi.mock('../../bulut', () => ({kodla: () => ({}), bulutCiz: () => (sahte.bulut.push('çiz'),
  {calisir: true, dur: () => sahte.bulut.push('dur'), tamam: async () => void sahte.bulut.push('tamam')})}));
vi.mock('../../remoteControl', () => ({
  listenRemoteSearch: () => () => undefined,
  blockPhoneInput: (fn: () => void) => {
    sahte.telefon = fn;
    return () => void (sahte.telefon = undefined);
  },
}));
import {Account} from './Account';

let birak: (() => void)[] = [];
let kapandi: ReturnType<typeof vi.fn<() => void>>;
beforeEach(() => {
  window.matchMedia = (() => ({matches: false})) as unknown as typeof window.matchMedia;
  vi.useFakeTimers();
  const [durum, yaz] = createSignal<Partial<EsitlemeDurumu>>({durum: 'acik', cihazlar: []});
  sahte.durum = durum;
  sahte.yerel = false;
  sahte.bulut = [];
  sahte.api = {
    hataMetni: () => 'Hata',
    hesapAc: vi.fn(async () => (yaz({...durum(), bekleyenKod: KOD}), KOD)),
    yeniKurtarmaKodu: vi.fn(async () => KOD),
    koduYazdim: vi.fn(async () => undefined),
    cihazCikar: vi.fn(async () => undefined),
    esitle: vi.fn(async () => undefined),
  };
});
afterEach(() => {
  birak.splice(0).forEach(fn => fn());
  document.body.innerHTML = '';
  vi.useRealTimers();
});

/** Bulut sonradan yüklenir; içe aktarma sahte saate bağlı değildir. */
const olsun = async () => {
  await vi.advanceTimersByTimeAsync(0);
  await vi.dynamicImportSettled();
};
async function ac(task: AccountTask) {
  if (task === 'welcome') sahte.durum = () => ({durum: 'kapali', cihazlar: []});
  kapandi = vi.fn();
  const kok = document.body.appendChild(document.createElement('main'));
  birak.push(installRemote());
  const sok = render(() => <Account task={task} close={() => { kapandi(); sok(); }}/>, kok);
  birak.push(() => sok());
  await olsun();
}
async function tus(key: string, repeat = false) {
  window.dispatchEvent(new KeyboardEvent('keydown', {key, repeat, cancelable: true}));
  window.dispatchEvent(new KeyboardEvent('keyup', {key}));
  await olsun();
}
/** Sabırsız kullanıcı: aralıklı, ayrı ayrı basışlar. */
async function ust(kez: number, ara = 300) {
  for (let i = 0; i < kez; i++) {
    await tus('Enter');
    await vi.advanceTimersByTimeAsync(ara);
  }
}
const metin = () => document.body.textContent ?? '';
const odak = () => document.querySelector('[data-focused=true]')?.textContent;
async function kodYaz(uzunluk: number) {
  for (let i = 0; i < uzunluk; i++) await tus('Enter');
}

it('bekleyen ekranda üst üste OK, gelen eşleşme sayısını onaylamaz', async () => {
  const onayla = vi.fn(async () => undefined);
  let gelsin!: (x: unknown) => void;
  sahte.api.baglantiKodu = async () => ({kod: 'ABCD-2345', bulut: new Uint8Array(16), katilim: () => new Promise(t => { gelsin = t; })});
  await ac('join');
  expect(metin()).toContain('ABCD-2345');
  gelsin({sayi: '123 456', onayla});
  await olsun();
  expect(metin()).toContain('123 456');
  expect(odak()).toBe('Vazgeç');
  await tus('ArrowRight');
  expect(odak()).toBe('Sayılar aynı');
  await ust(12);
  await tus('Enter', true);
  expect(onayla).not.toHaveBeenCalled();
  expect(kapandi).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1100);
  await tus('Enter');
  expect(onayla).toHaveBeenCalledOnce();
});

it('cihaz eklerken fazladan OK sayıyı onaylamaz', async () => {
  const onayla = vi.fn(async () => undefined);
  sahte.api.cihazEkle = async () => ({sayi: '123 456', onayla});
  await ac('add');
  await kodYaz(8);
  await tus('Enter');
  expect(metin()).toContain('123 456');
  await ust(12);
  expect(onayla).not.toHaveBeenCalled();
});

it('kurtarma kodu üst üste OK ya da Geri ile kapanmaz, iki ayrı onay ister', async () => {
  await ac('create');
  await tus('Enter');
  expect(metin()).toContain(KOD);
  await ust(12);
  expect(metin()).toContain(KOD);
  await vi.advanceTimersByTimeAsync(1100);
  await ust(13, 1200);
  await tus('Escape');
  await tus('Escape');
  await tus('Escape');
  expect(kapandi).not.toHaveBeenCalled();
  expect(sahte.api.koduYazdim).not.toHaveBeenCalled();
});

it('yazılmamış kod yeniden açılınca gösterilir; yazıldığı onaylanınca unutulur', async () => {
  sahte.durum = () => ({durum: 'acik', cihazlar: [], bekleyenKod: KOD});
  await ac('code');
  expect(metin()).toContain(KOD);
  await vi.advanceTimersByTimeAsync(1100);
  await tus('Enter');
  expect(metin()).toContain('Kodu yazdın mı?');
  await tus('ArrowRight');
  await tus('Enter');
  expect(sahte.api.koduYazdim).toHaveBeenCalledOnce();
  expect(kapandi).toHaveBeenCalledOnce();
});

it('kurtarma kodu telefondan istenmez, eşleme kodu istenebilir', async () => {
  await ac('recover');
  expect(metin()).not.toContain('kumanda olarak bağladıysan');
  expect(sahte.telefon).toBeDefined();
  sahte.telefon!();
  await olsun();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('telefondan');
  birak.splice(0).forEach(fn => fn());
  expect(sahte.telefon).toBeUndefined();
  await ac('add');
  expect(sahte.telefon).toBeUndefined();
});

it('kurtarma iptal edilebilir; bitince cihazları denetlemek istenir', async () => {
  let iptal: AbortSignal | undefined;
  let bitsin!: (x: boolean) => void;
  sahte.api.kurtar = (_kod: string, _ayri: boolean, sinyal: AbortSignal) => {
    iptal = sinyal;
    return new Promise(t => { bitsin = t; });
  };
  await ac('recover');
  await kodYaz(28);
  await tus('Enter');
  expect(iptal?.aborted).toBe(false);
  await tus('Escape');
  expect(iptal?.aborted).toBe(true);

  await ac('recover');
  await kodYaz(28);
  await tus('Enter');
  bitsin(true);
  await olsun();
  expect(metin()).toContain('tanımadığın');
  expect(kapandi).not.toHaveBeenCalled();
});

it('cihaz çıkarınca kurtarma kodunu yenilemek önerilir', async () => {
  await ac({ad: 'x', isim: 'Telefon', buCihaz: false});
  await tus('ArrowRight');
  await tus('Enter');
  expect(sahte.api.cihazCikar).toHaveBeenCalledWith('x');
  expect(metin()).toContain('kurtarma kodunu');
  await vi.advanceTimersByTimeAsync(1100);
  await tus('ArrowRight');
  await tus('Enter');
  expect(metin()).toContain(KOD);
});

/** Her kod istendiğinde yenisini verir; `gelsin` öteki cihazın katılmasıdır. */
function oda() {
  const o = {sayac: 0, iptaller: [] as AbortSignal[], gelsin: (_: unknown) => {}, olsun: (_: unknown) => {}};
  sahte.api.baglantiKodu = vi.fn(async (iptal: AbortSignal) => {
    o.iptaller.push(iptal);
    const kod = `ABCD-000${++o.sayac}`;
    return {kod, bulut: new Uint8Array(16), katilim: () => new Promise((t, f) => { o.gelsin = t; o.olsun = f; })};
  });
  return o;
}
/** Kendiliğinden gelen ekran durulana dek bekler. */
const durul = () => vi.advanceTimersByTimeAsync(1100);

it('ilk açılışta açılışı beklerken basılan OK hesap açmaz; Geri önce “Şimdi değil”e gider', async () => {
  const o = oda();
  await ac('welcome');
  expect(odak()).toBe('Yeni hesap aç');
  expect(metin()).toContain('ABCD-0001');
  await ust(5);
  expect(sahte.api.hesapAc).not.toHaveBeenCalled();
  await tus('Escape');
  expect(odak()).toBe('Şimdi değil');
  expect(kapandi).not.toHaveBeenCalled();
  await tus('Escape');
  expect(kapandi).toHaveBeenCalledOnce();
  expect(o.iptaller[0]!.aborted).toBe(true);
  expect(sahte.bulut).toEqual(['çiz', 'dur']);
});

it('ilk açılışta hesap tek tuşla açılır, kurtarma kodu sonraya bırakılabilir', async () => {
  const o = oda();
  await ac('welcome');
  await durul();
  await tus('Enter');
  expect(metin()).toContain(KOD);
  expect(o.iptaller[0]!.aborted).toBe(true);
  await durul();
  await tus('Enter');
  expect(metin()).toContain('Kodu yazdın mı?');
  await tus('Escape');
  expect(metin()).toContain(KOD);
  expect(odak()).toBe('Yazdım, devam et');
  await durul();
  await tus('ArrowRight');
  expect(odak()).toBe('Sonra');
  await tus('Enter');
  expect(kapandi).toHaveBeenCalledOnce();
  expect(sahte.api.koduYazdim).not.toHaveBeenCalled();
});

it('ilk açılışta kurtarma kodundan Geri soruya döner, yeni kod alınır', async () => {
  oda();
  await ac('welcome');
  await durul();
  await tus('ArrowDown');
  expect(odak()).toBe('Kurtarma kodum var');
  await tus('Enter');
  expect(metin()).toContain('Kurtarma kodunu yaz');
  expect(odak()).toBe('0');
  await tus('Escape');
  expect(kapandi).not.toHaveBeenCalled();
  expect(odak()).toBe('Yeni hesap aç');
  expect(metin()).toContain('ABCD-0002');
});

it('bulut süresi dolunca yenilenir, sunucuya ulaşılamayınca aralıklarla denenir', async () => {
  const o = oda();
  await ac('join');
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  o.olsun({kod: 'sure'});
  await olsun();
  expect(metin()).toContain('ABCD-0002');
  expect(sahte.bulut).toEqual(['çiz', 'dur', 'çiz']);
  const ver = sahte.api.baglantiKodu;
  sahte.api.baglantiKodu = vi.fn(async () => { throw new Error('ağ yok'); });
  o.olsun({kod: 'ag'});
  await olsun();
  expect(metin()).toContain('Kod şimdi alınamıyor');
  await vi.advanceTimersByTimeAsync(20_000);
  expect(sahte.api.baglantiKodu.mock.calls.length).toBeLessThan(4);
  sahte.api.baglantiKodu = ver;
  window.dispatchEvent(new Event('online'));
  await olsun();
  expect(metin()).toContain('ABCD-0003');
});

it('sayı onaylanınca kayıtların ne olacağı sorulur, bulut bilete döner ve ekran kendiliğinden kapanır', async () => {
  sahte.yerel = true;
  const onayla = vi.fn(async (_ayri: boolean) => undefined);
  const o = oda();
  await ac('welcome');
  o.gelsin({sayi: '123 456', onayla});
  await olsun();
  await durul();
  await tus('ArrowRight');
  await tus('Enter');
  expect(onayla).not.toHaveBeenCalled();
  expect(metin()).toContain('Bu TV’de izlediklerin');
  await tus('ArrowRight');
  await tus('Enter');
  expect(onayla).toHaveBeenCalledWith(true);
  expect(metin()).toContain('Hesabın bu TV’de');
  expect(sahte.bulut).toEqual(['çiz', 'tamam']);
  expect(kapandi).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2100);
  expect(kapandi).toHaveBeenCalledOnce();
});

it('öteki ekran beklenirken vazgeçilirse bağlantı iptal olur ve soruya dönülür', async () => {
  const o = oda();
  await ac('welcome');
  o.gelsin({sayi: '123 456', onayla: () => new Promise(() => undefined)});
  await olsun();
  await durul();
  await tus('ArrowRight');
  await tus('Enter');
  expect(metin()).toContain('Öteki cihazda da onayla');
  await ust(4);
  expect(o.iptaller[0]!.aborted).toBe(false);
  await tus('Escape');
  expect(o.iptaller[0]!.aborted).toBe(true);
  expect(metin()).toContain('Kaldığın yer');
});

it('sayı öteki cihazdaki gibi ikiye bölünür', async () => {
  const o = oda();
  await ac('join');
  o.gelsin({sayi: '655593', onayla: async () => undefined});
  await olsun();
  expect(document.querySelector('.account-code')?.textContent).toBe('655\u00a0593');
});

it('yeni hesap beklenirken ekran kapatılırsa hesap açma iptal edilir; kod gecikince söylenir', async () => {
  sahte.api.baglantiKodu = () => new Promise(() => undefined);
  let iptal: AbortSignal | undefined;
  sahte.api.hesapAc = (i: AbortSignal) => (iptal = i, new Promise(() => undefined));
  await ac('welcome');
  expect(metin()).toContain('Kod hazırlanıyor');
  await durul();
  await tus('Enter');
  expect(iptal?.aborted).toBe(false);
  await tus('ArrowRight');
  await tus('Enter');
  expect(kapandi).toHaveBeenCalledOnce();
  expect(iptal?.aborted).toBe(true);
});
