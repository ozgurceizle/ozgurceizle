/**
 * Profiller ("Kim izliyor?"). Her profilin izleme geçmişi, listeleri,
 * favorileri, takip ettiği diziler, istatistikleri ve favori kanalları ayrıdır.
 *
 * Kişisel veriler localStorage'da profil ekiyle (`anahtar@profilId`) tutulur.
 * İlk profil ("main") eski anahtarları ekisiz kullanır: profiller gelmeden
 * önceki geçmiş ve listeler kaybolmadan ona ait olur.
 *
 * Bu dosya bilerek (`silinen` ve `rawStorage` dışında) hiçbir uygulama modülünü içe aktarmaz: profil seçilmeden
 * önce mağazalar (history, lists…) yüklenmemeli (bkz. main.tsx).
 */
import {useSyncExternalStore} from 'react';

import {degistirildi, silindi} from './esitle/silinen';
import {writeRaw} from './rawStorage';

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

/** `title`: film / dizi resmi; `avatarSeed` görselin kaynağını anlatır (bkz. titleAvatar.ts). Diğerleri üretilen çizimler. */
export type AvatarStyle = 'adventurer' | 'bottts' | 'funEmoji' | 'lorelei' | 'thumbs' | 'bigSmile' | 'title';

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
  /** Daha önce kullanılan resimler, en yenisi başta. */
  recentAvatars?: RecentAvatar[];
}

