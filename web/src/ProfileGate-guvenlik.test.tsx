// @vitest-environment jsdom
/** Ebeveyn PIN'li cihazda başka cihazdan gelen ve başka cihazda silinen profiller (V1, V2, V4). */
import {fireEvent, waitFor} from '@testing-library/dom';
import {act} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeAll, beforeEach, expect, it, vi} from 'vitest';

vi.mock('./avatars', () => ({avatarChoices: () => [{style: 'adventurer', seed: 's'}], useAvatarUri: () => ''}));
vi.mock('./splash', () => ({hideSplash: () => {}}));

const PROFILLER = 'ozgurceizle.profiles.v1';
let host: HTMLElement;
let root: Root | null = null;
let p: typeof import('./profiles');
let pin = '';

async function ac(profiller: object[]) {
  localStorage.setItem(PROFILLER, JSON.stringify(profiller));
  vi.resetModules();
  p = await import('./profiles');
  const {ProfileGate} = await import('./ProfileGate');
  root = createRoot(host);
  await act(async () => root!.render(<ProfileGate>{() => <p>uygulama açıldı</p>}</ProfileGate>));
}
const metin = () => host.textContent ?? '';
const dugme = (ad: string) => [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent ?? '').includes(ad))!;
const bas = (ad: string) => act(async () => dugme(ad).click());
async function pinGir(yazilan: string) {
  const giris = host.querySelector('input')!;
  await act(async () => void fireEvent.change(giris, {target: {value: yazilan}}));
  await bas('Devam');
  await act(async () => void await new Promise(t => setTimeout(t, 20)));
}

beforeAll(async () => {
  const {hashPin} = await import('./profiles');
  pin = await hashPin('1234');
  await import('./ProfileGate');
}, 60_000);
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  sessionStorage.clear();
  host = document.body.appendChild(document.createElement('main'));
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  vi.unstubAllGlobals();
});

const BEN = {id: 'main', name: 'Ben'};
it("başka cihazdan gelen profil ebeveyn PIN'i girilmeden açılmaz, sonra bir daha sorulmaz", async () => {
  await ac([{...BEN, pin}, {id: 'y1', name: 'Yeni', arrived: true}]);
  await bas('Yeni olarak izle');
  expect(metin()).toContain('Yeni başka bir cihazdan geldi');
  await pinGir('9999');
  expect(metin()).toContain('PIN yanlış');
  expect(metin()).not.toContain('uygulama açıldı');
  await pinGir('1234');
  await waitFor(() => expect(metin()).toContain('uygulama açıldı'));
  expect(p.entryPin(p.getProfiles()[1]!)).toBeUndefined();
});

it("başka cihazda silinen PIN'li profil ancak PIN'le ve sorularak silinir", async () => {
  await ac([BEN, {id: 'b1', name: 'Baba', pin, deletedElsewhere: true}]);
  await bas('Baba olarak izle');
  await pinGir('1234');
  await waitFor(() => expect(metin()).toContain('başka bir cihazda silindi'));
  expect(metin()).not.toContain('uygulama açıldı');
  expect(p.getProfiles()).toHaveLength(2);
  await bas('Bu cihazdan da sil');
  expect(metin()).toContain('Kim izliyor?');
  expect(p.getProfiles()).toHaveLength(1);
  // Koruma profille gitmez; yönetirken istenirse kaldırılır.
  await bas('Profilleri yönet');
  expect(metin()).toContain('PIN gir');
  await pinGir('1234');
  await waitFor(() => expect(metin()).toContain('Ebeveyn PIN’ini kaldır'));
  await bas('Ebeveyn PIN’ini kaldır');
  expect(p.guardian()).toBeNull();
  expect(metin()).not.toContain('Ebeveyn PIN’ini kaldır');
});

it('tutulan profil açılır', async () => {
  await ac([BEN, {id: 'b1', name: 'Baba', deletedElsewhere: true}]);
  await bas('Baba olarak izle');
  await bas('Profili tut');
  expect(metin()).toContain('uygulama açıldı');
  expect(p.activeProfile()).toMatchObject({id: 'b1'});
  expect(p.activeProfile()!.deletedElsewhere).toBeUndefined();
});
