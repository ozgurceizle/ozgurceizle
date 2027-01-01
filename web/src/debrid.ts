import {invoke} from '@tauri-apps/api/core';

import {ozellikVar} from './kopruModu';
import {isWebApiEnabled} from './webApi';

/** Desteklenen debrid hizmetleri (arka uçtaki `debrid.rs`). */
export type DebridService = 'realdebrid' | 'alldebrid' | 'premiumize';

export const DEBRID_SERVICES: {value: DebridService; label: string; keyUrl: string}[] = [
  {value: 'realdebrid', label: 'Real-Debrid', keyUrl: 'real-debrid.com/apitoken'},
  {value: 'alldebrid', label: 'AllDebrid', keyUrl: 'alldebrid.com/apikeys'},
  {value: 'premiumize', label: 'Premiumize', keyUrl: 'premiumize.me/account'},
];

export interface DebridConfig {
  service: DebridService;
  token: string;
}

export interface DebridAccount {
  service: string;
  username: string;
  isPremium: boolean;
  expiresAt: number | null;
}

const STORAGE = 'ozgurceizle:debrid';
let sessionConfig: DebridConfig | null = null;

function isService(v: unknown): v is DebridService {
  return DEBRID_SERVICES.some(s => s.value === v);
}

export function debridConfig(): DebridConfig {
  if (sessionConfig) return sessionConfig;
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE) ?? 'null') as Partial<DebridConfig> | null;
    if (raw && isService(raw.service) && typeof raw.token === 'string') return {service: raw.service, token: raw.token};
  } catch {
    /* bozuk kayıt: varsayılana dönülür */
  }
  return {service: 'realdebrid', token: ''};
}

/** Ayarı arka uca bildirir; boş anahtar debridi kapatır. */
export async function syncDebrid(): Promise<void> {
  if (isWebApiEnabled() || !ozellikVar('anahtarlar')) return;
  const {service, token} = debridConfig();
  try {
    await invoke('set_debrid', {service, token});
  } catch {
    /* eski arka uç ya da tarayıcı: debrid yok */
  }
}

export async function setDebrid(config: DebridConfig): Promise<void> {
  try {
    if (config.token) localStorage.setItem(STORAGE, JSON.stringify(config));
    else localStorage.removeItem(STORAGE);
    sessionConfig = null;
  } catch {
    sessionConfig = config;
  }
  await syncDebrid();
}

/** Anahtarı hizmete sorar; geçerliyse hesap bilgisini verir. */
export async function testDebrid(config: DebridConfig): Promise<DebridAccount> {
  return invoke<DebridAccount>('debrid_account', {service: config.service, token: config.token});
}
