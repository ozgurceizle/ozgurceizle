import {describe, expect, it} from 'vitest';

import {fold, ratingOf, seededShuffle, yearOf} from './robot';
import {sampleItem} from './testUtils';

describe('fold', () => {
  it('Türkçe harfleri ASCII karşılıklarına indirir', () => {
    expect(fold('ÇĞİÖŞÜ çğıöşü')).toBe('cgiosu cgiosu');
    expect(fold('Işıl IŞIK')).toBe('isil isik');
    expect(fold('İstanbul')).toBe(fold('istanbul'));
  });

  it('diğer karakterlere dokunmaz', () => {
    expect(fold('')).toBe('');
    expect(fold('Abc 123 - éx')).toBe('abc 123 - éx');
  });
});

describe('ratingOf', () => {
  it('nokta ve virgüllü puanları okur', () => {
    expect(ratingOf(sampleItem('a', {rating: '7.8'}))).toBe(7.8);
    expect(ratingOf(sampleItem('a', {rating: '8,5'}))).toBe(8.5);
    expect(ratingOf(sampleItem('a', {rating: '10'}))).toBe(10);
  });

  it('boş, geçersiz ya da 10 üstü puan 0 sayılır', () => {
    expect(ratingOf(sampleItem('a', {rating: null}))).toBe(0);
    expect(ratingOf(sampleItem('a', {rating: ''}))).toBe(0);
    expect(ratingOf(sampleItem('a', {rating: 'yok'}))).toBe(0);
    expect(ratingOf(sampleItem('a', {rating: '85'}))).toBe(0);
  });
});

describe('yearOf', () => {
  it('yılı sayı olarak okur', () => {
    expect(yearOf(sampleItem('a', {year: '2014'}))).toBe(2014);
    expect(yearOf(sampleItem('a', {year: '2014-2019'}))).toBe(2014);
  });

  it('yıl yoksa 0', () => {
    expect(yearOf(sampleItem('a', {year: null}))).toBe(0);
    expect(yearOf(sampleItem('a', {year: 'bilinmiyor'}))).toBe(0);
  });
});

describe('seededShuffle', () => {
  const list = Array.from({length: 20}, (_, i) => i);

  it('aynı tohumla hep aynı sıra çıkar', () => {
    expect(seededShuffle(list, 20261129)).toEqual(seededShuffle(list, 20261129));
  });

  it('girdi değişmez ve öğeler korunur', () => {
    const copy = [...list];
    const out = seededShuffle(list, 42);
    expect(list).toEqual(copy);
    expect([...out].sort((a, b) => a - b)).toEqual(list);
  });

  it('farklı tohum farklı sıra verir', () => {
    expect(seededShuffle(list, 20261129)).not.toEqual(seededShuffle(list, 20261130));
  });

  it('boş ve tek öğeli listeler, 0 tohumu', () => {
    expect(seededShuffle([], 5)).toEqual([]);
    expect(seededShuffle(['x'], 5)).toEqual(['x']);
    expect(seededShuffle(list, 0)).toEqual(seededShuffle(list, 1));
  });
});
