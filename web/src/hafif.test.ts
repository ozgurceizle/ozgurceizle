import {afterEach, describe, expect, it} from 'vitest';
import {isLight, isSlowWindow, isWeakHardware, refreshLight} from './hafif';

const base = {isTv: false, isOldAndroid: false};
afterEach(() => {
  localStorage.clear();
  refreshLight();
});

describe('hafif mod', () => {
  it('donanımı zayıf cihazı tanır, bilinmeyeni güçlü sayar', () => {
    expect(isWeakHardware({...base, memory: 2, cores: 8})).toBe(true);
    expect(isWeakHardware({...base, memory: 8, cores: 2})).toBe(true);
    expect(isWeakHardware({...base, memory: 4, cores: 8})).toBe(false);
    expect(isWeakHardware(base)).toBe(false);
    expect(isWeakHardware({...base, isOldAndroid: true})).toBe(true);
    expect(isWeakHardware({memory: 2, cores: 4, isTv: true, isOldAndroid: false})).toBe(false);
    expect(isWeakHardware({memory: 1, cores: 4, isTv: true, isOldAndroid: false})).toBe(true);
  });

  it('kareleri çoğunlukla geciken pencereyi yavaş sayar, tek takılmayı saymaz', () => {
    expect(isSlowWindow(Array(20).fill(60))).toBe(true);
    expect(isSlowWindow([...Array(30).fill(16), 300])).toBe(false);
  });

  it('elle seçim otomatiğin önüne geçer', () => {
    localStorage.setItem('ozgurceizle.settings.v1', JSON.stringify({performance: 'light'}));
    refreshLight();
    expect(isLight()).toBe(true);
    expect(document.documentElement.hasAttribute('data-hafif')).toBe(true);
    localStorage.setItem('ozgurceizle.settings.v1', JSON.stringify({performance: 'full'}));
    localStorage.setItem('ozgurceizle.yavasCihaz.v1', String(Date.now()));
    refreshLight();
    expect(isLight()).toBe(false);
  });
});
