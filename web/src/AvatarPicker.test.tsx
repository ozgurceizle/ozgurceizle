// @vitest-environment jsdom
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import type {Root} from 'react-dom/client';
import {afterEach, beforeAll, beforeEach, expect, it, vi} from 'vitest';

import {decodeTitleAvatar} from './titleAvatar';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({invoke}));

const PROFILES_KEY = 'ozgurceizle.profiles.v1';

const actor = (n: string, character: string) => ({name: `Oyuncu ${n}`, character, profile_path: `/${n}.jpg`});
/** TVmaze: "Polisiye"nin karakterleri. */
const CAST = ['Müfettiş', 'Komiser', 'Savcı', 'Muhbir'].map((name, i) => ({
  self: false,
  person: {name: `Oyuncu ${i}`},
  character: {name, image: {medium: `https://static.tvmaze.com/uploads/images/medium_portrait/9/${i}.jpg`}},
}));
const ANIME = {
  id: 21, format: 'TV', isAdult: false, genres: ['Action'], synonyms: [], startDate: {year: 1999},
  title: {english: 'Korsanlar', romaji: 'Kaizoku', native: '海賊'},
  characters: {nodes: ['Kaptan', 'Kılıççı', 'Aşçı', 'Doktor'].map((full, i) => ({name: {full}, image: {large: `https://s4.anilist.co/x/large/b${i}-k.png`}}))},
};
const DETAILS: Record<string, unknown> = {
  '/tv/1': {
    genres: [{id: 80}],
    content_ratings: {results: [{iso_3166_1: 'TR', rating: '18+'}]},
    external_ids: {imdb_id: 'tt1'},
    credits: {cast: []},
  },
  '/movie/2': {
    genres: [{id: 10751}],
    release_dates: {results: [{iso_3166_1: 'TR', release_dates: [{certification: 'Genel İzleyici'}]}]},
    credits: {cast: [actor('b1', 'Tavşan (voice)'), actor('b2', 'Tilki'), {name: 'Fotoğrafsız', character: 'X', profile_path: null}, actor('b5', 'Self'), actor('b3', 'Ayı'), actor('b4', 'Kurt')]},
  },
  // Yeterli resmi yok.
  '/movie/3': {genres: [{id: 10751}], credits: {cast: [actor('c1', 'Tek')]}},
};
const POLICE = {id: 1, media_type: 'tv', name: 'Polisiye', vote_count: 99, genre_ids: [80]};
const CARTOON = {id: 2, media_type: 'movie', title: 'Aile Filmi', vote_count: 99, genre_ids: [10751]};
const SPARSE = {id: 3, media_type: 'movie', title: 'Resimsiz', genre_ids: [10751]};
const ADULT = {id: 4, media_type: 'movie', title: 'Yetişkin', adult: true};

let host: HTMLElement;
let root: Root | null = null;
let isOffline = false;

beforeAll(async () => {
  await import('./ProfileGate');
  await import('./AvatarPicker');
}, 60_000);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom'da olmayanlar.
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (isOffline) throw new Error('bağlantı yok');
    const reply = (body: unknown, status = 200) => ({ok: status < 400, status, json: async () => body});
    if (url.includes('anilist')) return reply({data: {popular: {media: [ANIME]}}});
    if (url.endsWith('imdb=tt1')) return reply({id: 5});
    return url.endsWith('/shows/5/cast') ? reply(CAST) : reply(null, 404);
  }));
  vi.stubGlobal('Image', class {
    naturalWidth = 210;
    naturalHeight = 295;
    onload?: () => void;
    set src(_: string) { queueMicrotask(() => this.onload?.()); }
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.sessionStorage.setItem('ozgurceizle.profilePicker.now', 'true');
  isOffline = false;
  invoke.mockReset();
  invoke.mockImplementation(async (_: string, {path}: {path: string}) => {
    if (isOffline) throw new Error('bağlantı yok');
    if (path in DETAILS) return DETAILS[path];
    if (path === '/search/multi') return {results: [POLICE, CARTOON, {id: 9, media_type: 'person', name: 'Kişi'}]};
    return {results: path.startsWith('/search') || path.endsWith('/week') ? [] : path.endsWith('/tv/week') || path === '/discover/tv' ? [POLICE] : [CARTOON, SPARSE, ADULT]};
  });
  host = document.body.appendChild(document.createElement('main'));
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  vi.unstubAllGlobals();
});

const button = (label: string) =>
  [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent ?? '').includes(label));
const click = (label: string) => act(async () => button(label)!.click());
const headings = () => [...document.querySelectorAll('dialog h2')].map(h => h.textContent);
const saved = () => JSON.parse(window.localStorage.getItem(PROFILES_KEY)!)[0];

