import {PLAYBACK_RATES, readStorage, writeStorage} from './playerUtils';

/** Profil başına (profiles.ts `SCOPED_KEYS`), film / dizi / canlı için ayrı son hız. */
const RATE_KEY = 'ozgurceizle.playbackRate.v1';
const LEGACY_RATE_KEY = 'ozgurceizle:playback-rate';
export type RateScope = 'movie' | 'series' | 'other';

export function validRate(value: unknown): number | undefined {
  const rate = Number(value);
  return (PLAYBACK_RATES as readonly number[]).includes(rate) ? rate : undefined;
}

function savedRates(): Partial<Record<RateScope, number>> {
  return readStorage<Partial<Record<RateScope, number>>>(RATE_KEY, raw => {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' ? (value as Partial<Record<RateScope, number>>) : undefined;
  }, {});
}

export function savedPlaybackRate(scope: RateScope): number {
  return validRate(savedRates()[scope]) ?? readStorage(LEGACY_RATE_KEY, validRate, 1);
}

export function savePlaybackRate(scope: RateScope, rate: number): void {
  writeStorage(RATE_KEY, JSON.stringify({...savedRates(), [scope]: rate}));
}
