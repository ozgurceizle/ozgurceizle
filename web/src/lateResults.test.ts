import {expect, it} from 'vitest';
import type {MediaItem} from './api';
import {mergeResults} from './lateResults';

const item = (title: string) => ({title, url: `https://x/${title}`, alternateMatches: [], episodes: []}) as unknown as MediaItem;
const titles = (items: MediaItem[]) => items.map(i => i.title);
const shown = [item('Young'), item('Your Honor')];

it('geç gelen tam eşleşmeyi öne alır', () => {
  expect(titles(mergeResults(shown, [item('You'), ...shown], 'you'))).toEqual(['You', 'Young', 'Your Honor']);
});

it('sonuçlarda gezinirken sırayı bozmadan sona ekler', () => {
  expect(titles(mergeResults(shown, [item('You'), ...shown], 'you', true))).toEqual(['Young', 'Your Honor', 'You']);
  expect(titles(mergeResults([item('You'), ...shown], [item('You'), item('You and Me')], 'you'))).toEqual(['You', 'Young', 'Your Honor', 'You and Me']);
});

it('yeni bir şey yoksa aynı listeyi döndürür', () => {
  expect(mergeResults(shown, [...shown].reverse(), 'you')).toBe(shown);
});
