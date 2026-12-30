import {act, cleanup, render} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';

const requests: Array<{query: string; answer: () => void}> = [];
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: (_: string, {path, params}: {path: string; params: {query?: string}}) => new Promise(resolve => {
    if (!path.startsWith('/search')) return resolve({});
    requests.push({query: params.query!, answer: () => resolve({results: [{id: 1, title: params.query, backdrop_path: '/b.jpg'}]})});
  }),
}));

import {useArtwork} from './artwork';
import type {MediaItem} from './api';
import {sampleItem} from './testUtils';

function Card({item}: {item: MediaItem}) {
  return <p>{useArtwork(item)?.backdrop ?? 'yok'}</p>;
}
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve)); });

afterEach(cleanup);

it('ekrandan çıkan kartın sıradaki araması atlanır, ekrandakininki yapılır', async () => {
  const gone = Array.from({length: 30}, (_, i) => sampleItem(`Geçilen ${i}`));
  const first = render(<>{gone.map(item => <Card key={item.url} item={item} />)}</>);
  await flush();
  // Sıra boşken gelenler hemen başlar, gerisi bekler.
  const started = requests.length;
  expect(started).toBeGreaterThan(0);
  expect(started).toBeLessThan(30);
  first.unmount();
  const seen = render(<Card item={sampleItem('Görünen')} />);
  for (let i = 0; i < 5; i++) {
    requests.forEach(r => r.answer());
    await flush();
  }
  expect(requests.slice(started).map(r => r.query)).toEqual(['Görünen']);
  expect(seen.container.textContent).toContain('/b.jpg');
});
