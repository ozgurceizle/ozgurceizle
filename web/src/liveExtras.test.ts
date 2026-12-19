import {afterEach, describe, expect, it, vi} from 'vitest';

/** Depolar modül yüklenirken okunur; her test temiz bir kopyayla başlar. */
async function fresh(seed: Record<string, string> = {}) {
  vi.resetModules();
  localStorage.clear();
  for (const [key, value] of Object.entries(seed)) localStorage.setItem(key, value);
  return import('./liveExtras');
}

afterEach(() => {
  localStorage.clear();
});

const reminder = (channelId: string, start: number, title = 'Haberler') => ({
  channelId,
  channelName: 'TRT 1',
  title,
  start,
});

describe('gizlenen kanallar', () => {
  it('aç/kapa: ilk çağrı gizler, ikinci geri getirir ve depoya yazar', async () => {
    const m = await fresh();
    m.toggleHiddenChannel('trt1');
    expect(JSON.parse(localStorage.getItem(m.LIVE_HIDDEN_KEY)!)).toEqual(['trt1']);
    m.toggleHiddenChannel('şöhret:çağ');
    m.toggleHiddenChannel('trt1');
    expect(JSON.parse(localStorage.getItem(m.LIVE_HIDDEN_KEY)!)).toEqual(['şöhret:çağ']);
  });

  it('bozuk ya da dizi olmayan kayıt boş listeyle başlar, dizideki yabancı değerler atılır', async () => {
    let m = await fresh({'ozgurceizle.liveHidden.v1': '{bozuk'});
    m.toggleHiddenChannel('a');
    expect(JSON.parse(localStorage.getItem(m.LIVE_HIDDEN_KEY)!)).toEqual(['a']);

    m = await fresh({'ozgurceizle.liveHidden.v1': '{"a":1}'});
    m.toggleHiddenChannel('b');
    expect(JSON.parse(localStorage.getItem(m.LIVE_HIDDEN_KEY)!)).toEqual(['b']);

    m = await fresh({'ozgurceizle.liveHidden.v1': '["x", 3, null, "y"]'});
    m.toggleHiddenChannel('z');
    expect(JSON.parse(localStorage.getItem(m.LIVE_HIDDEN_KEY)!)).toEqual(['x', 'y', 'z']);
  });
});

describe('son izlenen kanallar', () => {
  it('en son izlenen sona gider, tekrar izlenen öne taşınmaz ama çiftlenmez', async () => {
    const m = await fresh();
    m.recordRecentChannel('a');
    m.recordRecentChannel('b');
    m.recordRecentChannel('a');
    expect(JSON.parse(localStorage.getItem(m.LIVE_RECENT_KEY)!)).toEqual(['b', 'a']);
  });

  it('aynı kanal üst üste kaydedilince depoya yeniden yazılmaz', async () => {
    const m = await fresh();
    m.recordRecentChannel('a');
    const spy = vi.spyOn(localStorage, 'setItem');
    m.recordRecentChannel('a');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('en fazla 10 kanal tutulur, en eskiler düşer', async () => {
    const m = await fresh();
    for (let i = 1; i <= 12; i++) m.recordRecentChannel(`k${i}`);
    const saved = JSON.parse(localStorage.getItem(m.LIVE_RECENT_KEY)!) as string[];
    expect(saved).toHaveLength(10);
    expect(saved[0]).toBe('k3');
    expect(saved[9]).toBe('k12');
  });
});

describe('program hatırlatıcıları', () => {
  it('hasReminder kanal ve başlangıç ikisine birden bakar', async () => {
    const m = await fresh();
    const list = [reminder('trt1', 1000)];
    expect(m.hasReminder(list, 'trt1', 1000)).toBe(true);
    expect(m.hasReminder(list, 'trt1', 1001)).toBe(false);
    expect(m.hasReminder(list, 'atv', 1000)).toBe(false);
    expect(m.hasReminder([], 'trt1', 1000)).toBe(false);
  });

  it('toggleReminder kurar (true), ikinci kez kaldırır (false); liste başlangıca göre sıralıdır', async () => {
    const m = await fresh();
    expect(m.toggleReminder(reminder('b', 3000))).toBe(true);
    expect(m.toggleReminder(reminder('a', 1000, 'Gün Ortası'))).toBe(true);
    const saved = JSON.parse(localStorage.getItem(m.LIVE_REMINDERS_KEY)!) as {start: number; title: string}[];
    expect(saved.map(r => r.start)).toEqual([1000, 3000]);
    expect(saved[0]!.title).toBe('Gün Ortası');
    // Başlık farklı olsa da kanal + saat aynıysa aynı hatırlatıcıdır.
    expect(m.toggleReminder(reminder('b', 3000, 'Başka'))).toBe(false);
    expect(JSON.parse(localStorage.getItem(m.LIVE_REMINDERS_KEY)!)).toHaveLength(1);
  });

  it('en fazla 50 hatırlatıcı tutulur', async () => {
    const m = await fresh();
    for (let i = 0; i < 55; i++) m.toggleReminder(reminder('k', 10_000 + i));
    const saved = JSON.parse(localStorage.getItem(m.LIVE_REMINDERS_KEY)!) as {start: number}[];
    expect(saved).toHaveLength(50);
  });

  it('takeDueReminders: 5 dk önceden 2 dk sonrasına kadar haber verir, vakti geçeni sessizce siler', async () => {
    const m = await fresh();
    m.toggleReminder(reminder('erken', 10_000)); // çoktan geçmiş
    m.toggleReminder(reminder('simdi', 10_300)); // pencerede
    m.toggleReminder(reminder('sonra', 20_000)); // henüz erken
    const now = 10_300 - 5 * 60; // tam sınır: 5 dk önce
    const due = m.takeDueReminders(now);
    expect(due.map(r => r.channelId)).toEqual(['erken', 'simdi']);
    const left = JSON.parse(localStorage.getItem(m.LIVE_REMINDERS_KEY)!) as {channelId: string}[];
    expect(left.map(r => r.channelId)).toEqual(['sonra']);
    // Aynı hatırlatıcı ikinci kez dönmez.
    expect(m.takeDueReminders(now)).toEqual([]);
  });

  it('başlangıçtan 2 dk sonra artık haber verilmez ama listeden düşer', async () => {
    const m = await fresh();
    m.toggleReminder(reminder('trt1', 1000));
    expect(m.takeDueReminders(1000 + 120)).toEqual([]);
    expect(JSON.parse(localStorage.getItem(m.LIVE_REMINDERS_KEY)!)).toEqual([]);
  });

  it('vakti gelen yoksa depoya yazılmaz', async () => {
    const m = await fresh();
    m.toggleReminder(reminder('trt1', 100_000));
    const spy = vi.spyOn(localStorage, 'setItem');
    expect(m.takeDueReminders(1000)).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('bozuk kayıtlardaki geçersiz hatırlatıcılar atılır', async () => {
    const m = await fresh({
      'ozgurceizle.liveReminders.v1': JSON.stringify([null, 5, {channelId: 'a'}, {start: 3}, reminder('ok', 50_000)]),
    });
    expect(m.toggleReminder(reminder('yeni', 60_000))).toBe(true);
    const saved = JSON.parse(localStorage.getItem(m.LIVE_REMINDERS_KEY)!) as {channelId: string}[];
    expect(saved.map(r => r.channelId)).toEqual(['ok', 'yeni']);
  });
});
