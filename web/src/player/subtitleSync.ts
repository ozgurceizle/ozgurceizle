import type { SubtitleCue } from './playerUtils';

/** Panelde satır seçilirken geçen zaman, sesin duyulduğu anı değiştirmemeli. */
export function nearbyLines(cues: SubtitleCue[], anchor: number, delay: number) {
  const time = anchor - delay;
  let lo = 0;
  let hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start < time) lo = mid + 1;
    else hi = mid;
  }
  return cues.slice(Math.max(0, lo - 3), lo + 3)
    .filter(cue => Math.abs(cue.start - time) <= 30)
    .map(cue => ({ cue, offset: Math.round((anchor - cue.start) * 100) / 100 }));
}

export function delayLabel(seconds: number) {
  return seconds === 0 ? 'Normal' : `${Math.abs(seconds).toLocaleString('tr-TR')} sn ${seconds > 0 ? 'geç' : 'erken'}`;
}
