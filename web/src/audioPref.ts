/**
 * Dublaj / altyazı tercihi: kaynak listesi tercih edilen ses türü önde
 * gelecek şekilde sıralanır. Bir dizide seçilen tür hatırlanır, sonraki
 * bölümlerde (otomatik geçişte de) önce o açılır; yoksa ayardaki tercih.
 */
import type {StreamResult, StreamVariant} from './api';
import {scopedKey} from './profiles';
import {getSettings} from './settings';

export type AudioKind = 'Dublaj' | 'Altyazılı';

const KEY = 'ozgurceizle.audioPref.v1';

export function audioKindOf(label: string): AudioKind | null {
  if (/dublaj|dub|dual/i.test(label)) return 'Dublaj';
  if (/altyaz|sub/i.test(label)) return 'Altyazılı';
  return null;
}

function readMap(): Record<string, AudioKind> {
  try {
    const raw = window.localStorage.getItem(scopedKey(KEY));
    const saved = raw ? JSON.parse(raw) : null;
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}

/** Dizide seçilen ses türünü hatırlar. */
export function rememberAudio(seriesUrl: string, variant: StreamVariant | undefined) {
  const kind = variant ? audioKindOf(variant.label) : null;
  if (!kind) return;
  const map = readMap();
  if (map[seriesUrl] === kind) return;
  map[seriesUrl] = kind;
  try {
    window.localStorage.setItem(scopedKey(KEY), JSON.stringify(map));
  } catch {
    /* kota */
  }
}

function preferred(seriesUrl: string | null): AudioKind | null {
  if (seriesUrl) {
    const remembered = readMap()[seriesUrl];
    if (remembered === 'Dublaj' || remembered === 'Altyazılı') return remembered;
  }
  const {audio} = getSettings();
  return audio === 'dub' ? 'Dublaj' : audio === 'sub' ? 'Altyazılı' : null;
}

/** Tercih edilen ses türündeki kaynakları öne alır; kendi aralarındaki sıra korunur. */
export function preferAudio(stream: StreamResult | null, seriesUrl: string | null): StreamResult | null {
  if (!stream) return stream;
  const want = preferred(seriesUrl);
  if (!want || stream.sources.length < 2) return stream;
  const first = stream.sources.filter(s => audioKindOf(s.label) === want);
  if (first.length === 0 || first.length === stream.sources.length) return stream;
  return {...stream, sources: [...first, ...stream.sources.filter(s => audioKindOf(s.label) !== want)]};
}
