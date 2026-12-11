import {useSyncExternalStore} from 'react';
import {invoke} from '@tauri-apps/api/core';

/**
 * Eklenti depoları. Uygulama yalnız yasal kaynaklarla gelir; öteki kaynaklar
 * kullanıcının eklediği depolardan yüklenen eklentilerdir. Bir depo, eklenti
 * listesini veren bir JSON dosyasıdır:
 *
 *   {
 *     "name": "Depo adı",
 *     "plugins": [
 *       {"id": "ornek", "name": "Örnek", "version": "1.0.0",
 *        "url": "https://…/ornek.js", "supportsSeries": true,
 *        "description": "…"}
 *     ]
 *   }
 *
 * Eklenti biçimi: docs/eklentiler.md.
 */

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  url: string;
  supportsSeries: boolean;
  description?: string;
}

export interface PluginRepo {
  url: string;
  name: string;
  plugins: PluginInfo[];
  /** Eklenti kimliği → açık mı. Yeni eklentiler kapalı gelir. */
  enabled: Record<string, boolean>;
  updatedAt: number;
}

interface FetchResponse {
  status: number;
  url: string;
  text: string;
}

const REPOS_KEY = 'ozgurceizle.pluginRepos.v1';
const CODE_PREFIX = 'ozgurceizle.pluginCode.';
const ID_RE = /^[a-z0-9-]{2,40}$/;

function readRepos(): PluginRepo[] {
  try {
    const raw = localStorage.getItem(REPOS_KEY);
    const list = raw ? (JSON.parse(raw) as PluginRepo[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

let repos: PluginRepo[] = readRepos();
const listeners = new Set<() => void>();

function commit(next: PluginRepo[]) {
  repos = next;
  try {
    localStorage.setItem(REPOS_KEY, JSON.stringify(next));
  } catch {
    // Depolama doluysa yalnız bu oturumda geçerli kalır.
  }
  listeners.forEach(fn => fn());
}

export function subscribePlugins(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getRepos(): PluginRepo[] {
  return repos;
}

export function usePluginRepos(): PluginRepo[] {
  return useSyncExternalStore(subscribePlugins, getRepos, getRepos);
}

/** Uygulamanın denetlediği tek internet kapısı (yerel ağ kapalı). */
export async function hostFetch(request: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<FetchResponse> {
  return invoke<FetchResponse>('plugin_fetch', {request});
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** Depo dosyasını okur ve doğrular; geçersiz eklentileri atar. */
export function parseManifest(text: string, repoUrl: string): Omit<PluginRepo, 'enabled' | 'updatedAt'> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Depo dosyası geçerli bir JSON değil.');
  }
  const obj = data as {name?: unknown; plugins?: unknown};
  if (!obj || !Array.isArray(obj.plugins)) throw new Error('Depo dosyasında "plugins" listesi yok.');
  const seen = new Set<string>();
  const plugins: PluginInfo[] = [];
  for (const raw of obj.plugins as Array<Record<string, unknown>>) {
    const id = cleanText(raw?.id, 40);
    let url = cleanText(raw?.url, 500);
    if (!ID_RE.test(id) || seen.has(id) || !url) continue;
    try {
      url = new URL(url, repoUrl).toString();
    } catch {
      continue;
    }
    if (!/^https?:/.test(url)) continue;
    seen.add(id);
    plugins.push({
      id,
      name: cleanText(raw.name, 40) || id,
      version: cleanText(raw.version, 20) || '0',
      url,
      supportsSeries: raw.supportsSeries === true,
      description: cleanText(raw.description, 200) || undefined,
    });
  }
  return {url: repoUrl, name: cleanText(obj.name, 60) || new URL(repoUrl).host, plugins};
}

async function loadManifest(url: string) {
  const res = await hostFetch({url});
  if (res.status < 200 || res.status >= 300) throw new Error(`Depo açılamadı (HTTP ${res.status}).`);
  return parseManifest(res.text, res.url || url);
}

export async function addRepo(rawUrl: string): Promise<PluginRepo> {
  const url = rawUrl.trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('Depo adresi http(s):// ile başlamalı.');
  if (repos.some(r => r.url === url)) throw new Error('Bu depo zaten ekli.');
  const manifest = await loadManifest(url);
  const repo: PluginRepo = {...manifest, url, enabled: {}, updatedAt: Date.now()};
  commit([...repos, repo]);
  return repo;
}

export function removeRepo(url: string) {
  const repo = repos.find(r => r.url === url);
  repo?.plugins.forEach(p => forgetCode(p.id));
  commit(repos.filter(r => r.url !== url));
}

export function setPluginEnabled(repoUrl: string, id: string, on: boolean) {
  commit(repos.map(r => (r.url === repoUrl ? {...r, enabled: {...r.enabled, [id]: on}} : r)));
}

/** Depoları yeniden okur (yeni eklentiler, sürümler). Açık/kapalı seçimleri korunur. */
export async function refreshRepos(): Promise<string[]> {
  const errors: string[] = [];
  const next = await Promise.all(
    repos.map(async repo => {
      try {
        const manifest = await loadManifest(repo.url);
        return {...repo, ...manifest, url: repo.url, updatedAt: Date.now()};
      } catch (err) {
        errors.push(`${repo.name}: ${err instanceof Error ? err.message : String(err)}`);
        return repo;
      }
    }),
  );
  commit(next);
  return errors;
}

/** Açık eklentiler; aynı kimlik iki depoda varsa ilk eklenen geçerli. */
export function enabledPlugins(list: PluginRepo[] = repos): PluginInfo[] {
  const seen = new Set<string>();
  const out: PluginInfo[] = [];
  for (const repo of list) {
    for (const plugin of repo.plugins) {
      if (!repo.enabled[plugin.id] || seen.has(plugin.id)) continue;
      seen.add(plugin.id);
      out.push(plugin);
    }
  }
  return out;
}

function forgetCode(id: string) {
  try {
    localStorage.removeItem(CODE_PREFIX + id);
  } catch {
    // önemsiz
  }
}

/** Eklenti kodu: aynı sürümse önbellekten, değilse depodan. */
export async function pluginCode(plugin: PluginInfo): Promise<string> {
  const key = CODE_PREFIX + plugin.id;
  try {
    const cached = JSON.parse(localStorage.getItem(key) || 'null') as {version: string; url: string; code: string} | null;
    if (cached && cached.version === plugin.version && cached.url === plugin.url && cached.code) return cached.code;
  } catch {
    // bozuk önbellek: yeniden indir
  }
  const res = await hostFetch({url: plugin.url});
  if (res.status < 200 || res.status >= 300) throw new Error(`${plugin.name} indirilemedi (HTTP ${res.status}).`);
  if (res.text.length > 1_000_000) throw new Error(`${plugin.name} çok büyük.`);
  try {
    localStorage.setItem(key, JSON.stringify({version: plugin.version, url: plugin.url, code: res.text}));
  } catch {
    // Yer yoksa her açılışta indirilir.
  }
  return res.text;
}
