/**
 * Cihazlar arası taşıma: listeler, izleme geçmişi, takip edilen diziler ve
 * favori kanallar tek bir pakette gider; seçili profilin resmi de eklenir. Alan cihazda mevcut verilerin
 * üstüne yazılmaz, birleştirilir: geçmişte daha yeni olan kalır, listelerde
 * aynı adlı liste birleşir, favoriler toplanır. Ardından sayfa yenilenir.
 */
import {invoke} from '@tauri-apps/api/core';

import {degistirildi, type Silinen} from './esitle/silinen';
import {activeProfile, isDefaultAvatar, MAIN_PROFILE_ID, scopedKey, updateProfile} from './profiles';
import type {AvatarStyle} from './profiles';
import {writeRaw} from './rawStorage';
import {decodeTitleAvatar} from './titleAvatar';

const KEYS = {
  history: 'ozgurceizle.history.v1',
  lists: 'ozgurceizle.lists.v1',
  follow: 'ozgurceizle.follow.v1',
  favorites: 'ozgurceizle.liveFavorites',
} as const;

const FORMAT = 'ozgurceizle-transfer';

interface Packet {
  format: typeof FORMAT;
  version: 1;
  createdAt: number;
  data: Partial<Record<keyof typeof KEYS, unknown>>;
  /** Gönderen profilin resmi (eski sürümlerin paketinde yok). */
  avatar?: {style: AvatarStyle; seed: string};
}

const DRAWN_STYLES: readonly unknown[] = ['adventurer', 'bottts', 'funEmoji', 'lorelei', 'thumbs', 'bigSmile'];

/** Resim yalnızca burada henüz resim seçilmemişse alınır; çocuk profiline film / dizi resmi taşınmaz. */
function applyAvatar(avatar: unknown) {
  const mine = activeProfile();
  const {style, seed} = (avatar && typeof avatar === 'object' ? avatar : {}) as {style?: unknown; seed?: unknown};
  if (!mine || !isDefaultAvatar(mine) || typeof seed !== 'string' || seed.length > 500) return;
  const isPicture = style === 'title' && !mine.maxAge && decodeTitleAvatar(seed) !== null;
  if (isPicture || DRAWN_STYLES.includes(style)) updateProfile(mine.id, {avatarStyle: style as AvatarStyle, avatarSeed: seed});
}

