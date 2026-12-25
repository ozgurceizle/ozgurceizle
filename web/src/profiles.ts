/**
 * Profiller ("Kim izliyor?"). Her profilin izleme geçmişi, listeleri,
 * favorileri, takip ettiği diziler, istatistikleri ve favori kanalları ayrıdır.
 *
 * Kişisel veriler localStorage'da profil ekiyle (`anahtar@profilId`) tutulur.
 * İlk profil ("main") eski anahtarları ekisiz kullanır: profiller gelmeden
 * önceki geçmiş ve listeler kaybolmadan ona ait olur.
 *
 * Bu dosya bilerek hiçbir uygulama modülünü içe aktarmaz: profil seçilmeden
 * önce mağazalar (history, lists…) yüklenmemeli (bkz. main.tsx).
 */
import {useSyncExternalStore} from 'react';

const PROFILES_KEY = 'ozgurceizle.profiles.v1';
/** Seçili profil yalnızca bu oturumda hatırlanır: birden çok profil varsa her açılışta "Kim izliyor?" sorulur. */
const ACTIVE_KEY = 'ozgurceizle.activeProfile';
export const MAIN_PROFILE_ID = 'main';
export const MAX_PROFILES = 6;

/** Profile özel anahtarlar; geri kalan ayarlar (kalite, panik tuşu…) cihaz geneli. */
const SCOPED_KEYS = new Set([
  'ozgurceizle.history.v1',
  'ozgurceizle.scenes.v1',
  'ozgurceizle.lists.v1',
  'ozgurceizle.follow.v1',
  'ozgurceizle.stats.v1',
  'ozgurceizle.liveFavorites',
  'ozgurceizle.iptv.v1',
  // Beğendim / izlendi işaretleri, dizi başına dublaj-altyazı tercihi ve son aramalar da kişiseldir.
  'ozgurceizle.tastes.v1',
  'ozgurceizle.audioPref.v1',
  'ozgurceizle.recentSearches.v1',
  // Son oynatma hızı (film / dizi / canlı ayrı).
  'ozgurceizle.playbackRate.v1',
  // Altyazı görünümü, kalite sınırı ve dil / bildirim tercihleri de profil başına.
  'ozgurceizle:subtitle-style',
  'ozgurceizle.maxVideoHeight',
  'ozgurceizle.profileSettings.v1',
  'ozgurceizle.people.v1',
  'ozgurceizle.liveHidden.v1',
  'ozgurceizle.liveRecent.v1',
  'ozgurceizle.liveReminders.v1',
]);

export type AvatarStyle = 'adventurer' | 'bottts' | 'funEmoji' | 'lorelei' | 'thumbs' | 'bigSmile';

export interface Profile {
  id: string;
  name: string;
  avatarStyle: AvatarStyle;
  avatarSeed: string;
  createdAt: number;
  /** Profile girerken sorulan PIN'in özeti (SHA-256). */
  pin?: string;
  /** Çocuk profili: bu yaşın üstündeki içerik gizlenir (7, 13, 16). */
  maxAge?: number;
  /** Günlük izleme sınırı (dakika). */
  dailyMinutes?: number;
  /** Yatma saati ("21:30"): bu saatten sabaha kadar izlenemez. */
  bedtime?: string;
}

export type ProfileExtras = Pick<Profile, 'pin' | 'maxAge' | 'dailyMinutes' | 'bedtime'>;

