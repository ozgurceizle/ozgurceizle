/**
 * Canlı TV kanalları: herkese açık liste + kullanıcının kendi listeleri, yayın
 * rehberi (şimdi / sonra) ve bu oturumda izlenen kanallar ("son kanala dön").
 *
 * Her liste ayrı yüklenir, gelen hemen görünür (herkese açık listenin
 * denetimi yarım dakika sürebilir). Kullanıcı listelerindeki kanal kimlikleri
 * `listeId:tvg-id` biçimindedir; yenilemede değişmez, favoriler korunur.
 */
import {useEffect, useState, useSyncExternalStore} from 'react';

import {api, errorText} from './api';
import type {LiveChannel, Programme, XtreamAccount} from './api';
import {getIptvConfig, toSource} from './iptvStore';
import type {IptvListConfig} from './iptvStore';

export const PUBLIC_SOURCE = 'public';

interface Part {
  channels: LiveChannel[];
  epgUrl: string;
  account: XtreamAccount | null;
}

interface State {
  /** Kaynak kimliği → yüklenen kanallar. */
  parts: Record<string, Part>;
  loading: string[];
  errors: Record<string, string>;
  channels: LiveChannel[];
  hasStarted: boolean;
}

let state: State = {parts: {}, loading: [], errors: {}, channels: [], hasStarted: false};
const listeners = new Set<() => void>();
const generation: Record<string, number> = {};

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function set(patch: Partial<State>) {
  const next = {...state, ...patch};
  if (patch.parts) {
    // Kullanıcının listeleri önce, herkese açık liste en sonda.
    const order = [...getIptvConfig().lists.map(l => l.id), PUBLIC_SOURCE];
    next.channels = order.flatMap(id => next.parts[id]?.channels ?? []);
  }
  state = next;
  listeners.forEach(fn => fn());
}

async function loadPart(id: string, force: boolean) {
  const gen = (generation[id] = (generation[id] ?? 0) + 1);
  const config = getIptvConfig();
  const list = config.lists.find(l => l.id === id);
  if (id !== PUBLIC_SOURCE && !list) return;
  set({loading: [...state.loading.filter(x => x !== id), id]});
  try {
    let part: Part;
    if (id === PUBLIC_SOURCE) {
      const channels = await api.liveChannels(force);
      part = {channels: channels.map(c => ({...c, source: ''})), epgUrl: config.publicEpgUrl, account: null};
    } else {
      const res = await api.iptvLoad(toSource(list as IptvListConfig), force);
      part = {
        channels: res.channels.map(c => ({...c, id: `${id}:${c.id}`, source: id})),
        epgUrl: list?.epgUrl.trim() || res.epgUrl,
        account: res.account,
      };
    }
    if (gen !== generation[id]) return;
    const errors = {...state.errors};
    delete errors[id];
    set({parts: {...state.parts, [id]: part}, errors, loading: state.loading.filter(x => x !== id)});
    if (part.epgUrl) void loadEpg(part.epgUrl, part.channels, force);
  } catch (err) {
    if (gen !== generation[id]) return;
    set({errors: {...state.errors, [id]: errorText(err)}, loading: state.loading.filter(x => x !== id)});
  }
}

/** Every enabled source; `force` skips the backend caches (the "Yenile" button). */
export function reloadAll(force: boolean) {
  const config = getIptvConfig();
  const ids = [...config.lists.map(l => l.id), ...(config.showPublic ? [PUBLIC_SOURCE] : [])];
  // Drop what is no longer configured.
  const parts = Object.fromEntries(Object.entries(state.parts).filter(([id]) => ids.includes(id)));
  set({parts, hasStarted: true});
  ids.forEach(id => void loadPart(id, force));
}

/** One source again (after it was added or edited). */
export function reloadSource(id: string, force = true) {
  void loadPart(id, force);
}

/** Forget a removed / switched-off source. */
export function dropSource(id: string) {
  generation[id] = (generation[id] ?? 0) + 1;
  const parts = {...state.parts};
  delete parts[id];
  const errors = {...state.errors};
  delete errors[id];
  set({parts, errors, loading: state.loading.filter(x => x !== id)});
}

/** O an yüklü bütün kanallar (hook dışında; yedek adres aramak için). */
export function getLiveChannels(): LiveChannel[] {
  return state.channels;
}

export function useLiveState(): State {
  return useSyncExternalStore(subscribe, () => state);
}

