/**
 * Kullanıcının IPTV ayarları, profil başına: kendi M3U listeleri ve Xtream
 * girişleri, rehber adresleri, gizlenen gruplar. Giriş bilgileri yalnızca bu
 * cihazda (localStorage) durur; hiçbir yere gönderilmez, yalnızca kullanıcının
 * kendi sunucusuna bağlanırken kullanılır.
 */
import {useSyncExternalStore} from 'react';

import type {IptvSourceInput} from './api';
import {ozellikVar} from './kopruModu';
import {readStorage} from './player/playerUtils';
import {writeStorage} from './storage';

const STORAGE_KEY = 'ozgurceizle.iptv.v1';

export type IptvListConfig =
  | {id: string; name: string; kind: 'm3u'; url: string; text: string; epgUrl: string}
  | {id: string; name: string; kind: 'xtream'; server: string; username: string; password: string; epgUrl: string};

export interface IptvConfig {
  lists: IptvListConfig[];
  /** iptv-org'un herkese açık Türkçe listesi. */
  showPublic: boolean;
  /** Herkese açık liste için elle girilen XMLTV adresi. */
  publicEpgUrl: string;
  /** Hiç gösterilmeyen grup adları (tüm listelerde). */
  hiddenGroups: string[];
}

const DEFAULTS: IptvConfig = {lists: [], showPublic: true, publicEpgUrl: '', hiddenGroups: []};

function isList(v: unknown): v is IptvListConfig {
  const o = v as Record<string, unknown> | null;
  return !!o && typeof o.id === 'string' && typeof o.name === 'string' && (o.kind === 'm3u' || o.kind === 'xtream');
}

// Köprünün sayfasında yalnız herkese açık liste vardır; saklı bir liste ya da gizli grup onu kapatmasın.
let config: IptvConfig = !ozellikVar('iptv') ? DEFAULTS : readStorage<IptvConfig>(
  STORAGE_KEY,
  raw => {
    const v = JSON.parse(raw) as Partial<IptvConfig> | null;
    if (!v || typeof v !== 'object') return undefined;
    return {
      lists: Array.isArray(v.lists) ? v.lists.filter(isList).map(l => ({...l, epgUrl: l.epgUrl ?? ''})) : [],
      showPublic: v.showPublic !== false,
      publicEpgUrl: typeof v.publicEpgUrl === 'string' ? v.publicEpgUrl : '',
      hiddenGroups: Array.isArray(v.hiddenGroups) ? v.hiddenGroups.filter((g): g is string => typeof g === 'string') : [],
    };
  },
  DEFAULTS,
);

const listeners = new Set<() => void>();

function commit(next: IptvConfig) {
  config = next;
  writeStorage(STORAGE_KEY, JSON.stringify(next));
  listeners.forEach(fn => fn());
}

export function getIptvConfig(): IptvConfig {
  return config;
}

export function useIptvConfig(): IptvConfig {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => config,
  );
}

export function newListId(): string {
  return `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export function saveList(list: IptvListConfig) {
  const exists = config.lists.some(l => l.id === list.id);
  commit({...config, lists: exists ? config.lists.map(l => (l.id === list.id ? list : l)) : [...config.lists, list]});
}

export function removeList(id: string) {
  commit({...config, lists: config.lists.filter(l => l.id !== id)});
}

export function setShowPublic(on: boolean) {
  commit({...config, showPublic: on});
}

export function setPublicEpgUrl(url: string) {
  commit({...config, publicEpgUrl: url.trim()});
}

export function setGroupHidden(group: string, hidden: boolean) {
  const rest = config.hiddenGroups.filter(g => g !== group);
  commit({...config, hiddenGroups: hidden ? [group, ...rest] : rest});
}

/** What the backend needs to load a list. */
export function toSource(list: IptvListConfig): IptvSourceInput {
  return list.kind === 'm3u'
    ? list.url.trim()
      ? {kind: 'm3u', url: list.url.trim()}
      : {kind: 'm3u', text: list.text}
    : {kind: 'xtream', server: list.server, username: list.username, password: list.password};
}
