import {afterEach, describe, expect, it, vi} from 'vitest';

import {sampleEpisode, sampleItem} from './testUtils';

/** Depo modül yüklenirken okunur; her test temiz bir kopyayla başlar. */
async function freshHistory(keepStorage = false) {
  vi.resetModules();
  if (!keepStorage) window.localStorage.clear();
  return import('./history');
}

afterEach(() => {
  vi.useRealTimers();
});

describe('anahtarlar', () => {
  it('başlık Türkçe harflerden ve noktalamadan arındırılır, yıl anahtara girmez', async () => {
    const {historyKey} = await freshHistory();
    const key = historyKey(sampleItem('Yüzüklerin Efendisi: İki Kule', {year: '2002'}));
    expect(key).toBe('movie|yuzuklerin efendisi iki kule');
    expect(historyKey(sampleItem('YÜZÜKLERİN EFENDİSİ - IKI KULE', {year: null}))).toBe(key);
  });

  it('film ile aynı adlı dizi ayrı kayıttır', async () => {
    const {historyKey} = await freshHistory();
    expect(historyKey(sampleItem('Fargo'))).not.toBe(historyKey(sampleItem('Fargo', {mediaType: 'series'})));
    expect(historyKey(sampleItem('進撃の巨人'))).not.toBe(historyKey(sampleItem('鬼滅の刃')));
  });

  it('bölüm anahtarı sezon/bölüm numarasıdır; numara yoksa adres', async () => {
    const {episodeKey} = await freshHistory();
    expect(episodeKey(sampleEpisode(2, 5))).toBe('s2e5');
    expect(episodeKey({...sampleEpisode(0, 0), url: 'https://ornek.test/ozel'})).toBe('https://ornek.test/ozel');
  });
});

describe('film ilerlemesi', () => {
  it('30 saniyeden kısa izleme kaydedilmez', async () => {
    const history = await freshHistory();
    const film = sampleItem('Sintel');
    history.recordProgress(film, null, 29, 900);
    history.recordProgress(film, null, Number.NaN, 900);
    expect(history.historyEntryFor(film)).toBeNull();
    expect(history.resumePosition(film, null)).toBe(0);
  });

  it('yarıda bırakılan film kaldığı yerden devam eder', async () => {
    const history = await freshHistory();
    const film = sampleItem('Sintel');
    history.recordProgress(film, null, 600, 6000);
    expect(history.resumePosition(film, null)).toBe(600);
    expect(history.isWatched(film)).toBe(false);
  });

  it('yüzde doksanı izlenen film bitmiş sayılır ve baştan başlar', async () => {
    const history = await freshHistory();
    const film = sampleItem('Sintel');
    history.recordProgress(film, null, 5400, 6000);
    expect(history.historyEntryFor(film)?.finished).toBe(true);
    expect(history.resumePosition(film, null)).toBe(0);
    expect(history.isWatched(film)).toBe(true);
  });

  it('süresi bilinmeyen içerik bitmiş sayılmaz', async () => {
    const history = await freshHistory();
    const film = sampleItem('Canlı kayıt');
    history.recordProgress(film, null, 500, Number.NaN);
    const entry = history.historyEntryFor(film);
    expect(entry?.finished).toBe(false);
    expect(entry?.duration).toBe(0);
    expect(history.remainingLabel(entry!)).toBeNull();
  });

  it('kayıt sayfa yenilenince de durur', async () => {
    const first = await freshHistory();
    const film = sampleItem('Sintel');
    first.recordProgress(film, null, 600, 6000);
    const second = await freshHistory(true);
    expect(second.resumePosition(film, null)).toBe(600);
  });

  it('en çok 80 kayıt tutulur, en eskiler atılır', async () => {
    vi.useFakeTimers();
    const history = await freshHistory();
    for (let index = 0; index < 85; index++) {
      vi.setSystemTime(new Date(2026, 0, 1, 0, 0, index));
      history.recordProgress(sampleItem(`Film ${index}`), null, 100, 6000);
    }
    expect(history.historyEntries()).toHaveLength(80);
    expect(history.historyEntryFor(sampleItem('Film 0'))).toBeNull();
    expect(history.historyEntryFor(sampleItem('Film 84'))).not.toBeNull();
  });
});

