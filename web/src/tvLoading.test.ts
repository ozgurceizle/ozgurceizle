import {act, createElement} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach, expect, it, vi} from 'vitest';
import {api, type MediaItem} from './api';
import {backgroundTurn, deferBackgroundWork, setBackgroundPaused} from './background';
import {saveCatalog} from './catalogCache';
import {useOzgurceizle, type Ozgurceizle} from './useOzgurceizle';

vi.mock('@astryxdesign/core/Toast', () => ({useToast: () => vi.fn()}));

afterEach(() => {
  setBackgroundPaused(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('kumanda ve oynatma bitene kadar yeni tarama başlatmaz', async () => {
  vi.useFakeTimers();
  const start = vi.fn();
  deferBackgroundWork();
  const work = backgroundTurn().then(start);
  await vi.advanceTimersByTimeAsync(900);
  deferBackgroundWork();
  await vi.advanceTimersByTimeAsync(1000);
  expect(start).not.toHaveBeenCalled();
  setBackgroundPaused(true);
  await vi.advanceTimersByTimeAsync(2500);
  expect(start).not.toHaveBeenCalled();
  setBackgroundPaused(false);
  await vi.advanceTimersByTimeAsync(2000);
  await work;
  expect(start).toHaveBeenCalledOnce();
});

it('TV önbellekle açılır, aramadan çıkınca geç sonuçlar kataloğu bozmaz', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const movie = (title: string): MediaItem => ({
    title, url: title, episodes: [], providerId: 'test', providerName: 'Test',
    mediaType: 'movie', alternateMatches: [], poster: '',
  });
  saveCatalog([movie('Eski')]);
  let catalog!: (items: MediaItem[]) => void;
  let search!: (items: MediaItem[]) => void;
  vi.spyOn(api, 'popular').mockReturnValue(new Promise(resolve => { catalog = resolve; }));
  vi.spyOn(api, 'search').mockReturnValue(new Promise(resolve => { search = resolve; }));
  vi.spyOn(api, 'providers').mockResolvedValue([]);
  let state!: Ozgurceizle;
  function Probe() {
    state = useOzgurceizle(true);
    return null;
  }
  const root = createRoot(document.createElement('section'));
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(state.catalog[0].title).toBe('Eski');
    await act(async () => { void state.runSearch('Film'); });
    await act(async () => catalog([movie('Yeni')]));
    expect(state.catalog[0].title).toBe('Yeni');
    expect(state.isLoading).toBe(false);
    expect(state.isSearching).toBe(true);
    await act(async () => state.clearSearch());
    await act(async () => search([movie('Film')]));
    expect(state.results).toEqual([]);
    expect(state.isSearching).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});