function read(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(scopedKey(key));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function buildPacket(): string {
  const data: Packet['data'] = {};
  for (const [name, key] of Object.entries(KEYS) as [keyof typeof KEYS, string][]) {
    const value = read(key);
    if (value !== null) data[name] = value;
  }
  const packet: Packet = {format: FORMAT, version: 1, createdAt: Date.now(), data};
  const mine = activeProfile();
  if (mine?.avatarStyle && mine.avatarSeed) packet.avatar = {style: mine.avatarStyle, seed: mine.avatarSeed};
  return JSON.stringify(packet);
}

type Rec = Record<string, {updatedAt?: number; checkedAt?: number}>;

function mergeByTime(mine: unknown, theirs: unknown, field: 'updatedAt' | 'checkedAt'): Rec {
  const a = (mine && typeof mine === 'object' ? mine : {}) as Rec;
  const b = (theirs && typeof theirs === 'object' ? theirs : {}) as Rec;
  const out = new Map(Object.entries(a));
  for (const [k, v] of Object.entries(b)) {
    if (!out.get(k) || (v?.[field] ?? 0) > (out.get(k)?.[field] ?? 0)) out.set(k, v);
  }
  return Object.fromEntries(out);
}

interface ListLike {
  id: string;
  name: string;
  createdAt: number;
  entries: {key: string; addedAt: number}[];
}

const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase('tr-TR') === b.trim().toLocaleLowerCase('tr-TR');

function mergeLists(mine: unknown, theirs: unknown): ListLike[] {
  const a = Array.isArray(mine) ? (mine as ListLike[]) : [];
  const b = Array.isArray(theirs) ? (theirs as ListLike[]) : [];
  const out = a.map(l => ({...l, entries: [...l.entries]}));
  for (const list of b) {
    // Same list (same id, e.g. "Sonra izle", or same name): add the missing titles.
    const target = out.find(l => l.id === list.id || sameName(l.name, list.name));
    if (!target) {
      out.push(list);
      continue;
    }
    for (const entry of list.entries) {
      if (!target.entries.some(e => e.key === entry.key)) target.entries.push(entry);
    }
    target.entries.sort((x, y) => y.addedAt - x.addedAt);
  }
  return out;
}

/** Pakette gelip burada olmayanlar. Kullanıcı geri yükledi: eskiden silinmiş olsalar da eşitleme onları yeniden silmez. */
function markRestored(before: Record<keyof typeof KEYS, unknown>, after: {history: Rec; lists: ListLike[]; follow: Rec; favorites: string[]}) {
  const profil = activeProfile()?.id ?? MAIN_PROFILE_ID;
  const mark = (tur: Silinen['tur'], anahtar: string) => degistirildi({tur, profil, anahtar});
  const had = (map: unknown, key: string) => !!map && typeof map === 'object' && Object.hasOwn(map, key);
  for (const key of Object.keys(after.history)) if (!had(before.history, key)) mark('gecmis', key);
  for (const key of Object.keys(after.follow)) if (!had(before.follow, key)) mark('takip', key);
  const lists = Array.isArray(before.lists) ? (before.lists as ListLike[]) : [];
  for (const list of after.lists) {
    const old = lists.find(l => l.id === list.id);
    if (!old) mark('liste', list.id);
    for (const {key} of list.entries) if (!old?.entries.some(e => e.key === key)) mark('oge', JSON.stringify([list.id, key]));
  }
  const favorites = Array.isArray(before.favorites) ? before.favorites : [];
  for (const id of after.favorites) if (!favorites.includes(id)) mark('kanal', id);
}

/** Merges a received packet into this device and returns what came in. Throws on a foreign packet. */
export function applyPacket(raw: string): {titles: number; lists: number} {
  const packet = JSON.parse(raw) as Packet;
  if (packet?.format !== FORMAT || !packet.data) throw new Error('Bu bir Özgürce İzle aktarımı değil');
  const {data} = packet;
  const mine = {history: read(KEYS.history), lists: read(KEYS.lists), follow: read(KEYS.follow), favorites: read(KEYS.favorites)};
  const history = mergeByTime(mine.history, data.history, 'updatedAt');
  const lists = mergeLists(mine.lists, data.lists);
  const follow = mergeByTime(mine.follow, data.follow, 'checkedAt');
  const mineFav = (mine.favorites as string[] | null) ?? [];
  const theirFav = Array.isArray(data.favorites) ? (data.favorites as string[]) : [];
  const favorites = [...new Set([...mineFav, ...theirFav])];
  const merged = {history, lists, follow, favorites};
  markRestored(mine, merged);
  for (const name of Object.keys(KEYS) as (keyof typeof KEYS)[]) {
    if (!writeRaw(scopedKey(KEYS[name]), JSON.stringify(merged[name]))) throw new Error('Cihazda yer kalmadı');
  }
  applyAvatar(packet.avatar);
  return {
    titles: Object.keys((data.history as object | undefined) ?? {}).length,
    lists: Array.isArray(data.lists) ? data.lists.length : 0,
  };
}

/** Saves a backup file to Downloads; returns where it went. */
export function saveBackupFile(): Promise<string> {
  const day = new Date().toISOString().slice(0, 10);
  return invoke<string>('save_backup', {name: `ozgurceizle-yedek-${day}.json`, contents: buildPacket()});
}

export const transferApi = {
  receiveStart: () => invoke<{code: string; address: string}>('transfer_receive_start'),
  receivePoll: () => invoke<string | null>('transfer_receive_poll'),
  receiveStop: () => invoke<void>('transfer_receive_stop'),
  send: (code: string) => invoke<void>('transfer_send', {code, payload: buildPacket()}),
};
