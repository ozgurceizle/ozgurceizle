/** @jsxImportSource solid-js */
import {render} from 'solid-js/web';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

const k = vi.hoisted(() => ({
  durum: 'eslesmemis', kayit: null as object | null, cikarildi: false, kopru: {ip: '127.0.0.1', ad: 'Telefon'} as object | null,
  basla: null as unknown as ReturnType<typeof vi.fn>, bitir: null as unknown as ReturnType<typeof vi.fn>, tara: null as unknown as ReturnType<typeof vi.fn>,
}));
vi.mock('../../kopruModu', async asil => ({...await asil<object>(), kopruModu: () => true, kopruyleCalisir: () => true}));
vi.mock('../../evKoprusu', async asil => ({...await asil<object>(),
  kopruDurumu: () => k.durum, kopruKaydi: () => k.kayit, baskasiCikardi: () => k.cikarildi, sayfaKoprusu: async () => k.kopru,
  esleBasla: (...a: unknown[]) => k.basla(...a), esleBitir: (...a: unknown[]) => k.bitir(...a), esleIptal: () => undefined, tara: (...a: unknown[]) => k.tara(...a),
}));
const {installRemote, focused, popScreen} = await import('../core/focus');
const {KopruHatasi} = await import('../../evKoprusu');
const {Kopru} = await import('./Kopru');

let birak: () => void;
let kumanda: () => void;
let kok: HTMLElement;
const ac = () => { birak = render(() => <Kopru/>, kok); };
const bas = (key: string) => { window.dispatchEvent(new KeyboardEvent('keydown', {key, cancelable: true, keyCode: /^\d$/.test(key) ? 48 + Number(key) : 0})); };

beforeEach(() => {
  Object.assign(k, {durum: 'eslesmemis', kayit: null, cikarildi: false, kopru: {ip: '127.0.0.1', ad: 'Telefon'}, tara: vi.fn(), bitir: vi.fn(async () => undefined),
    basla: vi.fn(async () => ({istek: 'i1', hane: 6, sureSn: 120, kalanDeneme: 5}))});
  kok = document.body.appendChild(document.createElement('main'));
  kumanda = installRemote();
});
afterEach(() => {
  birak();
  kumanda();
  kok.remove();
  while (focused().screen) popScreen();
});

it('köprünün sayfası adres sormadan kod ekranını açar; kod rakamlarla girilir', async () => {
  ac();
  await vi.waitFor(() => expect(kok.textContent).toContain('Telefonunda görünen kodu yaz'));
  expect(k.basla.mock.calls[0]![0]).toBe('127.0.0.1');
  expect(k.tara).not.toHaveBeenCalled();
  for (const n of '123456') bas(n);
  await vi.waitFor(() => expect(k.bitir).toHaveBeenCalled());
  expect(k.bitir.mock.calls[0]!.slice(1)).toEqual(['i1', '123456']);
});
it('eşleme kapalıysa bir kez dener, ne yapılacağını söyler, Bağlan yeniden dener', async () => {
  k.basla.mockRejectedValueOnce(new KopruHatasi('esleme_kapali', ''));
  ac();
  await vi.waitFor(() => expect(kok.querySelector('[role=alert]')?.textContent).toContain('Ayarlar >'));
  expect(kok.textContent).not.toContain('Adresi elle yaz');
  expect(k.basla).toHaveBeenCalledOnce();
  expect(focused()).toMatchObject({row: 'dugme', index: 0});
  bas('Enter');
  await vi.waitFor(() => expect(kok.textContent).toContain('görünen kodu yaz'));
});
it('öteki cihazdan kaldırılan bağlantı kendiliğinden başlamaz', async () => {
  Object.assign(k, {durum: 'kopuk', kayit: {ip: '127.0.0.1', ad: 'Telefon'}});
  ac();
  expect(kok.textContent).toContain('Telefonuna ulaşılamıyor');
  expect(kok.textContent).not.toContain('Başka cihaza bağlan');
  birak();
  Object.assign(k, {durum: 'bagli'});
  ac();
  expect(kok.textContent).toBe('');
  expect(k.basla).not.toHaveBeenCalled();
});
