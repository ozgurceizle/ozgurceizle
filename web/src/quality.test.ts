import {beforeEach, describe, expect, it, vi} from 'vitest';

const KEY = 'ozgurceizle.maxVideoHeight';

vi.mock('./tv', () => ({isTv: false}));

async function freshQuality() {
  vi.resetModules();
  return import('./quality');
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('kalite sınırı', () => {
  it('telefonda/masaüstünde varsayılan 720p', async () => {
    const q = await freshQuality();
    expect(q.DEFAULT_MAX_HEIGHT).toBe(720);
    expect(q.maxVideoHeight()).toBe(720);
  });

  it('kayıtlı geçerli seçenek okunur, geçersiz değer varsayılana döner', async () => {
    window.localStorage.setItem(KEY, '1080');
    expect((await freshQuality()).maxVideoHeight()).toBe(1080);
    window.localStorage.setItem(KEY, '0');
    expect((await freshQuality()).maxVideoHeight()).toBe(0);
    for (const bad of ['999', 'abc', '-720', '720.5']) {
      window.localStorage.setItem(KEY, bad);
      expect((await freshQuality()).maxVideoHeight()).toBe(720);
    }
  });

  it('seçim saklanır ve dinleyicilere bildirilir', async () => {
    const q = await freshQuality();
    q.setMaxVideoHeight(480);
    expect(q.maxVideoHeight()).toBe(480);
    expect(window.localStorage.getItem(KEY)).toBe('480');
    expect((await freshQuality()).maxVideoHeight()).toBe(480);
  });

  it('etiket: 0 "Otomatik", diğerleri piksel yüksekliği', async () => {
    const {qualityLabel, QUALITY_OPTIONS} = await freshQuality();
    expect(qualityLabel(0)).toBe('Otomatik');
    expect(qualityLabel(1080)).toBe('1080p');
    expect(qualityLabel(-1)).toBe('Otomatik');
    expect(new Set(QUALITY_OPTIONS.map(o => o.value)).size).toBe(QUALITY_OPTIONS.length);
  });
});