describe('dizi ilerlemesi', () => {
  const first = sampleEpisode(1, 1);
  const second = sampleEpisode(1, 2);
  // Siteler bölümleri sırasız verebilir.
  const show = sampleItem('Sherlock', {mediaType: 'series', episodes: [second, first]});

  it('tekrar izlenen bölümden sonra bitmiş bölümü atlar ve yarım kalanı önerir', async () => {
    const history = await freshHistory();
    const third = sampleEpisode(1, 3);
    const series = {...show, episodes: [third, second, first]};
    history.recordProgress(series, third, 75, 2800);
    history.markWatched(series, [second]);
    history.recordProgress(series, first, 2700, 2800);
    expect(history.historyEntryFor(series)?.next).toEqual(third);
    history.markWatched(series, [first]);
    expect(history.continueEpisode(history.historyEntryFor(series))?.progress?.position).toBe(75);
  });

  it('kapatılan kaynağa ait kayıt okunur ve kartta o kaynağı göstermez', async () => {
    const history = await freshHistory();
    const {providerSummary} = await import('./api');
    const old = {...show, providerId: 'dizipal', providerName: 'DiziPal'};
    history.recordProgress(old, first, 75, 2800);
    const restored = await freshHistory(true);
    const [entry] = restored.historyEntries();
    expect(restored.continueEpisode(entry)?.episode).toEqual(first);
    expect(providerSummary(entry.item)).toBe('Kaynak kapandı');
    const live = {providerId: 'dizilla', providerName: 'DiziGOM', url: 'https://ornek.test/b', title: old.title, mediaType: old.mediaType};
    const gone = {...live, providerId: 'filmizle', providerName: 'Filmizle', url: 'https://ornek.test/c'};
    expect(providerSummary({...entry.item, alternateMatches: [gone, live]})).toBe('Polaris');
  });

  it('bozuk geçmiş satırı sağlam kayıtları etkilemez', async () => {
    const history = await freshHistory();
    history.recordProgress(show, first, 75, 2800);
    const key = 'ozgurceizle.history.v1';
    const data = JSON.parse(localStorage.getItem(key)!);
    data.bad = null;
    data[history.historyKey(show)].episodes.s1e2 = {position: 'hata'};
    localStorage.setItem(key, JSON.stringify(data));
    const restored = await freshHistory(true);
    expect(restored.historyEntries()).toHaveLength(1);
    expect(restored.resumePosition(show, first)).toBe(75);
    expect(restored.resumePosition(show, second)).toBe(0);
  });

  it('biten bölümden sonra sıradaki bölüm önerilir', async () => {
    const history = await freshHistory();
    history.recordProgress(show, first, 2700, 2800);
    const entry = history.historyEntryFor(show);
    expect(entry?.next).toEqual(second);
    expect(history.continueEpisode(entry)).toEqual({episode: second, progress: null});
    expect(history.resumePosition(show, first)).toBe(0);
    expect(history.isWatched(show)).toBe(false);
  });

  it('yarıda kalan bölüm kaldığı yerden sürer', async () => {
    const history = await freshHistory();
    history.recordProgress(show, first, 2700, 2800);
    history.recordProgress(show, second, 100, 2800);
    const next = history.continueEpisode(history.historyEntryFor(show));
    expect(next?.episode).toEqual(second);
    expect(next?.progress?.position).toBe(100);
    expect(history.resumePosition(show, second)).toBe(100);
  });

  it('bölüm ilerlemesi dizinin kendisine devam konumu olarak yazılmaz', async () => {
    const history = await freshHistory();
    history.recordProgress(show, first, 500, 2800);
    expect(history.resumePosition(show, null)).toBe(0);
  });

  it('son bölüm de bitince dizi izlenmiş sayılır', async () => {
    const history = await freshHistory();
    history.recordProgress(show, second, 2700, 2800);
    const entry = history.historyEntryFor(show);
    expect(entry?.next).toBeNull();
    expect(history.continueEpisode(entry)).toBeNull();
    expect(history.isWatched(show)).toBe(true);
  });

  it('kayıtta dizinin bölüm listesi saklanmaz', async () => {
    const history = await freshHistory();
    history.recordProgress(show, first, 500, 2800);
    expect(history.historyEntryFor(show)?.item.episodes).toEqual([]);
  });
});

describe('etiketler', () => {
  it('kalan süre dakika ve saat olarak yazılır', async () => {
    const {remainingLabel} = await freshHistory();
    const progress = (position: number, duration: number) => ({position, duration, finished: false, updatedAt: 0});
    expect(remainingLabel(progress(0, 720))).toBe('12 dk kaldı');
    expect(remainingLabel(progress(0, 3900))).toBe('1 sa 5 dk kaldı');
    expect(remainingLabel(progress(0, 3600))).toBe('1 sa kaldı');
    expect(remainingLabel(progress(719, 720))).toBe('1 dk kaldı');
  });

  it('ilerleme oranı 0 ile 1 arasında kalır', async () => {
    const {progressRatio} = await freshHistory();
    const progress = (position: number, duration: number) => ({position, duration, finished: false, updatedAt: 0});
    expect(progressRatio(progress(50, 200))).toBe(0.25);
    expect(progressRatio(progress(300, 200))).toBe(1);
    expect(progressRatio(progress(300, 0))).toBe(0);
  });
});
