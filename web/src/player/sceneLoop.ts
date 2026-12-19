export function recentScene(now: number, seconds: 10 | 30) {
  if (!Number.isFinite(now) || now <= 0.5) return null;
  return { a: Math.max(0, now - seconds), b: now };
}
