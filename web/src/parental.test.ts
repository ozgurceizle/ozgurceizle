import {beforeEach, describe, expect, it, vi} from 'vitest';

import type {MediaItem} from './api';
import {sampleItem} from './testUtils';

const state = vi.hoisted(() => ({
  profile: null as {maxAge?: number; bedtime?: string; dailyMinutes?: number} | null,
  watchedSeconds: 0,
  genres: {} as Record<string, string[]>,
}));

vi.mock('./profiles', async original => ({
  ...(await original<typeof import('./profiles')>()),
  activeProfile: () => state.profile,
}));
vi.mock('./stats', async original => ({
  ...(await original<typeof import('./stats')>()),
  todaySeconds: () => state.watchedSeconds,
}));
vi.mock('./meta', async original => ({
  ...(await original<typeof import('./meta')>()),
  metaOf: (item: MediaItem) => (state.genres[item.title] ? {genres: state.genres[item.title]} : null),
}));

import {ageLimit, certAge, isAgeBlocked, limitMessage, rememberCertification, watchLimit} from './parental';

beforeEach(() => {
  state.profile = null;
  state.watchedSeconds = 0;
  state.genres = {};
});

describe('certAge', () => {
  it('harfli işaretleri yaşa çevirir', () => {
    expect(certAge('G')).toBe(0);
    expect(certAge('TV-Y7')).toBe(7);
    expect(certAge('PG')).toBe(8);
    expect(certAge('PG-13')).toBe(13);
    expect(certAge('TV-14')).toBe(14);
    expect(certAge('R')).toBe(17);
    expect(certAge('NC-17')).toBe(18);
  });

  it('büyük küçük harf ve boşluk fark etmez', () => {
    expect(certAge(' tv-ma ')).toBe(17);
    expect(certAge('pg-13')).toBe(13);
  });

  it('sayılı işaretleri olduğu gibi okur', () => {
    expect(certAge('7+')).toBe(7);
    expect(certAge('13A')).toBe(13);
    expect(certAge('16')).toBe(16);
    expect(certAge('18+')).toBe(18);
  });

  it('Türkiye’nin genel izleyici işaretini her yazımıyla tanır', () => {
    expect(certAge('Genel İzleyici')).toBe(0);
    expect(certAge('Genel İzleyici Kitlesi')).toBe(0);
    expect(certAge('GENEL İZLEYİCİ')).toBe(0);
  });

  it('tanınmayan ya da boş işaret null verir', () => {
    expect(certAge('NR')).toBeNull();
    expect(certAge('')).toBeNull();
    expect(certAge(null)).toBeNull();
    expect(certAge(undefined)).toBeNull();
  });
});

describe('isAgeBlocked', () => {
  it('yaş sınırı yoksa hiçbir şey engellenmez', () => {
    const film = sampleItem('Sınırsız');
    rememberCertification(film, 'NC-17');
    expect(ageLimit()).toBe(0);
    expect(isAgeBlocked(film)).toBe(false);
  });

  it('bilinen yaş işareti sınırla karşılaştırılır', () => {
    const film = sampleItem('Yetişkin filmi');
    rememberCertification(film, 'R');
    expect(isAgeBlocked(film, 13)).toBe(true);
    expect(isAgeBlocked(film, 17)).toBe(false);
    expect(isAgeBlocked(film, 18)).toBe(false);
  });

  it('seçili profilin sınırı kullanılır', () => {
    const film = sampleItem('Gençlik filmi');
    rememberCertification(film, 'PG-13');
    state.profile = {maxAge: 7};
    expect(isAgeBlocked(film)).toBe(true);
    state.profile = {maxAge: 13};
    expect(isAgeBlocked(film)).toBe(false);
  });

  it('işaret bilinmiyorsa korku ve gerilim 16 yaş altına kapalıdır', () => {
    const film = sampleItem('Korku filmi');
    state.genres[film.title] = ['Korku', 'Dram'];
    expect(isAgeBlocked(film, 13)).toBe(true);
    expect(isAgeBlocked(film, 16)).toBe(false);
  });

  it('en küçüklere yalnızca aile ve animasyon açıktır', () => {
    const drama = sampleItem('Dram filmi');
    const cartoon = sampleItem('Çizgi film');
    const unknown = sampleItem('Türü bilinmeyen');
    state.genres[drama.title] = ['Dram'];
    state.genres[cartoon.title] = ['Animasyon'];
    expect(isAgeBlocked(drama, 7)).toBe(true);
    expect(isAgeBlocked(cartoon, 7)).toBe(false);
    expect(isAgeBlocked(unknown, 7)).toBe(true);
    expect(isAgeBlocked(drama, 10)).toBe(false);
  });

  it('TMDB’de işareti olmayan içerikte türe bakılır', () => {
    const film = sampleItem('İşaretsiz gerilim');
    rememberCertification(film, null);
    state.genres[film.title] = ['Gerilim'];
    expect(isAgeBlocked(film, 13)).toBe(true);
  });
});

describe('watchLimit', () => {
  const at = (hours: number, minutes: number) => new Date(2026, 0, 15, hours, minutes);

  it('profil yoksa sınır yoktur', () => {
    expect(watchLimit(at(23, 30))).toEqual({kind: 'ok'});
  });

  it('yatma saatinden sabah altıya kadar izlenemez', () => {
    state.profile = {bedtime: '21:00'};
    expect(watchLimit(at(20, 59))).toEqual({kind: 'ok'});
    expect(watchLimit(at(21, 0))).toEqual({kind: 'bedtime', bedtime: '21:00'});
    expect(watchLimit(at(2, 15))).toEqual({kind: 'bedtime', bedtime: '21:00'});
    expect(watchLimit(at(5, 59))).toEqual({kind: 'bedtime', bedtime: '21:00'});
    expect(watchLimit(at(6, 0))).toEqual({kind: 'ok'});
  });

  it('günlük süre dolunca izlenemez', () => {
    state.profile = {dailyMinutes: 60};
    state.watchedSeconds = 3599;
    expect(watchLimit(at(12, 0))).toEqual({kind: 'ok'});
    state.watchedSeconds = 3600;
    expect(watchLimit(at(12, 0))).toEqual({kind: 'time', minutes: 60});
  });

  it('yatma saati günlük süreden önce gelir', () => {
    state.profile = {bedtime: '21:00', dailyMinutes: 60};
    state.watchedSeconds = 7200;
    expect(watchLimit(at(22, 0)).kind).toBe('bedtime');
  });
});

describe('limitMessage', () => {
  it('sınır yoksa ileti de yoktur', () => {
    expect(limitMessage({kind: 'ok'})).toBeNull();
  });

  it('sınırın türüne göre açıklama verir', () => {
    expect(limitMessage({kind: 'time', minutes: 45})?.description).toContain('45 dakika');
    expect(limitMessage({kind: 'bedtime', bedtime: '21:30'})?.description).toContain('21:30 ile 06:00');
  });
});
