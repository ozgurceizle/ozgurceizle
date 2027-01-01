/** @jsxImportSource solid-js */
/** TV'de başka cihazdan gelen ve başka cihazda silinen profiller (V1, V2, V4). */
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

vi.mock('./App', () => ({default: () => <p>uygulama açıldı</p>}));
vi.mock('./screens/ProfileEditor', () => ({ProfileEditor: () => null}));
vi.mock('./data/avatar', () => ({avatarFor: async () => ''}));
vi.mock('../errorLog', () => ({installErrorLog: () => undefined}));
vi.mock('../splash', () => ({hideSplash: () => undefined}));
vi.mock('../remoteControl', () => ({installPhoneRemoteKeys: () => undefined}));

let p: typeof import('../profiles');
let pin = '';
const bekle = (ms = 20) => new Promise(t => setTimeout(t, ms));
const metin = () => document.body.textContent ?? '';
async function bas(ad: string) {
  const dugme = [...document.querySelectorAll('button')].find(b => b.textContent!.trim().endsWith(ad));
  expect(dugme, ad).toBeDefined();
  dugme!.click();
  await bekle();
}
async function pinGir(yazilan: string) {
  for (const hane of yazilan) await bas(hane);
  await bas('Devam');
}
async function ac(profiller: object[]) {
  localStorage.setItem('ozgurceizle.profiles.v1', JSON.stringify(profiller));
  vi.resetModules();
  p = await import('../profiles');
  await import('./boot');
  await vi.waitFor(() => expect(metin()).toContain('Kim izliyor?'), 10_000);
}

beforeEach(async () => {
  pin ||= await (await import('../profiles')).hashPin('1234');
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = '<main id="root"></main>';
});
afterEach(() => { document.body.innerHTML = ''; });

const BEN = {id: 'main', name: 'Ben'};
it("başka cihazdan gelen profil ebeveyn PIN'i girilmeden açılmaz, sonra bir daha sorulmaz", async () => {
  await ac([{...BEN, pin}, {id: 'y1', name: 'Yeni', arrived: true}]);
  await bas('Yeni');
  expect(metin()).toContain('Yeni başka bir cihazdan geldi');
  await pinGir('9999');
  expect(metin()).toContain('PIN yanlış');
  expect(metin()).not.toContain('uygulama açıldı');
  await pinGir('1234');
  await vi.waitFor(() => expect(metin()).toContain('uygulama açıldı'));
  expect(p.entryPin(p.getProfiles()[1]!)).toBeUndefined();
}, 30_000);

it("başka cihazda silinen PIN'li profil ancak PIN'le ve sorularak silinir", async () => {
  await ac([BEN, {id: 'b1', name: 'Baba', pin, deletedElsewhere: true}]);
  await bas('Baba');
  await pinGir('1234');
  expect(metin()).toContain('başka bir cihazda silindi');
  expect(p.getProfiles()).toHaveLength(2);
  await bas('Bu cihazdan da sil');
  expect(metin()).toContain('Kim izliyor?');
  expect(metin()).not.toContain('Baba');
  await bas('Profilleri yönet');
  await pinGir('1234');
  await bas('Ebeveyn PIN’ini kaldır');
  expect(p.guardian()).toBeNull();
  expect(metin()).not.toContain('Ebeveyn PIN’ini kaldır');
}, 30_000);

it('tutulan profil açılır', async () => {
  await ac([BEN, {id: 'b1', name: 'Baba', deletedElsewhere: true}]);
  await bas('Baba');
  await bas('Profili tut');
  await vi.waitFor(() => expect(metin()).toContain('uygulama açıldı'));
  expect(p.activeProfile()).toMatchObject({id: 'b1'});
  expect(p.activeProfile()!.deletedElsewhere).toBeUndefined();
}, 30_000);
