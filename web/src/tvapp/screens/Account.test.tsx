/** @jsxImportSource solid-js */
import {createSignal} from 'solid-js';
import {render} from 'solid-js/web';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

import type {EsitlemeDurumu} from '../../esitle/esitleme';
import {installRemote} from '../core/focus';
import type {AccountTask} from './Account';

const KOD = 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG';
const sahte = vi.hoisted(() => ({api: {} as Record<string, any>, durum: (() => undefined) as () => unknown, telefon: undefined as undefined | (() => void)}));
vi.mock('../../esitle/kopru', () => ({yerelVeriVar: () => false}));
vi.mock('../data/account', () => ({sync: () => sahte.api, account: () => sahte.durum()}));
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
  vi.useFakeTimers();
  const [durum, yaz] = createSignal<Partial<EsitlemeDurumu>>({durum: 'acik', cihazlar: []});
  sahte.durum = durum;
  sahte.api = {
    hataMetni: () => 'Hata',
    hesapAc: vi.fn(async () => (yaz({...durum(), bekleyenKod: KOD}), KOD)),
    yeniKurtarmaKodu: vi.fn(async () => KOD),
    koduYazdim: vi.fn(async () => undefined),
    cihazCikar: vi.fn(async () => undefined),
  };
});
afterEach(() => {
  birak.splice(0).forEach(fn => fn());
  document.body.innerHTML = '';
  vi.useRealTimers();
});

const olsun = () => vi.advanceTimersByTimeAsync(0);
async function ac(task: AccountTask) {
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
  sahte.api.baglantiKodu = async () => ({kod: 'ABCD-2345', karekod: 'x', katilim: () => new Promise(t => { gelsin = t; })});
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