/** Profil düzenleme ekranından seçiciyi açar. */
async function openPicker(profile: object = {}) {
  window.localStorage.setItem(PROFILES_KEY, JSON.stringify([{id: 'main', name: 'Ben', avatarStyle: 'adventurer', avatarSeed: 's', ...profile}]));
  vi.resetModules();
  const {ProfileGate} = await import('./ProfileGate');
  root = createRoot(host);
  await act(async () => root!.render(<ProfileGate>{() => null}</ProfileGate>));
  await click('Profilleri yönet');
  await click('Ben profilini düzenle');
  await click('Profil resmini değiştir');
  await settle(() => expect(headings()).toContain('Klasik'));
}
/** Bekleyen istek ve zamanlayıcılar bitene kadar dener (act, çizimi ancak çıkarken yapar). */
async function settle(check: () => void) {
  for (let i = 0; ; i++) {
    await act(async () => void (await new Promise(resolve => setTimeout(resolve, 50))));
    try {
      return check();
    } catch (error) {
      if (i > 100) throw error;
    }
  }
}

it('karakter satırlarını çizer; seçim onaylanınca profile kaydedilir', async () => {
  await openPicker();
  await settle(() => expect(headings()).toEqual(['Klasik', 'Polisiye', 'Korsanlar', 'Aile Filmi']));
  expect(button('Müfettiş, Polisiye')).toBeTruthy();
  expect(button('Kaptan, Korsanlar')).toBeTruthy();
  expect(button('Tavşan, Aile Filmi')).toBeTruthy();
  // "Self" karakter değildir; oyuncu adı yazılmaz.
  expect(button('Self')).toBeFalsy();
  expect(document.body.textContent).not.toContain('Oyuncu');
  expect(invoke.mock.calls.some(([, args]) => 'include_adult' in args.params)).toBe(false);

  // Vazgeçince seçici açık kalır, resim değişmez.
  await click('Kaptan, Korsanlar');
  expect(document.querySelectorAll('dialog')).toHaveLength(2);
  expect(document.body.textContent).toContain('Şimdiki');
  await click('Şimdi değil');
  expect(document.querySelectorAll('dialog')).toHaveLength(1);

  await click('Kaptan, Korsanlar');
  await click('Evet, değiştir');
  expect(document.querySelector('dialog')).toBeNull();
  await click('Kaydet');
  expect(saved().avatarStyle).toBe('title');
  expect(decodeTitleAvatar(saved().avatarSeed)).toEqual({path: 'al:b0-k.png', title: 'Korsanlar', character: 'Kaptan', person: ''});
  expect(saved().recentAvatars).toEqual([{style: 'adventurer', seed: 's'}]);
}, 30_000);

it('ikinci açılışta satırlar istek atmadan gelir, eski resim son kullanılanlardadır', async () => {
  await openPicker();
  await settle(() => expect(headings()).toHaveLength(4));
  const stored = window.localStorage.getItem('ozgurceizle.avatarRows.v1')!;
  await settle(() => expect(JSON.parse(window.localStorage.getItem('ozgurceizle.avatarRows.v1')!)[0].rest).toEqual([]));
  expect(stored).toContain('Korsanlar');
  act(() => root?.unmount());
  window.sessionStorage.setItem('ozgurceizle.profilePicker.now', 'true');
  isOffline = true;
  invoke.mockClear();
  await openPicker({recentAvatars: [{style: 'title', seed: '["tvm:9/1.jpg","Polisiye","Komiser",""]'}]});
  expect(headings()).toEqual(['Klasik', 'Son kullanılanlar', 'Polisiye', 'Korsanlar', 'Aile Filmi']);
  expect(invoke).not.toHaveBeenCalled();
}, 30_000);

it('çocuk profilinde yaş sınırını aşan yapım listede ve aramada görünmez', async () => {
  await openPicker({maxAge: 7});
  await settle(() => expect(headings()).toEqual(['Klasik', 'Aile Filmi']));
  expect(invoke.mock.calls.some(([, args]) => args.path.startsWith('/trending'))).toBe(false);
  const input = document.querySelector<HTMLInputElement>('dialog input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'poli');
    input.dispatchEvent(new Event('input', {bubbles: true}));
  });
  await settle(() => expect(headings()).toEqual(['Aile Filmi']));
}, 30_000);

it('bağlantı yokken çizimler kalır, yeniden denenebilir', async () => {
  isOffline = true;
  await openPicker();
  await settle(() => expect(button('Yeniden dene')).toBeTruthy());
  expect(document.querySelectorAll('[data-avatar-tile]').length).toBeGreaterThanOrEqual(12);
  isOffline = false;
  await click('Yeniden dene');
  await settle(() => expect(headings()).toContain('Polisiye'));
}, 30_000);

it('ok tuşları satır içinde ve satırlar arasında gezer', async () => {
  await openPicker();
  await settle(() => expect(headings()).toContain('Aile Filmi'));
  const press = (key: string) =>
    act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true})));
  const focused = () => document.activeElement?.getAttribute('aria-label');
  await act(async () => button('Müfettiş, Polisiye')!.focus());
  await press('ArrowRight');
  expect(focused()).toBe('Komiser, Polisiye');
  await press('End');
  expect(focused()).toBe('Muhbir, Polisiye');
  await press('ArrowRight');
  expect(focused()).toBe('Muhbir, Polisiye');
  await press('ArrowDown');
  expect(focused()).toContain('Korsanlar');
  await press('ArrowUp');
  expect(focused()).toContain('Polisiye');
}, 30_000);
