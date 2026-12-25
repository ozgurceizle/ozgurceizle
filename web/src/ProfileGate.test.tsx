// @vitest-environment jsdom
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import type {Root} from 'react-dom/client';
import {afterEach, beforeAll, beforeEach, expect, it, vi} from 'vitest';

const PROFILES_KEY = 'ozgurceizle.profiles.v1';
const PICKER_KEY = 'ozgurceizle.profilePicker';

vi.mock('./avatars', () => ({avatarChoices: () => [{style: 'adventurer', seed: 's'}], useAvatarUri: () => ''}));
vi.mock('./splash', () => ({hideSplash: () => {}}));

let host: HTMLElement;
let root: Root | null = null;

/** Profiller modül yüklenirken okunur: depo hazırlanır, kapı taze modüllerle çizilir. */
async function renderGate() {
  vi.resetModules();
  const {ProfileGate} = await import('./ProfileGate');
  root = createRoot(host);
  await act(async () => {
    root!.render(<ProfileGate>{() => <p>uygulama açıldı</p>}</ProfileGate>);
  });
  return host.textContent ?? '';
}

// Arayüz kütüphanesinin ilk dönüştürülmesi uzun sürer; testlerin süresine sayılmasın.
beforeAll(async () => {
  await import('./ProfileGate');
}, 60_000);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.localStorage.clear();
  window.sessionStorage.clear();
  host = document.body.appendChild(document.createElement('main'));
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  vi.unstubAllGlobals();
});

it('tek profilde "Kim izliyor?" sorulmaz, uygulama doğrudan açılır', async () => {
  const text = await renderGate();
  expect(text).toContain('uygulama açıldı');
  expect(text).not.toContain('Kim izliyor?');
});

it('tek profil PIN\'liyse seçim ekranı yerine PIN sorulur, uygulama açılmaz', async () => {
  window.localStorage.setItem(PROFILES_KEY, JSON.stringify([{id: 'main', name: 'Ben', pin: 'abc'}]));
  const text = await renderGate();
  expect(text).toContain('PIN gir');
  expect(text).toContain('Ben profili PIN ile korunuyor.');
  expect(text).not.toContain('Kim izliyor?');
  expect(text).not.toContain('uygulama açıldı');
});

it('PIN ekranında Vazgeç seçim ekranına döner; profil yine PIN\'siz açılmaz', async () => {
  window.localStorage.setItem(PROFILES_KEY, JSON.stringify([{id: 'main', name: 'Ben', pin: 'abc'}]));
  await renderGate();
  const cancel = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Vazgeç'))!;
  await act(async () => cancel.click());
  expect(host.textContent).toContain('Kim izliyor?');
  expect(host.textContent).not.toContain('uygulama açıldı');
});

it('iki profilde "Kim izliyor?" sorulur', async () => {
  window.localStorage.setItem(PROFILES_KEY, JSON.stringify([{id: 'main', name: 'Ben'}, {id: 'p2', name: 'Çağrı'}]));
  const text = await renderGate();
  expect(text).toContain('Kim izliyor?');
  expect(text).toContain('Çağrı');
  expect(text).not.toContain('uygulama açıldı');
});

it('"Profil değiştir" tek profilde de seçim ekranını açar; profil eklenebilir', async () => {
  // switchProfile'ın bıraktığı işaret (sayfa yenilenmeden önce).
  window.sessionStorage.setItem(`${PICKER_KEY}.now`, 'true');
  const text = await renderGate();
  expect(text).toContain('Kim izliyor?');
  expect(text).toContain('Profil ekle');
  expect(text).not.toContain('uygulama açıldı');
});
