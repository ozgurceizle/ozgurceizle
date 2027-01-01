/** @jsxImportSource solid-js */
import {render} from 'solid-js/web';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import type {MediaItem} from '../../api';
import {focused, popScreen} from '../core/focus';
import {Detail} from './Detail';
import {Explore} from './Explore';

const kanal = (id: string, group: string) => ({id, name: id, group, url: 'https://yayin.example/' + id, logo: '', quality: ''});
// Derlemedeki gibi (vite.config.ts): TV arayüzünde React yoktur.
vi.mock('react', () => import('../data/snapshot'));
vi.mock('../../api', async asil => {
  const gercek = await asil<typeof import('../../api')>();
  return {...gercek, api: {...gercek.api,
    search: async (q: string) => [{title: 'Bulunan ' + q, url: 'https://site.example/b', poster: '', mediaType: 'movie', providerId: 'x', providerName: 'X', episodes: [], alternateMatches: []}],
    liveChannels: async () => [kanal('bir', 'Haber'), kanal('iki', 'Spor')],
    details: async (item: MediaItem) => ({...item, episodes: [1, 2, 3].map(n => ({title: 'B' + n, url: 'https://site.example/' + n, season: n > 2 ? 2 : 1, episode: n}))}),
  }};
});
vi.mock('../../artwork', async asil => ({...await asil<object>(), resolveTmdbRef: async () => null, resolveArtwork: async () => null}));
vi.mock('../Player', () => ({Player: (props: {request: {channel?: {name: string}}}) => <p>{'Oynuyor ' + props.request.channel?.name}</p>}));

let birak: () => void;
let kok: HTMLElement;
const kur = (ui: () => unknown) => { birak = render(ui as never, kok); };
const dugme = (yazi: string) => {
  const d = Array.from(kok.querySelectorAll('button')).find(b => (b.getAttribute('aria-label') ?? b.textContent)!.includes(yazi));
  if (!d) throw new Error(yazi + ' yok: ' + kok.textContent);
  return d;
};
const bas = (yazi: string) => dugme(yazi).click();

beforeEach(() => {
  localStorage.clear();
  kok = document.body.appendChild(document.createElement('main'));
});
afterEach(() => {
  birak();
  kok.remove();
  while (focused().screen) popScreen();
});

it('aramada tuşlar ve sonuç kartı tıklamayla seçilir', async () => {
  kur(() => <Explore page="Arama" openNav={() => true} exit={() => true}/>);
  bas('A');
  bas('Ş');
  bas('Sil');
  expect(kok.querySelector('.tv-query')!.textContent).toBe('A');
  await vi.waitFor(() => dugme('Bulunan'), {timeout: 5_000});
  bas('Bulunan');
  await vi.waitFor(() => expect(focused().screen).toBe('detail'));
});

it('canlı yayında grup ve kanal tıklamayla seçilir', async () => {
  kur(() => <Explore page="Canlı TV" openNav={() => true} exit={() => true}/>);
  await vi.waitFor(() => dugme('Spor'));
  bas('Spor');
  expect(kok.querySelector('h2')!.textContent).toContain('Spor');
  bas('Haber');
  bas('bir');
  expect(kok.textContent).toContain('Oynuyor bir');
});

it('ayrıntıda oynat, sezon ve bölüm tıklamayla seçilir; tıklama alttaki sayfaya geçmez', async () => {
  const play = vi.fn();
  const alt = vi.fn();
  const dizi = {title: 'Dizi', url: 'https://site.example/d', poster: '', mediaType: 'series', providerId: 'x', providerName: 'X', episodes: [], alternateMatches: []} as unknown as MediaItem;
  kur(() => <section onClick={alt}><Detail item={dizi} play={play} open={vi.fn()} close={vi.fn()}/></section>);
  await vi.waitFor(() => dugme('2. Sezon'));
  bas('Oynat');
  expect(play.mock.calls[0]![0].episode.episode).toBe(1);
  bas('2. Sezon');
  await vi.waitFor(() => dugme('3. B3'));
  bas('3. B3');
  expect(play.mock.calls[1]![0].episode.episode).toBe(3);
  expect(alt).not.toHaveBeenCalled();
});
