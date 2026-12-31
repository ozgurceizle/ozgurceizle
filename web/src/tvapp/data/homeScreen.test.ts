import {beforeEach, describe, expect, it, vi} from 'vitest';

const art = vi.hoisted(() => ({value: null as null | {backdrop: string | null; poster: string | null}}));
vi.mock('../../artwork', async load => ({...(await load<object>()), resolveArtwork: async () => art.value}));
vi.mock('./catalog', () => ({visible: (items: {title: string}[]) => items.filter(i => i.title !== 'Yasaklı')}));

const film = (title: string) => ({title, url: 'https://ornek.test/' + title, poster: 'http://127.0.0.1:5000/image?k=ab&u=x',
  mediaType: 'movie', episodes: [], alternateMatches: [], providerId: 'p', providerName: 'P'}) as never;

async function start(pin?: string) {
  vi.resetModules();
  localStorage.setItem('ozgurceizle.profiles.v1', '');
  const profiles = await import('../../profiles');
  profiles.selectProfile('main');
  if (pin) profiles.updateProfile('main', {pin});
  const sync = vi.fn();
  const take = vi.fn(() => '');
  Object.assign(window, {OzgurceizleHome: {sync, take}});
  return {profiles, sync, take, history: await import('../../history'), home: await import('./homeScreen'), link: await import('./homeLink')};
}

describe('Android TV ana ekranı', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); art.value = null; vi.useFakeTimers(); });

  it('yarım kalanı yazar, biteni ve gizli olanı yazmaz', async () => {
    const {history, home, sync} = await start();
    art.value = {backdrop: 'https://image.tmdb.org/a.jpg', poster: null};
    history.recordProgress(film('Yarım'), null, 600, 6000);
    history.recordProgress(film('Biten'), null, 5900, 6000);
    history.recordProgress(film('Yasaklı'), null, 600, 6000);
    const stop = home.watchHomeScreen();
    await vi.advanceTimersByTimeAsync(2000);
    const list = JSON.parse(sync.mock.calls.at(-1)![0]);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({title: 'Yarım', position: 600_000, duration: 6_000_000, next: false, tall: false,
      image: 'https://image.tmdb.org/a.jpg'});
    history.forgetEntry(history.historyEntries().find(e => e.item.title === 'Yarım')!.key);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sync.mock.calls.at(-1)![0]).toBe('[]');
    stop();
  });

  it('yerel vekil adresini dışarı vermez', async () => {
    const {history, home, sync} = await start();
    history.recordProgress(film('Yarım'), null, 600, 6000);
    const stop = home.watchHomeScreen();
    await vi.advanceTimersByTimeAsync(2000);
    expect(sync.mock.calls.at(-1)![0]).not.toContain('127.0.0.1');
    stop();
  });

  it("PIN'li profilin izlediklerini göstermez, PIN sonradan konursa kaldırır", async () => {
    const {history, home, link, profiles, sync} = await start();
    history.recordProgress(film('Yarım'), null, 600, 6000);
    const stop = home.watchHomeScreen();
    await vi.advanceTimersByTimeAsync(2000);
    stop();
    sync.mockClear();
    link.hideLockedProfile();
    expect(sync).not.toHaveBeenCalled();
    profiles.updateProfile('main', {pin: 'x'});
    link.hideLockedProfile();
    expect(sync).toHaveBeenCalledWith('[]');
    link.publish('main', '[1]');
    expect(sync).toHaveBeenLastCalledWith('[]');
  });

  it('bağlantıyı bir kez, açabilene verir', async () => {
    const {link, take} = await start();
    take.mockReturnValueOnce(link.linkOf('main', 'movie|çok & güzel'));
    const picker = vi.fn(() => false);
    link.onHomeLink(picker)();
    const app = vi.fn(() => true);
    link.onHomeLink(app)();
    expect(app).toHaveBeenCalledWith({profile: 'main', key: 'movie|çok & güzel'});
    const later = vi.fn(() => true);
    link.onHomeLink(later)();
    expect(later).not.toHaveBeenCalled();
  });

  it("hesaba ayrı profil olarak bağlanınca PIN'li profilin izledikleri açığa çıkmaz", async () => {
    const {history, home, profiles, sync} = await start('x');
    history.recordProgress(film('Gizli'), null, 600, 6000);
    const stop = home.watchHomeScreen();
    await vi.advanceTimersByTimeAsync(2000);
    profiles.splitMainProfile('Ben');
    history.recordProgress(film('Gizli'), null, 700, 6000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sync).toHaveBeenCalled();
    expect(sync.mock.calls.every(([json]) => json === '[]')).toBe(true);
    stop();
  });
});
