/**
 * IPTV arşivi: kullanıcının kendi listelerindeki filmler ve diziler (Xtream
 * VOD, M3U'daki dosya kayıtları). Öğeler normal katalog öğesi gibi açılır;
 * geçmiş, listeler ve "kaldığın yerden devam" aynen çalışır.
 */
import {useEffect, useSyncExternalStore} from 'react';

import {api, errorText, type IptvVodItem, type MediaItem} from './api';
import {getIptvConfig, toSource, useIptvConfig, type IptvListConfig} from './iptvStore';

export interface IptvLibraryItem extends IptvVodItem {
  /** Id and name of the list it came from. */
  listId: string;
  listName: string;
}

export interface IptvLibraryState {
  items: IptvLibraryItem[];
  /** List name → error text. */
  errors: Record<string, string>;
  isLoading: boolean;
}

let state: IptvLibraryState = {items: [], errors: {}, isLoading: false};
let loadedFor = '';
let pending: Promise<IptvLibraryState> | null = null;
const listeners = new Set<() => void>();

function set(next: IptvLibraryState) {
  state = next;
  listeners.forEach(fn => fn());
}

/** Lists change → the archive is loaded again. */
function signature(lists: IptvListConfig[]): string {
  return JSON.stringify(lists.map(l => (l.kind === 'm3u' ? [l.id, l.url, l.text.length] : [l.id, l.server, l.username])));
}

export function loadIptvLibrary(forceRefresh = false): Promise<IptvLibraryState> {
  const lists = getIptvConfig().lists;
  const sig = signature(lists);
  if (!forceRefresh && sig === loadedFor && !state.isLoading) return Promise.resolve(state);
  if (!forceRefresh && sig === loadedFor && pending) return pending;
  loadedFor = sig;
  set({...state, isLoading: true});
  const run = Promise.all(
    lists.map(list =>
      api
        .iptvVod(toSource(list), forceRefresh)
        .then(items => ({list, items: items.map(i => ({...i, listId: list.id, listName: list.name})), error: ''}))
        .catch(err => ({list, items: [] as IptvLibraryItem[], error: errorText(err)})),
    ),
  ).then(results => {
    const errors: Record<string, string> = {};
    for (const r of results) if (r.error) errors[r.list.name] = r.error;
    const next = {items: results.flatMap(r => r.items), errors, isLoading: false};
    if (loadedFor === sig) set(next);
    return next;
  });
  pending = run;
  return run;
}

export function useIptvLibrary(): IptvLibraryState & {reload: () => void} {
  const snapshot = useSyncExternalStore(
    fn => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => state,
  );
  const {lists} = useIptvConfig();
  useEffect(() => {
    void loadIptvLibrary();
  }, [lists]);
  return {...snapshot, reload: () => void loadIptvLibrary(true)};
}

/**
 * Episodes of an M3U series. History keeps items without episodes, so the
 * series is looked up again in the loaded lists.
 */
export async function resolveIptvSeries(item: MediaItem): Promise<MediaItem | null> {
  const {items} = await loadIptvLibrary();
  const found = items.find(i => i.url === item.url && i.episodes.length > 0);
  if (!found) return null;
  const {group: _group, listId: _listId, listName: _listName, ...rest} = found;
  return {...rest, poster: item.poster || rest.poster};
}