export interface RecentAvatar {
  style: AvatarStyle;
  seed: string;
  /** Seçildiği sıradaki yaş sınırı; sınırsızsa yok. */
  maxAge?: number;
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

const DEFAULT_SEED = 'ozgurce-1';

function defaults(): Profile[] {
  return [{id: MAIN_PROFILE_ID, name: 'Ben', avatarStyle: 'adventurer', avatarSeed: DEFAULT_SEED, createdAt: 0}];
}

/** Resmi hiç seçilmemiş ilk profil mi? */
export function isDefaultAvatar(profile: Profile): boolean {
  return !profile.avatarSeed || (profile.avatarStyle === 'adventurer' && profile.avatarSeed === DEFAULT_SEED);
}

let profiles: Profile[] = (() => {
  const saved = read<Profile[]>(local, PROFILES_KEY);
  if (!Array.isArray(saved)) return defaults();
  const valid = saved.filter(p => typeof p?.id === 'string' && p.id.length > 0 && typeof p.name === 'string');
  return valid.some(p => p.id === MAIN_PROFILE_ID) ? valid : defaults();
})();

/** Süren taşıma ({from, to}): veri yeni kimliğe kopyalanıyor. */
const MOVE_KEY = 'ozgurceizle.profiles.tasima';

/** Yeni kimlik profil listesine girdiyse kaynağın, girmediyse yarım kopyanın verisi silinir. */
function finishMove() {
  const move = read<{from: string; to: string}>(local, MOVE_KEY);
  // Okunamayan profil listesi taşımanın bitip bitmediğini söylemez: veri durur.
  if (!move?.from || !move.to || !Array.isArray(read(local, PROFILES_KEY))) return;
  dropData(profiles.some(p => p.id === move.to) ? move.from : move.to);
  write(local, MOVE_KEY, null);
}
finishMove();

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

/** Seçim ekranı doğrudan profil düzenlemeyle açılsın (TV Ayarları'ndan gelindi). */
let managing = false;
export const startsManaging = () => managing;

let activeId: string | null = (() => {
  const id = read<string>(session, ACTIVE_KEY);
  if (id && profiles.some(p => p.id === id)) return id;
  // "Profil değiştir" seçim ekranını bir kez açar; böylece tek profilde de ikinci profil eklenebilir.
  const asked = read<boolean | 'manage'>(session, `${PICKER_KEY}.now`);
  const switching = !!asked;
  managing = asked === 'manage';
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
export function subscribeProfiles(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function commit(next: Profile[]) {
  profiles = next;
  writeRaw(PROFILES_KEY, JSON.stringify(next));
  emit();
}

/* ------------------------------------------------------------ anahtarlar */

/** Kişisel veri anahtarını seçili profile göre döndürür. */
export function scopedKey(key: string): string {
  if (!SCOPED_KEYS.has(key)) return key;
  return profileKey(key, activeId ?? MAIN_PROFILE_ID);
}

export function profileKey(key: string, id: string): string {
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
  return useSyncExternalStore(subscribeProfiles, () => profiles);
}

export function useActiveProfile(): Profile | null {
  const id = useSyncExternalStore(subscribeProfiles, () => activeId);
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
  openPicker(true);
}

/** "Kim izliyor?" ekranını düzenleme halinde açar. */
export function manageProfiles() {
  openPicker('manage');
}

function openPicker(how: true | 'manage') {
  write(session, ACTIVE_KEY, null);
  write(session, `${PICKER_KEY}.now`, how);
  window.location.reload();
}

export function createProfile(name: string, avatarStyle: AvatarStyle, avatarSeed: string, extras: ProfileExtras = {}): Profile | null {
  if (profiles.length >= MAX_PROFILES) return null;
  const profile: Profile = {
    id: newProfileId(),
    name: name.trim().slice(0, 24) || 'Yeni profil',
    avatarStyle,
    avatarSeed,
    createdAt: Date.now(),
    ...extras,
  };
  commit([...profiles, profile]);
  return profile;
}

const MAX_RECENT_AVATARS = 12;

/** Resim değişiyorsa eskisi "Son kullanılanlar"a girer; hiç seçilmemiş ilk resim girmez. */
function recentAvatarsAfter(p: Profile, patch: Partial<Profile>): RecentAvatar[] | undefined {
  const style = patch.avatarStyle ?? p.avatarStyle;
  const seed = patch.avatarSeed ?? p.avatarSeed;
  if (style === p.avatarStyle && seed === p.avatarSeed) return p.recentAvatars;
  const old: RecentAvatar[] = isDefaultAvatar(p)
    ? []
    : [{style: p.avatarStyle, seed: p.avatarSeed, ...(p.maxAge ? {maxAge: p.maxAge} : {})}];
  const rest = (p.recentAvatars ?? []).filter(
    r => !(r.style === style && r.seed === seed) && !(r.style === p.avatarStyle && r.seed === p.avatarSeed),
  );
  const next = [...old, ...rest].slice(0, MAX_RECENT_AVATARS);
  return next.length ? next : undefined;
}

/** Profilin bu yaş sınırıyla yeniden seçebileceği eski resimler (daha gevşek sınırda seçilmiş film / dizi resmi çıkmaz). */
export function recentAvatarsFor(profile: Profile | null, maxAge: number): RecentAvatar[] {
  const all = Array.isArray(profile?.recentAvatars) ? profile.recentAvatars : [];
  return all.filter(r => r.style !== 'title' || !maxAge || (!!r.maxAge && r.maxAge <= maxAge));
}

export function updateProfile(id: string, patch: Partial<Pick<Profile, 'name' | 'avatarStyle' | 'avatarSeed'> & ProfileExtras>) {
  const old = profiles.find(p => p.id === id);
  if (!old) return;
  const next = {...old, ...patch, recentAvatars: recentAvatarsAfter(old, patch), name: (patch.name ?? old.name).trim().slice(0, 24) || old.name};
  const changed = (Object.keys(SYNCED) as (keyof typeof SYNCED)[]).filter(field => next[field] !== old[field]).map(field => SYNCED[field]);
  if (changed.length) degistirildi({tur: 'profil', profil: '', anahtar: id, alanlar: changed});
  commit(profiles.map(p => (p === old ? next : p)));
}

/** Profilin eşitlenen alanları (bkz. esitle/kopru.ts). */
const SYNCED = {name: 'ad', avatarStyle: 'r', avatarSeed: 'r', maxAge: 'y', dailyMinutes: 's', bedtime: 'u'} as const;

function dropData(id: string) {
  for (const key of SCOPED_KEYS) {
    try {
      local?.removeItem(profileKey(key, id));
    } catch {
      /* noop */
    }
  }
}

/** Profili ve ona ait tüm kişisel verileri siler. Ana profil silinemez. */
export function deleteProfile(id: string) {
  if (id === MAIN_PROFILE_ID) return;
  silindi({tur: 'profil', profil: '', anahtar: id});
  dropData(id);
  commit(profiles.filter(p => p.id !== id));
}

/* ------------------------------------------------------------ eşitleme */

/** Öteki cihazlardan gelen profil listesi; listede kalmayanların verisi silinir. Yazılamazsa hiçbir şey değişmez ve false döner. */
export function replaceProfiles(next: Profile[]): boolean {
  if (!writeRaw(PROFILES_KEY, JSON.stringify(next))) return false;
  const gone = profiles.filter(({id}) => id !== MAIN_PROFILE_ID && !next.some(p => p.id === id));
  profiles = next;
  gone.forEach(({id}) => dropData(id));
  emit();
  return true;
}

/**
 * Profilin kişisel verisini yeni kimliğe taşır. Kaynak, kopya ve yeni profil listesi yazılmadan
 * silinmez; yer yetmezse her şey eski halinde kalır ve false döner. Yarıda ölürse açılışta `finishMove` toplar.
 */
function moveProfile(from: string, to: string, next: Profile[]): boolean {
  // Hiç değişmemiş liste depoda olmayabilir; açılışta `finishMove` taşımanın bittiğini listeden anlar.
  if (!writeRaw(PROFILES_KEY, JSON.stringify(profiles)) || !writeRaw(MOVE_KEY, JSON.stringify({from, to}))) return false;
  dropData(to);
  const moved = [...SCOPED_KEYS].every(key => {
    const value = local?.getItem(profileKey(key, from)) ?? null;
    return value === null || writeRaw(profileKey(key, to), value);
  }) && writeRaw(PROFILES_KEY, JSON.stringify(next));
  if (moved) {
    profiles = next;
    if (activeId === from) {
      activeId = to;
      write(session, ACTIVE_KEY, to);
    }
  }
  finishMove();
  if (moved) emit();
  return moved;
}

/** Bu cihazdaki profil, kimliği ve bilgisiyle `to` olur. */
export function renameProfileId(from: string, to: Profile): boolean {
  return moveProfile(from, to.id, profiles.map(p => (p.id === from ? to : p)));
}

export const newProfileId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * İlk profili, verisiyle birlikte ayrı bir profile taşır; ilk profil boş kalır. Adı konmamışsa `name`
 * verilir. `id` ile yeniden çağrılırsa bir daha taşımaz.
 */
export function splitMainProfile(name: string, id = newProfileId()): boolean {
  if (profiles.some(p => p.id === id)) return true;
  const main = profiles.find(p => p.id === MAIN_PROFILE_ID)!;
  return moveProfile(MAIN_PROFILE_ID, id, [
    ...defaults(), ...profiles.filter(p => p !== main), {...main, id, createdAt: Date.now(), name: main.name === 'Ben' ? name : main.name},
  ]);
}
