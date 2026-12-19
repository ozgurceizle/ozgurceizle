export function watchTime(duration: number, time: number, rate: number, now: number) {
  const speed = Number.isFinite(rate) && rate > 0 ? rate : 1;
  const remaining = Math.ceil(Math.max(0, duration - time) / speed);
  const end = new Date(now + remaining * 1000);
  const finish = [end.getHours(), end.getMinutes()].map(n => String(n).padStart(2, '0')).join(':');
  return { remaining, finish };
}
