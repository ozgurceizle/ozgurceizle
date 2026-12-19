import {describe, expect, it} from 'vitest';
import {smartResumePosition, smartResumeRewind} from './smartResume';

const MIN = 60_000;

describe('smartResume', () => {
  it('kısa aralarda geri sarmaz', () => {
    expect(smartResumeRewind(0)).toBe(0);
    expect(smartResumeRewind(9 * MIN)).toBe(0);
    expect(smartResumeRewind(Number.NaN)).toBe(0);
  });

  it('aranın uzunluğuna göre artar', () => {
    expect(smartResumeRewind(30 * MIN)).toBe(5);
    expect(smartResumeRewind(24 * 60 * MIN)).toBe(10);
    expect(smartResumeRewind(10 * 24 * 60 * MIN)).toBe(15);
  });

  it('konumu başa taşırmaz', () => {
    const now = 1_000_000_000;
    expect(smartResumePosition(600, now - 2 * 24 * 60 * MIN, now)).toBe(590);
    expect(smartResumePosition(3, now - 30 * 24 * 60 * MIN, now)).toBe(0);
    expect(smartResumePosition(600, now - MIN, now)).toBe(600);
    expect(smartResumePosition(0, 0, now)).toBe(0);
  });
});
