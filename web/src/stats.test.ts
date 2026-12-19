import {afterEach, describe, expect, it, vi} from 'vitest';

import type {StatsStore} from './stats';

const KEY = 'ozgurceizle.stats.v1';

/** Depo modül yüklenirken okunur; her test temiz bir kopyayla başlar. */
async function freshStats(saved?: string) {
  vi.resetModules();
  window.localStorage.clear();
  if (saved !== undefined) window.localStorage.setItem(KEY, saved);
  return import('./stats');
}

afterEach(() => {
  vi.useRealTimers();
});

const empty = (): StatsStore => ({days: {}, titles: {}});

describe('durationLabel', () => {
  it('bir saatten kısa süreler dakika olarak yazılır', async () => {
    const {durationLabel} = await freshStats();
    expect(durationLabel(0)).toBe('0 dk');
    expect(durationLabel(900)).toBe('15 dk');
    expect(durationLabel(29)).toBe('0 dk');
    expect(durationLabel(30)).toBe('1 dk');
  });

  it('saat ve dakika birlikte; tam saatte dakika yazılmaz', async () => {
    const {durationLabel} = await freshStats();
    expect(durationLabel(5400)).toBe('1 sa 30 dk');
    expect(durationLabel(3600)).toBe('1 sa');
    // 59,5 dk yukarı yuvarlanınca "60 dk" değil "1 sa" olmalı.
    expect(durationLabel(3570)).toBe('1 sa');
    expect(durationLabel(7 * 3600 + 60)).toBe('7 sa 1 dk');
  });
});

describe('summarize', () => {
  const now = new Date(2026, 10, 29, 12, 0, 0); // 29 Kasım 2026 öğlen

  it('boş depoda her şey sıfırdır ve son 14 gün yine listelenir', async () => {
    const {summarize} = await freshStats();
    const s = summarize(empty(), now);
    expect(s.today).toBe(0);
    expect(s.week).toBe(0);
    expect(s.month).toBe(0);
    expect(s.total).toBe(0);
    expect(s.byKind).toEqual({movie: 0, series: 0, live: 0});
    expect(s.top).toEqual([]);
    expect(s.recent).toHaveLength(14);
    expect(s.recent[0].day).toBe('2026-11-16');
    expect(s.recent[13]).toEqual({day: '2026-11-29', seconds: 0});
  });

  it('bugün, hafta (son 7 gün), ay ve toplam doğru ayrılır', async () => {
    const {summarize} = await freshStats();
    const s = summarize(
      {
        days: {
          '2026-11-29': {movie: 100, series: 50, live: 10},
          '2026-11-23': {movie: 20, series: 0, live: 0}, // 6 gün önce: haftaya girer
          '2026-11-22': {movie: 0, series: 7, live: 0}, // 7 gün önce: haftaya girmez
          '2026-10-31': {movie: 0, series: 0, live: 1000}, // geçen ay
        },
        titles: {},
      },
      now,
    );
    expect(s.today).toBe(160);
    expect(s.week).toBe(180);
    expect(s.month).toBe(187);
    expect(s.total).toBe(1187);
    expect(s.byKind).toEqual({movie: 120, series: 57, live: 1010});
    expect(s.recent.find(r => r.day === '2026-11-23')?.seconds).toBe(20);
    expect(s.recent.find(r => r.day === '2026-11-22')?.seconds).toBe(7);
  });

  it('hafta ay sınırını aşar; ay yalnızca bu ayın günlerini sayar', async () => {
    const {summarize} = await freshStats();
    const start = new Date(2026, 11, 2, 12); // 2 Aralık
    const s = summarize(
      {days: {'2026-11-28': {movie: 60, series: 0, live: 0}, '2026-12-01': {movie: 30, series: 0, live: 0}}, titles: {}},
      start,
    );
    expect(s.week).toBe(90);
    expect(s.month).toBe(30);
  });

  it('en çok izlenen 5 başlık süreye göre sıralanır', async () => {
    const {summarize} = await freshStats();
    const titles: StatsStore['titles'] = {};
    ['Ağır Roman', 'Şahsiyet', 'Çağan', 'Ölümlü Dünya', 'İz', 'Ezel', 'Leyla ile Mecnun'].forEach((t, i) => {
      titles[t] = {seconds: (i + 1) * 100, kind: i % 2 ? 'series' : 'movie', lastAt: 0};
    });
    const s = summarize({days: {}, titles}, now);
    expect(s.top.map(t => t.title)).toEqual(['Leyla ile Mecnun', 'Ezel', 'İz', 'Ölümlü Dünya', 'Çağan']);
    expect(s.top[0]).toEqual({title: 'Leyla ile Mecnun', seconds: 700, kind: 'movie'});
  });
});

