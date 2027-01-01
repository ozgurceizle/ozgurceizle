/**
 * Televizyona gönderme, iki yoldan:
 * - Chromecast / Google TV (cast.rs): uygulama cihaza doğrudan bağlanır.
 * - TV sayfası (tvpage.rs): Samsung, LG gibi televizyonların tarayıcısında
 *   açık duran sayfa uygulamadan komut alır.
 * Burada ikisi tek listede birleşir; gönderim sürerken durum birkaç saniyede
 * bir okunur.
 */
import {useEffect, useSyncExternalStore} from 'react';
import {invoke} from '@tauri-apps/api/core';

import {ozellikVar} from './kopruModu';
import {readStorage, writeStorage} from './player/playerUtils';

export interface CastDevice {
  id: string;
  name: string;
  model: string;
  host: string;
  port: number;
}

/** A TV whose browser has the TV page open. */
export interface TvClient {
  id: string;
  name: string;
  state: string;
  position: number;
  duration: number;
  error: string | null;
}

export type CastTarget = {kind: 'chromecast'; device: CastDevice} | {kind: 'tv'; client: TvClient};

export interface CastStatus {
  active: boolean;
  device: string;
  title: string;
  /** "PLAYING", "PAUSED", "BUFFERING", "LOADING", "IDLE" or "" before the first report. */
  state: string;
  position: number;
  duration: number;
  error: string | null;
}

export interface CastRequest {
  /** One of the proxy's local URLs (http://127.0.0.1:…); Rust turns it into a LAN address. */
  url: string;
  title: string;
  poster?: string;
  isHls: boolean;
  isLive?: boolean;
  startAt?: number;
}

const IDLE: CastStatus = {active: false, device: '', title: '', state: '', position: 0, duration: 0, error: null};

let status: CastStatus = IDLE;
let mode: CastTarget['kind'] = 'chromecast';
const listeners = new Set<() => void>();
let timer: number | null = null;

function publish(next: CastStatus) {
  status = next;
  listeners.forEach(fn => fn());
}

async function refresh() {
  try {
    const next = mode === 'tv' ? await invoke<CastStatus>('tv_page_session') : await invoke<CastStatus>('cast_status');
    publish({...IDLE, ...next});
    if (!next.active) stopPolling();
  } catch {
    stopPolling();
  }
}

function startPolling() {
  if (timer !== null) return;
  timer = window.setInterval(() => void refresh(), 2000);
}

function stopPolling() {
  if (timer !== null) window.clearInterval(timer);
  timer = null;
}

function payload(req: CastRequest) {
  return {
    url: req.url,
    title: req.title,
    poster: req.poster ?? null,
    isHls: req.isHls,
    isLive: req.isLive ?? false,
    startAt: req.startAt ?? 0,
  };
}

export const castApi = {
  discover: () => invoke<CastDevice[]>('cast_discover'),
  tvClients: () => invoke<TvClient[]>('tv_page_clients'),
  play: async (target: CastTarget, req: CastRequest) => {
    if (target.kind === 'tv') {
      await invoke('tv_page_play', {target: target.client.id, ...payload(req)});
    } else {
      await invoke('cast_play', {device: target.device, ...payload(req)});
    }
    mode = target.kind;
    const name = target.kind === 'tv' ? target.client.name : target.device.name;
    publish({...IDLE, active: true, device: name, title: req.title});
    startPolling();
  },
  command: async (action: 'play' | 'pause' | 'stop' | 'seek', seconds?: number) => {
    if (mode === 'tv') await invoke('tv_page_command', {action, seconds: seconds ?? null});
    else await invoke('cast_command', {action, seconds: seconds ?? null});
    void refresh();
  },
};

export function useCastStatus(): CastStatus {
  // A Chromecast session started earlier (e.g. before a reload) is picked up once.
  useEffect(() => {
    if (!ozellikVar('yayinla')) return;
    void invoke<CastStatus>('cast_status')
      .then(s => {
        if (s.active && !status.active) {
          mode = 'chromecast';
          publish(s);
          startPolling();
        }
      })
      .catch(() => {});
  }, []);
  return useSyncExternalStore(
    fn => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => status,
  );
}

/* --------------------------------------------------------------- TV page */

const TV_KEY = 'ozgurceizle.tvPage';

interface TvPageSettings {
  enabled: boolean;
  /** Part of the TV address; keeps others on the network out. */
  code: string;
}

function newCode(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < 6; i += 1) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

let tvSettings: TvPageSettings = readStorage<TvPageSettings>(
  TV_KEY,
  raw => {
    const v = JSON.parse(raw) as Partial<TvPageSettings> | null;
    return v && typeof v.code === 'string' ? {enabled: Boolean(v.enabled), code: v.code} : undefined;
  },
  {enabled: false, code: newCode()},
);
let tvSnapshot: {enabled: boolean; url: string | null; error: string | null} = {
  enabled: tvSettings.enabled,
  url: null,
  error: null,
};
const tvListeners = new Set<() => void>();

function publishTv(patch: Partial<typeof tvSnapshot>) {
  tvSnapshot = {...tvSnapshot, ...patch, enabled: tvSettings.enabled};
  tvListeners.forEach(fn => fn());
}

/** Turns the TV page on or off; when on, its address is published. */
export async function setTvPageEnabled(enabled: boolean): Promise<void> {
  tvSettings = {...tvSettings, enabled};
  writeStorage(TV_KEY, JSON.stringify(tvSettings));
  if (!enabled) {
    void invoke('tv_page_stop').catch(() => {});
    publishTv({url: null});
    return;
  }
  try {
    publishTv({url: await invoke<string>('tv_page_start', {code: tvSettings.code}), error: null});
  } catch (err) {
    publishTv({error: String(err)});
  }
}

let tvStarted = false;
/** Once per app start: reopen the TV page if the user turned it on before. */
export function initTvPage() {
  if (tvStarted) return;
  tvStarted = true;
  if (tvSettings.enabled) void setTvPageEnabled(true);
}

export function useTvPage(): {enabled: boolean; url: string | null; error: string | null} {
  return useSyncExternalStore(
    fn => {
      tvListeners.add(fn);
      return () => {
        tvListeners.delete(fn);
      };
    },
    () => tvSnapshot,
  );
}
