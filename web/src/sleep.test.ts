import {describe, expect, it, vi} from 'vitest';

import {getSleepTimer, SLEEP_MINUTES, setSleepTimer, sleepLabel} from './sleep';

describe('sleepLabel', () => {
  const now = 1_000_000;

  it('kapalıyken etiket yoktur', () => {
    expect(sleepLabel({mode: 'off'}, now)).toBeNull();
  });

  it('bitince durma modu', () => {
    expect(sleepLabel({mode: 'end'}, now)).toBe('Uyku: bitince durur');
  });

  it('kalan dakika yukarı yuvarlanır', () => {
    expect(sleepLabel({mode: 'time', until: now + 30 * 60_000, minutes: 30}, now)).toBe('Uyku: 30 dk');
    expect(sleepLabel({mode: 'time', until: now + 60_000 * 22 + 1, minutes: 30}, now)).toBe('Uyku: 23 dk');
    expect(sleepLabel({mode: 'time', until: now + 1, minutes: 15}, now)).toBe('Uyku: 1 dk');
  });

  it('süre dolmuşsa eksiye düşmez', () => {
    expect(sleepLabel({mode: 'time', until: now, minutes: 15}, now)).toBe('Uyku: 0 dk');
    expect(sleepLabel({mode: 'time', until: now - 5 * 60_000, minutes: 15}, now)).toBe('Uyku: 0 dk');
  });
});

describe('zamanlayıcı durumu', () => {
  it('ayarlanan değer okunur ve kapatılabilir', () => {
    const t = {mode: 'time' as const, until: 123, minutes: 45};
    setSleepTimer(t);
    expect(getSleepTimer()).toBe(t);
    setSleepTimer({mode: 'off'});
    expect(getSleepTimer()).toEqual({mode: 'off'});
  });

  it('seçenekler artan sırada ve olumludur', () => {
    expect([...SLEEP_MINUTES].sort((a, b) => a - b)).toEqual(SLEEP_MINUTES);
    expect(SLEEP_MINUTES.every(m => m > 0)).toBe(true);
    vi.restoreAllMocks();
  });
});
