/**
 * Akıllı devam: uzun aradan sonra açılan içerik birkaç saniye geriden başlar,
 * izleyici sahneyi hatırlasın. Kısa aralarda (ör. kaynak değiştirme) aynı yerden sürer.
 */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Ne kadar süre önce bırakıldığına göre geri sarılacak saniye. */
export function smartResumeRewind(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 10 * MINUTE) return 0;
  if (elapsedMs < 6 * HOUR) return 5;
  if (elapsedMs < 3 * DAY) return 10;
  return 15;
}

/** Kayıtlı konumdan, aradan geçen süreye göre başlanacak konum. Başa taşmaz. */
export function smartResumePosition(position: number, updatedAt: number, now = Date.now()): number {
  if (!Number.isFinite(position) || position <= 0) return 0;
  const rewind = smartResumeRewind(now - updatedAt);
  return Math.max(0, position - rewind);
}
