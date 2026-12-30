import {act, createElement} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach, expect, it, vi} from 'vitest';
import {api, type EpisodeItem, type MediaItem, type StreamResult} from './api';
import {clearStreamPrefetch} from './streamPrefetch';
import {useOzgurceizle, type Ozgurceizle} from './useOzgurceizle';

vi.mock('@astryxdesign/core/Toast', () => ({useToast: () => vi.fn()}));

afterEach(() => {
  clearStreamPrefetch();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const episode = (n: number): EpisodeItem => ({title: '', url: `bolum-${n}`, season: 1, episode: n});
const show: MediaItem = {
  title: 'Dizi', url: 'dizi', episodes: [episode(1), episode(2), episode(3)], providerId: 'test',
  providerName: 'Test', mediaType: 'series', alternateMatches: [], poster: '',
};
const streamOf = (url: string): StreamResult => {
  const variant = {label: 'Kaynak', streamUrl: `https://yayin.test/${url}.m3u8`, referer: '', quality: '', isHls: true, subtitles: []};
  return {...variant, sources: [variant]};
};

async function mount(run: (state: () => Ozgurceizle, resolve: (n: number) => Promise<void>, asked: () => number) => Promise<void>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(api, 'popular').mockReturnValue(new Promise(() => {}));
  vi.spyOn(api, 'providers').mockResolvedValue([]);
  const waiting = new Map<string, (stream: StreamResult) => void>();
  const extract = vi.spyOn(api, 'episodeStream').mockImplementation((_show, ep) =>
    new Promise(resolve => { waiting.set(ep.url, resolve); }));
  let state!: Ozgurceizle;
  function Probe() {
    state = useOzgurceizle();
    return null;
  }
  const root = createRoot(document.createElement('section'));
  try {
    await act(async () => root.render(createElement(Probe)));
    await run(() => state, n => act(async () => waiting.get(`bolum-${n}`)!(streamOf(`bolum-${n}`))), () => extract.mock.calls.length);
  } finally {
    await act(async () => root.unmount());
  }
}

it('sıradaki bölüm çözülürken kapatılan oynatıcı yeniden açılmaz', () => mount(async (state, resolve) => {
  await act(async () => { void state().playEpisode(show, episode(1), true); });
  await resolve(1);
  expect(state().player?.episode?.url).toBe('bolum-1');
  await act(async () => { void state().playEpisode(show, episode(2), true); });
  expect(state().loadingEpisodeUrl).toBe('bolum-2');
  await act(async () => state().setPlayer(null));
  expect(state().loadingEpisodeUrl).toBeNull();
  await resolve(2);
  expect(state().player).toBeNull();
  // Aynı bölüm yeniden açılabilir (bekleyen istek anahtarı takılı kalmadı).
  await act(async () => { void state().playEpisode(show, episode(2), true); });
  expect(state().player?.episode?.url).toBe('bolum-2');
}));

it('hızlı bölüm değişiminde son seçilen kazanır, çift basış akışı bir kez çözer', () => mount(async (state, resolve, asked) => {
  await act(async () => {
    void state().playEpisode(show, episode(1), true);
    void state().playEpisode(show, episode(1), true);
  });
  expect(asked()).toBe(1);
  await act(async () => { void state().playEpisode(show, episode(3), true); });
  await resolve(3);
  await resolve(1);
  expect(state().player?.episode?.url).toBe('bolum-3');
}));
