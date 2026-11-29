/**
 * Chromecast'e gönderme: cihaz bulma ve oynatma Rust tarafında (cast.rs);
 * burada komutlar ve gönderim sürerken birkaç saniyede bir okunan durum var.
 */
import {useEffect, useSyncExternalStore} from 'react';
import {invoke} from '@tauri-apps/api/core';

export interface CastDevice {
  id: string;
  name: string;
  model: string;
  host: string;
  port: number;
}

export interface CastStatus {
  active: boolean;
  device: string;
  title: string;
  /** "PLAYING", "PAUSED", "BUFFERING", "IDLE" or "" before the first report. */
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
const listeners = new Set<() => void>();
let timer: number | null = null;

function publish(next: CastStatus) {
  status = next;
  listeners.forEach(fn => fn());
}

async function refresh() {
  try {
    const next = await invoke<CastStatus>('cast_status');
    publish(next);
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

export const castApi = {
  discover: () => invoke<CastDevice[]>('cast_discover'),
  play: async (device: CastDevice, req: CastRequest) => {
    await invoke('cast_play', {
      device,
      url: req.url,
      title: req.title,
      poster: req.poster ?? null,
      isHls: req.isHls,
      isLive: req.isLive ?? false,
      startAt: req.startAt ?? 0,
    });
    publish({...IDLE, active: true, device: device.name, title: req.title});
    startPolling();
  },
  command: async (action: 'play' | 'pause' | 'stop' | 'seek', seconds?: number) => {
    await invoke('cast_command', {action, seconds: seconds ?? null});
    void refresh();
  },
};

export function useCastStatus(): CastStatus {
  // A session started earlier (e.g. before a reload) is picked up once.
  useEffect(() => {
    void invoke<CastStatus>('cast_status')
      .then(s => {
        if (s.active) {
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
