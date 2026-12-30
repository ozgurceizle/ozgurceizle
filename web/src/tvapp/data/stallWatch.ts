/** Oynatma bekçisinin bakma aralığı. */
export const STALL_TICK_MS = 2_000;
/** Oynarken bu kadar ilerlemeyen yayın donmuş sayılır. */
const STALL_MS = 12_000;
/** İlk kareyi bu sürede veremeyen kaynak bırakılır; yavaş siteler bunun içinde açılır. */
const START_MS = 30_000;

export interface PlaybackState {
  time: number;
  isStarted: boolean;
  /** Kullanıcı durdurdu, sarılıyor ya da bağlantı yok: beklemek doğal. */
  isIdle: boolean;
}

/** Her tıkta çağrılır; kaynak donduysa bir kez true döner. */
export function stallWatch() {
  let last = -1;
  let stuck = 0;
  return {
    reset() { last = -1; stuck = 0; },
    tick({time, isStarted, isIdle}: PlaybackState): boolean {
      const moved = Math.abs(time - last) > .05;
      last = time;
      if (isIdle || moved) { stuck = 0; return false; }
      stuck += STALL_TICK_MS;
      if (stuck < (isStarted ? STALL_MS : START_MS)) return false;
      stuck = 0;
      return true;
    },
  };
}
