import { clamp } from './playerUtils';

/** Yalnız son yatay hareketi ölçekle. Kademe değişimi konumu sıçratmaz. */
export function fineScrub(time: number, dx: number, lift: number, width: number, duration: number) {
  const precision = lift >= 132 ? 32 : lift >= 84 ? 8 : lift >= 40 ? 4 : 1;
  const delta = width > 0 ? dx * duration / width / precision : 0;
  return { time: clamp(time + delta, 0, duration), precision };
}
