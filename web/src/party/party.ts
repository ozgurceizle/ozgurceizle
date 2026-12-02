/**
 * Birlikte İzle (sunucusuz): iki cihaz WebRTC DataChannel ile doğrudan bağlanır.
 *
 * Sinyal sunucusu yok. Bağlantı bilgisi (SDP + ICE adayları) sıkıştırılıp bir
 * "davet kodu"na çevrilir; arkadaş kodu yapıştırır, uygulaması bir "yanıt
 * kodu" üretir, o da geri yapıştırılır. Sonrası tamamen eşler arası:
 * oynat / durdur / sar, açılan içerik ve sohbet doğrudan karşı cihaza gider,
 * DTLS ile uçtan uca şifrelidir. STUN yalnızca cihazın internetteki adresini
 * öğrenmek için kullanılır; hiçbir veri bir sunucudan geçmez.
 */
import {useSyncExternalStore} from 'react';

import type {EpisodeItem, MediaItem} from '../api';

const ICE_SERVERS: RTCIceServer[] = [
  {urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302']},
  {urls: 'stun:stun.cloudflare.com:3478'},
];
const CODE_PREFIX = 'OZI1.';
/** ICE adayları toplanırken en fazla bu kadar beklenir (sinyal tek seferde gider). */
const ICE_WAIT_MS = 3500;

/* ------------------------------------------------------------- mesajlar */

export type PartyMessage =
  | {t: 'hello'; name: string}
  | {t: 'chat'; text: string; at: number}
  | {t: 'media'; title: string; item: MediaItem | null; series: MediaItem | null; episode: EpisodeItem | null}
  | {t: 'play'; time: number}
  | {t: 'pause'; time: number}
  | {t: 'seek'; time: number}
  | {t: 'sync'; time: number; playing: boolean}
  | {t: 'ping'; at: number}
  | {t: 'pong'; at: number};

export interface ChatLine {
  id: string;
  from: 'me' | 'peer' | 'system';
  name: string;
  text: string;
  at: number;
}

export type PartyStatus = 'idle' | 'preparing' | 'waiting-answer' | 'waiting-peer' | 'connected' | 'closed';

export interface PartyState {
  status: PartyStatus;
  role: 'host' | 'guest' | null;
  /** Karşı tarafa gönderilecek kod (davet ya da yanıt). */
  code: string;
  peerName: string;
  myName: string;
  chat: ChatLine[];
  rttMs: number | null;
  error: string | null;
  /** Bağlantı türü: "doğrudan (yerel ağ)" ya da "doğrudan (internet)". */
  route: string | null;
}

/* ------------------------------------------------------- sinyal kodları */

function toB64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64Url(text: string): Uint8Array<ArrayBuffer> {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipe(bytes: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

/** SDP → kısa kod (DEFLATE + base64url). Gereksiz SDP satırları atılır. */
export async function encodeSignal(desc: RTCSessionDescriptionInit, name: string): Promise<string> {
  const sdp = (desc.sdp ?? '')
    .split('\r\n')
    .filter(l => l && !/^a=(extmap|rtcp-fb|ssrc|msid|ice-options:trickle)/.test(l))
    .join('\r\n');
  const json = JSON.stringify({t: desc.type, s: sdp, n: name.slice(0, 32)});
  const packed = await pipe(new TextEncoder().encode(json) as Uint8Array<ArrayBuffer>, new CompressionStream('deflate-raw'));
  return CODE_PREFIX + toB64Url(packed);
}

export async function decodeSignal(code: string): Promise<{desc: RTCSessionDescriptionInit; name: string}> {
  const raw = code.trim().replace(/\s+/g, '');
  if (!raw.startsWith(CODE_PREFIX)) throw new Error('Bu bir Özgürce İzle davet/yanıt kodu değil.');
  let parsed: {t: RTCSdpType; s: string; n?: string};
  try {
    const json = await pipe(fromB64Url(raw.slice(CODE_PREFIX.length)), new DecompressionStream('deflate-raw'));
    parsed = JSON.parse(new TextDecoder().decode(json));
  } catch {
    throw new Error('Kod bozuk ya da eksik kopyalanmış.');
  }
  const sdp = parsed.s.endsWith('\r\n') ? parsed.s : `${parsed.s}\r\n`;
  return {desc: {type: parsed.t, sdp}, name: parsed.n || 'Arkadaşın'};
}

function waitForIce(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      pc.removeEventListener('icegatheringstatechange', check);
      clearTimeout(timer);
      resolve();
    };
    const check = () => pc.iceGatheringState === 'complete' && done();
    const timer = setTimeout(done, ICE_WAIT_MS);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

/* ---------------------------------------------------------------- durum */

const initial = (): PartyState => ({
  status: 'idle',
  role: null,
  code: '',
  peerName: '',
  myName: '',
  chat: [],
  rttMs: null,
  error: null,
  route: null,
});

let state: PartyState = initial();
let pc: RTCPeerConnection | null = null;
let channel: RTCDataChannel | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();
const handlers = new Set<(msg: PartyMessage) => void>();

function set(patch: Partial<PartyState>) {
  state = {...state, ...patch};
  listeners.forEach(fn => fn());
}

function addChat(line: Omit<ChatLine, 'id'>) {
  const id = `${line.at}-${Math.random().toString(36).slice(2, 7)}`;
  set({chat: [...state.chat, {...line, id}].slice(-200)});
}

export function usePartyState(): PartyState {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => state,
  );
}

export function isPartyConnected(): boolean {
  return state.status === 'connected';
}

/** Gelen mesajları dinler (oynatıcı senkronu, içerik açma). */
export function onPartyMessage(fn: (msg: PartyMessage) => void): () => void {
  handlers.add(fn);
  return () => handlers.delete(fn);
}

export function sendParty(msg: PartyMessage): boolean {
  if (!channel || channel.readyState !== 'open') return false;
  try {
    channel.send(JSON.stringify(msg));
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------ bağlantı */

async function describeRoute(conn: RTCPeerConnection): Promise<string | null> {
  try {
    const stats = await conn.getStats();
    let pairId = '';
    stats.forEach(s => {
      if (s.type === 'transport' && (s as RTCTransportStats).selectedCandidatePairId) {
        pairId = (s as RTCTransportStats).selectedCandidatePairId as string;
      }
    });
    const pair = pairId ? (stats.get(pairId) as RTCIceCandidatePairStats | undefined) : undefined;
    const local = pair ? (stats.get(pair.localCandidateId) as {candidateType?: string} | undefined) : undefined;
    const remote = pair ? (stats.get(pair.remoteCandidateId) as {candidateType?: string} | undefined) : undefined;
    if (!local || !remote) return null;
    return local.candidateType === 'host' && remote.candidateType === 'host' ? 'doğrudan (yerel ağ)' : 'doğrudan (internet)';
  } catch {
    return null;
  }
}

function wireChannel(dc: RTCDataChannel) {
  channel = dc;
  dc.onopen = () => {
    set({status: 'connected', code: '', error: null});
    sendParty({t: 'hello', name: state.myName});
    addChat({from: 'system', name: '', text: 'Bağlantı kuruldu. Açtığın içerik ve oynat/durdur karşı tarafta da olur.', at: Date.now()});
    if (pc) void describeRoute(pc).then(route => set({route}));
    pingTimer = setInterval(() => sendParty({t: 'ping', at: performance.now()}), 5000);
  };
  dc.onclose = () => end('Bağlantı kapandı.');
  dc.onmessage = event => {
    let msg: PartyMessage;
    try {
      msg = JSON.parse(String(event.data)) as PartyMessage;
    } catch {
      return;
    }
    if (msg.t === 'hello') {
      set({peerName: String(msg.name || 'Arkadaşın').slice(0, 32)});
      return;
    }
    if (msg.t === 'ping') {
      sendParty({t: 'pong', at: msg.at});
      return;
    }
    if (msg.t === 'pong') {
      set({rttMs: Math.round(performance.now() - msg.at)});
      return;
    }
    if (msg.t === 'chat') {
      addChat({from: 'peer', name: state.peerName || 'Arkadaşın', text: String(msg.text).slice(0, 500), at: Date.now()});
    }
    handlers.forEach(fn => fn(msg));
  };
}

function newConnection(): RTCPeerConnection {
  close(false);
  const conn = new RTCPeerConnection({iceServers: ICE_SERVERS});
  conn.onconnectionstatechange = () => {
    if (conn.connectionState === 'failed') {
      end('Bağlantı kurulamadı. İki taraf da çok kısıtlı bir ağdaysa (bazı mobil operatörler, şirket ağları) doğrudan bağlantı mümkün olmayabilir.');
    }
  };
  pc = conn;
  return conn;
}

/** Oda kur: davet kodu üretir. */
export async function createRoom(myName: string): Promise<void> {
  set({...initial(), status: 'preparing', role: 'host', myName});
  try {
    const conn = newConnection();
    wireChannel(conn.createDataChannel('party', {ordered: true}));
    await conn.setLocalDescription(await conn.createOffer());
    await waitForIce(conn);
    set({status: 'waiting-answer', code: await encodeSignal(conn.localDescription!, myName)});
  } catch (err) {
    end(err instanceof Error ? err.message : 'Oda kurulamadı.');
  }
}

/** Davete katıl: davet kodunu okur, yanıt kodu üretir. */
export async function joinRoom(inviteCode: string, myName: string): Promise<void> {
  set({...initial(), status: 'preparing', role: 'guest', myName});
  try {
    const {desc, name} = await decodeSignal(inviteCode);
    if (desc.type !== 'offer') throw new Error('Bu bir yanıt kodu; oda kuran kişinin davet kodunu yapıştır.');
    const conn = newConnection();
    conn.ondatachannel = event => wireChannel(event.channel);
    await conn.setRemoteDescription(desc);
    await conn.setLocalDescription(await conn.createAnswer());
    await waitForIce(conn);
    set({status: 'waiting-peer', peerName: name, code: await encodeSignal(conn.localDescription!, myName)});
  } catch (err) {
    end(err instanceof Error ? err.message : 'Davete katılınamadı.');
  }
}

/** Oda kuran: arkadaşın yanıt kodunu yapıştırır, bağlantı kurulur. */
export async function acceptAnswer(answerCode: string): Promise<void> {
  if (!pc) return;
  try {
    const {desc, name} = await decodeSignal(answerCode);
    if (desc.type !== 'answer') throw new Error('Bu bir davet kodu; arkadaşının ürettiği yanıt kodunu yapıştır.');
    set({peerName: name, error: null});
    await pc.setRemoteDescription(desc);
  } catch (err) {
    set({error: err instanceof Error ? err.message : 'Yanıt kodu okunamadı.'});
  }
}

export function sendChat(text: string) {
  const clean = text.trim().slice(0, 500);
  if (!clean || !sendParty({t: 'chat', text: clean, at: Date.now()})) return;
  addChat({from: 'me', name: state.myName, text: clean, at: Date.now()});
}

function close(resetState: boolean) {
  if (pingTimer) clearInterval(pingTimer);
  pingTimer = null;
  if (channel) {
    channel.onclose = null;
    channel.close();
  }
  channel = null;
  pc?.close();
  pc = null;
  if (resetState) set(initial());
}

function end(reason: string) {
  const wasConnected = state.status === 'connected';
  close(false);
  set({status: 'closed', code: '', error: wasConnected ? null : reason, rttMs: null});
  if (wasConnected) addChat({from: 'system', name: '', text: reason, at: Date.now()});
}

/** Odadan ayrıl. */
export function leaveRoom() {
  close(true);
}
