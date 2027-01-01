/** Samsung (Tizen) ve LG (webOS) TV'lerin kendi arayüzleri: kumanda tuşları, ağ adresi, çıkış. */
import {yerelIpMi} from '../../evKoprusu';

interface TizenAg { ipAddress?: string }
interface Tizen {
  tvinputdevice?: {registerKey(ad: string): void};
  systeminfo?: {getPropertyValue(ad: string, tamam: (ag: TizenAg) => void, olmadi: () => void): void};
  application?: {getCurrentApplication(): {exit(): void}};
}
interface LunaKopru { onservicecallback: (yanit: string) => void; call(adres: string, veri: string): void }
interface TvPenceresi {
  tizen?: Tizen;
  PalmServiceBridge?: new () => LunaKopru;
  WebOSServiceBridge?: new () => LunaKopru;
}
const tv = window as unknown as TvPenceresi;

/** Yön, OK ve Geri kayıtsız gelir; ötekileri uygulama ister. */
const TIZEN_TUSLARI = [
  'MediaPlay', 'MediaPause', 'MediaPlayPause', 'MediaStop', 'MediaRewind', 'MediaFastForward',
  'MediaTrackPrevious', 'MediaTrackNext', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
];

/** Kumandaların `key` yerine yalnız `keyCode` verdiği tuşlar (Tizen ve webOS). */
const KODLAR: Record<number, string> = {
  13: 'Enter', 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown',
  461: 'GoBack', 10009: 'GoBack', 19: 'MediaPause', 412: 'MediaRewind', 413: 'MediaStop', 415: 'MediaPlay',
  417: 'MediaFastForward', 10232: 'MediaTrackPrevious', 10233: 'MediaTrackNext', 10252: 'MediaPlayPause',
};
export const tusAdi = (e: KeyboardEvent): string => KODLAR[e.keyCode] ?? e.key;

/** Kumandadaki rakam tuşu; değilse boş. */
export function rakam(e: KeyboardEvent): string {
  if (/^\d$/.test(e.key)) return e.key;
  const n = e.keyCode >= 96 && e.keyCode <= 105 ? e.keyCode - 96 : e.keyCode - 48;
  return n >= 0 && n <= 9 ? String(n) : '';
}

export function tuslariIste() {
  for (const ad of TIZEN_TUSLARI) {
    try { tv.tizen?.tvinputdevice?.registerKey(ad); }
    catch { /* bu kumandada olmayan tuş */ }
  }
}

const tizenAdresi = (ad: string) => new Promise<string>(tamam => {
  const bilgi = tv.tizen?.systeminfo;
  if (!bilgi) return tamam('');
  try { bilgi.getPropertyValue(ad, ag => tamam(ag.ipAddress ?? ''), () => tamam('')); }
  catch { tamam(''); }
});

/** Modülde tutulur: yanıt gelmeden çöp toplayıcı köprüyü silmesin. */
let luna: LunaKopru | undefined;
const webosAdresleri = () => new Promise<string[]>(tamam => {
  const Kopru = tv.WebOSServiceBridge ?? tv.PalmServiceBridge;
  if (!Kopru) return tamam([]);
  try {
    luna = new Kopru();
    luna.onservicecallback = yanit => {
      try {
        const {wired, wifi} = JSON.parse(yanit) as Record<string, {ipAddress?: string} | undefined>;
        tamam([wired?.ipAddress ?? '', wifi?.ipAddress ?? '']);
      } catch { tamam([]); }
    };
    luna.call('luna://com.webos.service.connectionmanager/getStatus', '{}');
  } catch { tamam([]); }
});

/** Sistem söylemezse: eski Chromium yerel adresi WebRTC adaylarında verir. */
const webrtcAdresi = () => new Promise<string[]>(tamam => {
  try {
    const baglanti = new RTCPeerConnection();
    baglanti.onicecandidate = ({candidate}) => {
      const ip = /(?:\d{1,3}\.){3}\d{1,3}/.exec(candidate?.candidate ?? '')?.[0];
      if (ip || !candidate) { tamam(ip ? [ip] : []); baglanti.close(); }
    };
    baglanti.createDataChannel('');
    void baglanti.createOffer().then(teklif => baglanti.setLocalDescription(teklif)).catch(() => tamam([]));
  } catch { tamam([]); }
});

const ADRES_MS = 2_000;
const enCok = (is: Promise<string[]>) => Promise.race([is, new Promise<string[]>(tamam => setTimeout(() => tamam([]), ADRES_MS))]);
const gecerli = (liste: string[]) => liste.filter(ip => yerelIpMi(ip) && !ip.startsWith('127.') && !ip.startsWith('169.254.'));

/** TV'nin yerel ağdaki adresleri; öğrenilemezse boş. */
export async function agAdresleri(): Promise<string[]> {
  const sistem = gecerli(await enCok(tv.tizen
    ? Promise.all([tizenAdresi('ETHERNET_NETWORK'), tizenAdresi('WIFI_NETWORK')]) : webosAdresleri()));
  return sistem.length ? sistem : gecerli(await enCok(webrtcAdresi()));
}

/** Şifreleme vermeyen paket sayfasında hesap açılamaz; bölümü gösterilmez. */
export const sifrelemeVar = () => !!window.crypto?.subtle;

export function uygulamadanCik() {
  try {
    if (tv.tizen?.application) return tv.tizen.application.getCurrentApplication().exit();
  } catch { /* aşağıdaki yol denenir */ }
  window.close();
}

/**
 * Chromium 89 ve öncesi dinleyicideki `signal`i tanımaz: kapanan oynatıcının dinleyicileri kalır ve geçmişe
 * boş ilerleme yazar.
 */
export function dinleyiciSinyali() {
  let taniyor = false;
  const dene = () => undefined;
  window.addEventListener('ec-sinyal', dene, {get signal() { taniyor = true; return undefined; }} as AddEventListenerOptions);
  window.removeEventListener('ec-sinyal', dene);
  if (taniyor) return;
  const ekle = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (this: EventTarget, tur: string, is: EventListenerOrEventListenerObject | null, secenek?: boolean | AddEventListenerOptions) {
    const signal = typeof secenek === 'object' && secenek ? secenek.signal : undefined;
    if (signal?.aborted) return;
    ekle.call(this, tur, is, secenek);
    if (signal) ekle.call(signal, 'abort', () => this.removeEventListener(tur, is, secenek), {once: true});
  };
}