describe('addWatchTime', () => {
  it('geçersiz süreler ve boş başlık yok sayılır', async () => {
    vi.useFakeTimers();
    const stats = await freshStats();
    stats.addWatchTime(0, 'movie', 'Film');
    stats.addWatchTime(-5, 'movie', 'Film');
    stats.addWatchTime(31, 'movie', 'Film'); // ileri sarma gibi büyük sıçrama
    stats.addWatchTime(Number.NaN, 'movie', 'Film');
    stats.addWatchTime(5, 'movie', '');
    expect(stats.todaySeconds()).toBe(0);
    vi.advanceTimersByTime(20_000);
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it('bekleyen süreler hemen sayılır, birkaç saniye sonra diske yazılır', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 29, 12));
    const stats = await freshStats();
    stats.addWatchTime(2, 'movie', 'Kış Uykusu');
    stats.addWatchTime(3, 'movie', 'Kış Uykusu');
    stats.addWatchTime(30, 'live', 'TRT 1');
    expect(stats.todaySeconds()).toBe(35);
    expect(window.localStorage.getItem(KEY)).toBeNull();

    vi.advanceTimersByTime(10_000);
    const saved = JSON.parse(window.localStorage.getItem(KEY)!) as StatsStore;
    expect(saved.days['2026-11-29']).toEqual({movie: 5, series: 0, live: 30});
    expect(saved.titles['Kış Uykusu']).toMatchObject({seconds: 5, kind: 'movie'});
    expect(saved.titles['TRT 1']).toMatchObject({seconds: 30, kind: 'live'});
    // Yazıldıktan sonra iki kez sayılmaz.
    expect(stats.todaySeconds()).toBe(35);
  });

  it('kayıtlı verinin üstüne eklenir', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 29, 12));
    const stats = await freshStats(
      JSON.stringify({days: {'2026-11-29': {movie: 0, series: 100, live: 0}}, titles: {Ezel: {seconds: 100, kind: 'series', lastAt: 1}}}),
    );
    expect(stats.todaySeconds()).toBe(100);
    stats.addWatchTime(10, 'series', 'Ezel');
    vi.advanceTimersByTime(10_000);
    const saved = JSON.parse(window.localStorage.getItem(KEY)!) as StatsStore;
    expect(saved.days['2026-11-29'].series).toBe(110);
    expect(saved.titles.Ezel.seconds).toBe(110);
  });

  it('en fazla 200 başlık tutulur; en az izlenenler atılır', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 29, 12));
    const titles: StatsStore['titles'] = {};
    for (let i = 0; i < 200; i += 1) titles[`Başlık ${i}`] = {seconds: 1000 + i, kind: 'movie', lastAt: 0};
    const stats = await freshStats(JSON.stringify({days: {}, titles}));
    stats.addWatchTime(1, 'movie', 'Yeni');
    vi.advanceTimersByTime(10_000);
    const saved = JSON.parse(window.localStorage.getItem(KEY)!) as StatsStore;
    expect(Object.keys(saved.titles)).toHaveLength(200);
    expect(saved.titles.Yeni).toBeUndefined();
    expect(saved.titles['Başlık 0']).toBeDefined();
  });

  it('400 günden eskiler silinir', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 29, 12));
    const days: StatsStore['days'] = {};
    for (let i = 0; i < 400; i += 1) {
      const d = new Date(2025, 0, 1 + i);
      days[`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`] = {movie: 1, series: 0, live: 0};
    }
    const stats = await freshStats(JSON.stringify({days, titles: {}}));
    stats.addWatchTime(1, 'movie', 'Film');
    vi.advanceTimersByTime(10_000);
    const saved = JSON.parse(window.localStorage.getItem(KEY)!) as StatsStore;
    const keys = Object.keys(saved.days).sort();
    expect(keys).toHaveLength(400);
    expect(keys[0]).toBe('2025-01-02');
    expect(keys.at(-1)).toBe('2026-11-29');
  });
});

describe('bozuk kayıt', () => {
  it.each(['{bozuk', 'null', '5', '"metin"'])('%s okununca boş depoyla başlanır', async raw => {
    const stats = await freshStats(raw);
    expect(stats.todaySeconds()).toBe(0);
    expect(stats.summarize(empty()).total).toBe(0);
  });

  it('eksik alanlar boş kabul edilir', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 29, 12));
    const stats = await freshStats(JSON.stringify({days: null}));
    stats.addWatchTime(4, 'series', 'Dizi');
    vi.advanceTimersByTime(10_000);
    const saved = JSON.parse(window.localStorage.getItem(KEY)!) as StatsStore;
    expect(saved.days['2026-11-29'].series).toBe(4);
  });
});
