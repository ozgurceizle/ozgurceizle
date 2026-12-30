import type {MediaItem} from '../../api';
import {withoutKnown} from '../../library';

type Compare = (a: MediaItem, b: MediaItem) => number;

/**
 * `mergeTitles` ile aynı liste, ama öncekini hatırlar: tam katalog uzadıkça yalnız yeni
 * gelen sayfa kaynaklarla karşılaştırılır. Binlerce içerikten sonra her sayfada
 * listenin tamamını eşleştirmek zayıf TV'de kareleri düşürüyordu.
 */
export function growingMerge() {
  let local: MediaItem[] = [];
  let remote: MediaItem[] = [];
  let rest: MediaItem[] = [];
  return (nextLocal: MediaItem[], nextRemote: MediaItem[], compare?: Compare, isDone = true): MediaItem[] => {
    const grew = nextLocal === local && nextRemote.length >= remote.length
      && nextRemote[0] === remote[0] && nextRemote[remote.length - 1] === remote[remote.length - 1];
    if (!grew) rest = withoutKnown(nextLocal, nextRemote);
    else if (nextRemote.length > remote.length) rest = [...rest, ...withoutKnown(nextLocal, nextRemote.slice(remote.length))];
    local = nextLocal;
    remote = nextRemote;
    if (!rest.length) return local;
    if (!compare) return [...local, ...rest];
    const out: MediaItem[] = [];
    let next = 0;
    for (const item of rest) {
      while (next < local.length && compare(local[next]!, item) <= 0) out.push(local[next++]!);
      out.push(item);
    }
    return isDone ? [...out, ...local.slice(next)] : out;
  };
}