/** Channel list for the pages; the first use in a session loads everything. */
export function useLiveChannels() {
  const s = useLiveState();
  useEffect(() => {
    if (!state.hasStarted) reloadAll(false);
  }, []);
  const errorList = Object.values(s.errors);
  return {
    channels: s.channels,
    isLoading: s.loading.length > 0,
    /** Shown only when nothing loaded at all. */
    error: errorList.length > 0 && s.channels.length === 0 ? errorList.join(' • ') : null,
    reload: () => reloadAll(true),
  };
}

/* ------------------------------------------------------------------ EPG */

import {recordRecentChannel, useRecentChannelIds} from './liveExtras';

let epg: Record<string, Programme[]> = {};
const epgListeners = new Set<() => void>();
let epgVersion = 0;
const epgErrors: Record<string, string> = {};

async function loadEpg(url: string, channels: LiveChannel[], force: boolean) {
  try {
    const found = await api.iptvEpg(
      url,
      channels.map(c => ({id: c.id, tvgId: c.tvgId, names: [c.tvgName, c.name].filter(Boolean)})),
      force,
    );
    epg = {...epg, ...found};
    delete epgErrors[url];
  } catch (err) {
    epgErrors[url] = errorText(err);
  }
  epgVersion += 1;
  epgListeners.forEach(fn => fn());
}

function subscribeEpg(fn: () => void) {
  epgListeners.add(fn);
  return () => {
    epgListeners.delete(fn);
  };
}

/** Bütün kanalların yaklaşan programları (rehber ızgarası için). */
export function useGuide(): Record<string, Programme[]> {
  useSyncExternalStore(subscribeEpg, () => epgVersion);
  return epg;
}

/** Last guide error per address (for the settings dialog). */
export function useEpgErrors(): Record<string, string> {
  useSyncExternalStore(subscribeEpg, () => epgVersion);
  return epgErrors;
}

/** A clock that ticks every half minute (progress bars, "şimdi"). */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now() / 1000), 30_000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

export interface NowNext {
  now: Programme | null;
  next: Programme | null;
  /** 0–100 for `now`. */
  progress: number;
}

export function useNowNext(channelId: string): NowNext | null {
  useSyncExternalStore(subscribeEpg, () => epgVersion);
  const now = useNow();
  const list = epg[channelId];
  if (!list || list.length === 0) return null;
  const index = list.findIndex(p => p.start <= now && now < p.stop);
  const current = index >= 0 ? list[index]! : null;
  const next = list.find(p => p.start >= (current?.stop ?? now)) ?? null;
  if (!current && !next) return null;
  const progress = current ? Math.round(((now - current.start) / Math.max(1, current.stop - current.start)) * 100) : 0;
  return {now: current, next, progress: Math.min(100, Math.max(0, progress))};
}

export function clockLabel(unix: number): string {
  return new Date(unix * 1000).toLocaleTimeString('tr-TR', {hour: '2-digit', minute: '2-digit'});
}

/* --------------------------------------------------- izlenen kanallar */

export interface Played {
  channel: LiveChannel;
  list: LiveChannel[];
}

let played: Played[] = [];
const playedListeners = new Set<() => void>();

/** Called whenever a live channel starts in the player. */
export function recordLivePlay(channel: LiveChannel, list: LiveChannel[]) {
  const last = played[played.length - 1];
  if (last && last.channel.id === channel.id && last.channel.url === channel.url) return;
  played = [...played.filter(p => p.channel.id !== channel.id), {channel, list}].slice(-10);
  recordRecentChannel(channel.id);
  playedListeners.forEach(fn => fn());
}

/** The channel watched before the current one. */
export function previousLive(): Played | null {
  return played.length >= 2 ? played[played.length - 2]! : null;
}

/** The most recently watched channel (for the page's "Son kanal" button). */
export function useLastPlayed(): Played | null {
  const list = useSyncExternalStore(
    fn => {
      playedListeners.add(fn);
      return () => {
        playedListeners.delete(fn);
      };
    },
    () => played,
  );
  // Bu oturumda henüz kanal açılmadıysa önceki oturumun son kanalı (kimliğinden bulunur).
  const channels = useSyncExternalStore(subscribe, () => state.channels);
  const recentIds = useRecentChannelIds();
  if (list.length > 0) return list[list.length - 1]!;
  const lastId = recentIds[recentIds.length - 1];
  const channel = lastId ? channels.find(c => c.id === lastId) : undefined;
  return channel ? {channel, list: channels} : null;
}

/** `tvg-chno` first, else the position in the list (1-based). */
export function channelByNumber(list: LiveChannel[], n: number): LiveChannel | null {
  return list.find(c => c.chno === n) ?? (n >= 1 && n <= list.length ? list[n - 1]! : null);
}
