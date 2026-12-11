import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';

import {enabledPlugins, getRepos, hostFetch, pluginCode, subscribePlugins} from './pluginStore';
import type {PluginInfo} from './pluginStore';

/**
 * Eklentileri çalıştırır: her eklenti kendi Web Worker'ında. Worker açılırken
 * tarayıcının ağ araçları silinir; eklenti internete yalnız `host.fetch`
 * (Rust'taki plugin_fetch, yerel ağ kapalı) ile çıkabilir. Uygulama
 * komutlarına (Tauri IPC) worker'dan erişim yoktur.
 *
 * Rust toplayıcısı bir eklentiye iş verince `plugin-call` olayı gelir; sonuç
 * `plugin_reply` ile döner.
 */

/** Toplayıcı eklentileri bunlar değişince yeniden okur. */
export const PROVIDERS_CHANGED = 'ozgurceizle:providers-changed';

const CALL_TIMEOUT_MS = 25_000;
const METHODS = new Set(['search', 'popular', 'details', 'stream']);

/** Eklenti kodundan önce çalışır. */
const BOOTSTRAP = `
'use strict';
const __post = self.postMessage.bind(self);
const __pending = new Map();
let __seq = 0;
let __plugin = null;
for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'Worker', 'SharedWorker', 'indexedDB', 'caches', 'BroadcastChannel']) {
  // Prototip zincirinin her basamağında kapat (WorkerGlobalScope.prototype.fetch gibi).
  for (let o = self; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    try { Object.defineProperty(o, name, {value: undefined, configurable: false, writable: false}); } catch (e) {}
  }
}
self.host = Object.freeze({
  fetch(url, options) {
    const o = options || {};
    return new Promise((resolve, reject) => {
      const id = ++__seq;
      __pending.set(id, {resolve, reject});
      __post({type: 'fetch', id, request: {url: String(url), method: o.method, headers: o.headers, body: o.body}});
    });
  },
  log(...args) { __post({type: 'log', text: args.map(String).join(' ').slice(0, 500)}); },
});
self.registerPlugin = (plugin) => { __plugin = plugin; };
self.onmessage = async (event) => {
  const m = event.data || {};
  if (m.type === 'fetched') {
    const p = __pending.get(m.id);
    if (!p) return;
    __pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error)); else p.resolve(m.response);
    return;
  }
  if (m.type === 'call') {
    try {
      const fn = __plugin && __plugin[m.method];
      const value = typeof fn === 'function' ? await fn.call(__plugin, m.arg) : null;
      __post({type: 'result', callId: m.callId, value: value === undefined ? null : JSON.parse(JSON.stringify(value))});
    } catch (err) {
      __post({type: 'result', callId: m.callId, value: null, error: String(err && err.message || err)});
    }
  }
};
`;

interface Running {
  plugin: PluginInfo;
  worker: Worker;
  url: string;
  /** callId → bitir. */
  waiting: Map<number, (value: unknown) => void>;
}

const running = new Map<string, Running>();
let syncing: Promise<void> = Promise.resolve();

function stop(id: string) {
  const r = running.get(id);
  if (!r) return;
  r.worker.terminate();
  URL.revokeObjectURL(r.url);
  r.waiting.forEach(done => done(null));
  running.delete(id);
}

function start(plugin: PluginInfo, code: string): Running {
  const url = URL.createObjectURL(new Blob([BOOTSTRAP, '\n;\n', code], {type: 'text/javascript'}));
  const worker = new Worker(url);
  const r: Running = {plugin, worker, url, waiting: new Map()};
  worker.onmessage = (event: MessageEvent) => {
    const m = event.data || {};
    if (m.type === 'fetch') {
      hostFetch(m.request).then(
        response => worker.postMessage({type: 'fetched', id: m.id, response}),
        err => worker.postMessage({type: 'fetched', id: m.id, error: String(err)}),
      );
    } else if (m.type === 'result') {
      const done = r.waiting.get(m.callId);
      if (m.error) console.warn(`[eklenti ${plugin.id}]`, m.error);
      done?.(m.value ?? null);
    } else if (m.type === 'log') {
      console.info(`[eklenti ${plugin.id}]`, m.text);
    }
  };
  worker.onerror = event => {
    console.warn(`[eklenti ${plugin.id}] hata:`, event.message);
    event.preventDefault();
  };
  return r;
}

function call(r: Running, callId: number, method: string, arg: string): Promise<unknown> {
  return new Promise(resolve => {
    const timer = window.setTimeout(() => finish(null), CALL_TIMEOUT_MS);
    function finish(value: unknown) {
      window.clearTimeout(timer);
      r.waiting.delete(callId);
      resolve(value);
    }
    r.waiting.set(callId, finish);
    r.worker.postMessage({type: 'call', callId, method, arg});
  });
}

/** Açık eklentileri çalıştırır, kapananları durdurur ve Rust'a bildirir. */
async function sync() {
  const wanted = enabledPlugins(getRepos());
  const wantedIds = new Set(wanted.map(p => p.id));
  for (const id of [...running.keys()]) {
    const r = running.get(id)!;
    const next = wanted.find(p => p.id === id);
    if (!wantedIds.has(id) || next?.version !== r.plugin.version || next?.url !== r.plugin.url) stop(id);
  }
  for (const plugin of wanted) {
    if (running.has(plugin.id)) continue;
    try {
      running.set(plugin.id, start(plugin, await pluginCode(plugin)));
    } catch (err) {
      console.warn(`[eklenti ${plugin.id}] yüklenemedi:`, err);
    }
  }
  const list = [...running.values()].map(r => ({
    id: r.plugin.id,
    name: r.plugin.name,
    supportsSeries: r.plugin.supportsSeries,
  }));
  try {
    await invoke('plugins_set', {list});
  } finally {
    window.dispatchEvent(new Event(PROVIDERS_CHANGED));
  }
}

function scheduleSync() {
  syncing = syncing.then(sync, sync);
  return syncing;
}

let started = false;

/** Uygulama açılışında bir kez (yalnız Tauri'de). */
export function startPluginHost() {
  if (started || typeof Worker === 'undefined') return;
  started = true;
  void listen<{callId: number; plugin: string; method: string; arg: string}>('plugin-call', async event => {
    const {callId, plugin, method, arg} = event.payload;
    const value = await callPlugin(plugin, method, String(arg ?? ''), callId);
    void invoke('plugin_reply', {callId, value});
  });
  subscribePlugins(() => void scheduleSync());
  void scheduleSync();
  // Yalnız geliştirmede: tarayıcı konsolundan eklenti denemek için.
  if (import.meta.env.DEV) (window as unknown as {__plugins?: unknown}).__plugins = {callPlugin, runningPluginIds};
}

let localCallId = 1_000_000_000;

/** Çalışan bir eklentiyi doğrudan çağırır (olay köprüsü ve ayarlardaki deneme için). */
export async function callPlugin(id: string, method: string, arg = '', callId = ++localCallId): Promise<unknown> {
  const r = running.get(id);
  if (!r || !METHODS.has(method)) return null;
  return call(r, callId, method, arg);
}

/** Ayarlar ekranı için: o an çalışan eklentiler. */
export function runningPluginIds(): string[] {
  return [...running.keys()];
}