/** PIN düz metin olarak saklanmaz; cihazdaki kayıtta yalnızca özeti durur. */
export async function hashPin(pin: string): Promise<string> {
  const data = new TextEncoder().encode(`ozgurceizle:${pin}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function read<T>(storage: Storage | undefined, key: string): T | null {
  try {
    const raw = storage?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(storage: Storage | undefined, key: string, value: unknown) {
  try {
    if (value === null) storage?.removeItem(key);
    else storage?.setItem(key, JSON.stringify(value));
  } catch {
    /* gizli mod / kota */
  }
}

const local = typeof window !== 'undefined' ? window.localStorage : undefined;
const session = typeof window !== 'undefined' ? window.sessionStorage : undefined;

function defaults(): Profile[] {
  return [{id: MAIN_PROFILE_ID, name: 'Ben', avatarStyle: 'adventurer', avatarSeed: 'ozgurce-1', createdAt: 0}];
}

let profiles: Profile[] = (() => {
  const saved = read<Profile[]>(local, PROFILES_KEY);
  if (!Array.isArray(saved)) return defaults();
  const valid = saved.filter(p => typeof p?.id === 'string' && p.id.length > 0 && typeof p.name === 'string');
  return valid.some(p => p.id === MAIN_PROFILE_ID) ? valid : defaults();
})();
const PICKER_KEY = 'ozgurceizle.profilePicker';

/**
 * Tek profil varken "Kim izliyor?" sorulmaz, doğrudan o profil açılır.
 * Ayardan açılırsa tek profilde de her açılışta sorulur.
 */
export function alwaysAskProfile(): boolean {
  return read<boolean>(local, PICKER_KEY) === true;
}

export function setAlwaysAskProfile(on: boolean) {
  write(local, PICKER_KEY, on ? true : null);
}

/** Açılışta seçim ekranı atlanıp doğrudan PIN'i sorulacak profil (tek ve PIN'li profil). */
let startupPin: Profile | null = null;

let activeId: string | null = (() => {
  const id = read<string>(session, ACTIVE_KEY);
  if (id && profiles.some(p => p.id === id)) return id;
  // "Profil değiştir" seçim ekranını bir kez açar; böylece tek profilde de ikinci profil eklenebilir.
  const switching = read<boolean>(session, `${PICKER_KEY}.now`) === true;
  write(session, `${PICKER_KEY}.now`, null);
  if (profiles.length !== 1 || switching || alwaysAskProfile()) return null;
  const only = profiles[0]!;
  // PIN'li profil kendiliğinden açılmaz: seçim ekranı atlanır ama PIN yine sorulur.
  if (only.pin) {
    startupPin = only;
    return null;
  }
  return only.id;
})();

/** Tek profil PIN'liyse açılışta doğrudan PIN'i sorulacak profil; yoksa null. */
export function startupPinProfile(): Profile | null {
  return startupPin;
}

const listeners = new Set<() => void>();
function emit() {
  listeners.forEach(fn => fn());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function commit(next: Profile[]) {
  profiles = next;
  write(local, PROFILES_KEY, next);
  emit();
}

/* ------------------------------------------------------------ anahtarlar */

/** Kişisel veri anahtarını seçili profile göre döndürür. */
export function scopedKey(key: string): string {
  if (!SCOPED_KEYS.has(key)) return key;
  const id = activeId ?? MAIN_PROFILE_ID;
  return id === MAIN_PROFILE_ID ? key : `${key}@${id}`;
}

/* ---------------------------------------------------------------- okuma */

export function getProfiles(): Profile[] {
  return profiles;
}

/** Seçili profil (hook dışında okumak için). */
export function activeProfile(): Profile | null {
  return profiles.find(p => p.id === activeId) ?? null;
}

export function useProfiles(): Profile[] {
  return useSyncExternalStore(subscribe, () => profiles);
}

export function useActiveProfile(): Profile | null {
  const id = useSyncExternalStore(subscribe, () => activeId);
  const all = useProfiles();
  return all.find(p => p.id === id) ?? null;
}

/* ---------------------------------------------------------------- yazma */

/** Profili seçer. Uygulama modülleri ilk kez bundan sonra yüklenir. */
export function selectProfile(id: string) {
  if (!profiles.some(p => p.id === id)) return;
  activeId = id;
  write(session, ACTIVE_KEY, id);
  emit();
}

/**
 * Profil değiştirir. Mağazalar modül yüklenirken okunduğu için temiz bir
 * başlangıç gerekir: sayfa yeniden yüklenir ve "Kim izliyor?" açılır.
 */
export function switchProfile() {
  write(session, ACTIVE_KEY, null);
  write(session, `${PICKER_KEY}.now`, true);
  window.location.reload();
}

export function createProfile(name: string, avatarStyle: AvatarStyle, avatarSeed: string, extras: ProfileExtras = {}): Profile | null {
  if (profiles.length >= MAX_PROFILES) return null;
  const profile: Profile = {
    id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim().slice(0, 24) || 'Yeni profil',
    avatarStyle,
    avatarSeed,
    createdAt: Date.now(),
    ...extras,
  };
  commit([...profiles, profile]);
  return profile;
}

export function updateProfile(id: string, patch: Partial<Pick<Profile, 'name' | 'avatarStyle' | 'avatarSeed'> & ProfileExtras>) {
  commit(
    profiles.map(p =>
      p.id === id ? {...p, ...patch, name: (patch.name ?? p.name).trim().slice(0, 24) || p.name} : p,
    ),
  );
}

/** Profili ve ona ait tüm kişisel verileri siler. Ana profil silinemez. */
export function deleteProfile(id: string) {
  if (id === MAIN_PROFILE_ID) return;
  for (const key of SCOPED_KEYS) {
    try {
      local?.removeItem(`${key}@${id}`);
    } catch {
      /* noop */
    }
  }
  commit(profiles.filter(p => p.id !== id));
}
