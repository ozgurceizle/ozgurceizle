/**
 * Encrypted WebCrypto client for the stealth, Origin-locked Özgürce İzle Rust API.
 * Used only when running as the hosted web edition (outside Tauri) with build-time
 * `VITE_API_*` environment variables injected by GitHub Actions secrets.
 */

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.trim().replace(/\/+$/, '') ?? '';
const API_KEY = (import.meta.env.VITE_API_KEY as string | undefined)?.trim() ?? '';
const HMAC_SECRET = (import.meta.env.VITE_HMAC_SECRET as string | undefined)?.trim() ?? '';
const ENC_KEY_HEX = (import.meta.env.VITE_ENC_KEY as string | undefined)?.trim() ?? '';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function isWebApiEnabled(): boolean {
  return !isTauriRuntime() && Boolean(API_BASE && API_KEY && HMAC_SECRET && ENC_KEY_HEX);
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(hex.length / 2);
  const out = new Uint8Array(buf);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const buf = new ArrayBuffer(bin.length);
  const out = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

let hmacKeyPromise: Promise<CryptoKey> | null = null;
let aesKeyPromise: Promise<CryptoKey> | null = null;

function getHmacKey(): Promise<CryptoKey> {
  if (!hmacKeyPromise) {
    hmacKeyPromise = crypto.subtle.importKey(
      'raw',
      enc.encode(HMAC_SECRET),
      {name: 'HMAC', hash: 'SHA-256'},
      false,
      ['sign'],
    );
  }
  return hmacKeyPromise;
}

function getAesKey(): Promise<CryptoKey> {
  if (!aesKeyPromise) {
    aesKeyPromise = crypto.subtle.importKey('raw', hexToBytes(ENC_KEY_HEX), {name: 'AES-GCM'}, false, [
      'encrypt',
      'decrypt',
    ]);
  }
  return aesKeyPromise;
}

interface EncryptedEnvelope {
  v: number;
  n: string;
  d: string;
}

async function encryptPayload(plainJson: string, aad: string): Promise<string> {
  const ivBuf = new ArrayBuffer(12);
  const iv = new Uint8Array(ivBuf);
  crypto.getRandomValues(iv);
  const key = await getAesKey();
  const cipherBuf = await crypto.subtle.encrypt(
    {name: 'AES-GCM', iv, additionalData: enc.encode(aad)},
    key,
    enc.encode(plainJson),
  );
  const env: EncryptedEnvelope = {
    v: 1,
    n: bytesToBase64(iv),
    d: bytesToBase64(new Uint8Array(cipherBuf)),
  };
  return JSON.stringify(env);
}

async function decryptPayload<T>(env: EncryptedEnvelope, aad: string): Promise<T> {
  const key = await getAesKey();
  const plainBuf = await crypto.subtle.decrypt(
    {name: 'AES-GCM', iv: base64ToBytes(env.n), additionalData: enc.encode(aad)},
    key,
    base64ToBytes(env.d),
  );
  return JSON.parse(dec.decode(plainBuf)) as T;
}

export async function webApiCall<T>(method: 'GET' | 'POST', subPath: string, body?: unknown): Promise<T> {
  const url = `${API_BASE}${subPath}`;
  const parsed = new URL(url);
  const pathAndQuery = `${parsed.pathname}${parsed.search}`;
  const ts = String(Math.floor(Date.now() / 1000));
  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);
  const nonce = bytesToHex(nonceBytes);
  const aad = `${method}:${pathAndQuery}:${ts}`;

  const wireBody = method === 'POST' && body !== undefined ? await encryptPayload(JSON.stringify(body), aad) : '';
  const bodyBytes = enc.encode(wireBody);
  const bodyHash = bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bodyBytes)));
  const canonical = `${method}\n${pathAndQuery}\n${ts}\n${nonce}\n${bodyHash}`;
  const sigBuf = await crypto.subtle.sign('HMAC', await getHmacKey(), enc.encode(canonical));
  const sig = bytesToHex(new Uint8Array(sigBuf));

  const headers: Record<string, string> = {
    'X-Api-Key': API_KEY,
    'X-Ts': ts,
    'X-Nonce': nonce,
    'X-Sig': sig,
  };
  if (method === 'POST') headers['Content-Type'] = 'application/json';

  const res = await fetch(url, {
    method,
    headers,
    body: method === 'POST' ? wireBody : undefined,
    mode: 'cors',
    credentials: 'omit',
  });

  if (!res.ok) {
    throw new Error(`API yanıt vermedi (${res.status})`);
  }

  const env = (await res.json()) as EncryptedEnvelope;
  return decryptPayload<T>(env, aad);
}
