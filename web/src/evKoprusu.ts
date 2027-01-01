/**
 * Ev köprüsü istemcisi (docs/ev-koprusu.md): Samsung ve LG paketlerinde ve köprünün verdiği sayfada Rust
 * çekirdeği yoktur; katalog, arama ve akışlar aynı ağdaki telefon ya da bilgisayar uygulamasından gelir.
 *
 * TV paketi (`VITE_TV_PAKET`) doğrudan içe aktarır. Köprü sayfası yalnız `kopruModu.ts`teki `kopruIstemcisi()`
 * ile alır: ayrı parçadır, Tauri'de hiç inmez. Yüklenince hiçbir iş yapmamalı.
 */
import {ascii, hmac, onalti, sha256} from './ozet';

export const KOPRU_PORTU = 47330;
const SURUM = 1;
const KAYIT_ANAHTARI = 'ozgurceizle.kopru.v1';

const KIM_MS = 800;
const DURUM_MS = 4_000;
const ESLEME_MS = 10_000;
/** Köprünün kendi süresinden uzun: önce onun hata metni gelsin. */
const KOMUT_MS = 65_000;
const AKIS_MS = 110_000;
/** Köprü bu aralıkla kim olduğunu yeniden kanıtlar. */
const KANIT_MS = 60_000;
const TARAMA_ES = 16;
const YENIDEN_MS = 4_000;
/** Kopukken adresin değişip değişmediğine bu kadar denemede bir bakılır. */
const TARAMA_ARALIGI = 3;

export type CihazAdi = 'Telefon' | 'Bilgisayar';
export interface Bulunan { ip: string; ad: CihazAdi; /** İki uygulamanın sürümü anlaşamıyor. */ uyumsuz?: boolean }
export interface KopruKaydi { ip: string; ad: CihazAdi; tvId: string; anahtar: string }
/** `kopuk`: eşleşilmiş ama şu an ulaşılamıyor. */
export type Baglanti = 'eslesmemis' | 'bagli' | 'kopuk';

/** `kod` sözleşmedeki hata kodudur; yanıt hiç gelmediyse `ag`, istemci beklemekten vazgeçtiyse `sure`. */
export class KopruHatasi extends Error {
  constructor(readonly kod: string, mesaj: string, readonly tekrarSn = 0, readonly kalanDeneme?: number) {
    super(mesaj);
  }
}

// ---------------------------------------------------------------- adresler

const sayilar = (ip: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) ? ip.split('.').map(Number) : [];

/** Köprü yalnız yerel ağ adresinde olur; başka adrese ne istek ne anahtar gider. */
export function yerelIpMi(ip: string): boolean {
  const s = sayilar(ip);
  if (s.length !== 4 || s.some(n => n > 255)) return false;
  const [a, b] = s as [number, number];
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/** TV'nin /24 ağındaki öteki adresler, en yakından başlayarak: yönlendiriciler genelde sırayla dağıtır. */
export function taranacaklar(tvler: readonly string[], once?: string): string[] {
  const liste = once && yerelIpMi(once) ? [once] : [];
  for (const ip of tvler) {
    if (!yerelIpMi(ip) || ip.startsWith('127.')) continue;
    const ag = ip.slice(0, ip.lastIndexOf('.') + 1);
    const kendi = Number(ip.slice(ag.length));
    for (let uzak = 1; uzak < 255; uzak++) {
      for (const n of [kendi + uzak, kendi - uzak]) if (n > 0 && n < 255) liste.push(ag + n);
    }
  }
  return Array.from(new Set(liste));
}

// ---------------------------------------------------------------- istek

interface Secenek { govde?: unknown; anahtar?: string; ms: number; iptal?: AbortSignal }

async function istek<T>(ip: string, yol: string, {govde, anahtar, ms, iptal}: Secenek): Promise<T> {
  const dur = new AbortController();
  let gecikti = false;
  const sayac = setTimeout(() => { gecikti = true; dur.abort(); }, ms);
  const kes = () => dur.abort();
  iptal?.addEventListener('abort', kes);
  if (iptal?.aborted) kes();
  try {
    const basliklar: Record<string, string> = {};
    if (govde !== undefined) basliklar['Content-Type'] = 'application/json';
    if (anahtar) basliklar.Authorization = 'Bearer ' + anahtar;
    const yanit = await fetch(`http://${ip}:${KOPRU_PORTU}${yol}`, {
      method: govde === undefined ? 'GET' : 'POST', headers: basliklar, credentials: 'omit', cache: 'no-store',
      body: govde === undefined ? undefined : JSON.stringify(govde), signal: dur.signal,
    });
    const metin = await yanit.text();
    let veri: {hata?: {kod?: string; mesaj?: string; tekrarSn?: number; kalanDeneme?: number}} | null = null;
    try { veri = JSON.parse(metin); } catch { /* aşağıda hata sayılır */ }
    if (yanit.ok && veri && typeof veri === 'object') return veri as T;
    const {hata} = veri ?? {};
    throw new KopruHatasi(hata?.kod ?? 'yanit', hata?.mesaj ?? 'Köprüden beklenmeyen bir yanıt geldi.', hata?.tekrarSn, hata?.kalanDeneme);
  } catch (hata) {
    if (hata instanceof KopruHatasi) throw hata;
    throw gecikti ? new KopruHatasi('sure', 'Yanıt çok uzun sürdü.') : new KopruHatasi('ag', 'Köprüye ulaşılamıyor.');
  } finally {
    clearTimeout(sayac);
    iptal?.removeEventListener('abort', kes);
  }
}

// ---------------------------------------------------------------- keşif

/** O adreste Özgürce İzle köprüsü var mı? `govde` verilirse POST ile sorulur. */
export async function kim(yazilan: string, ms = KIM_MS, iptal?: AbortSignal, govde?: unknown): Promise<Bulunan | null> {
  // "192.168.001.020": başındaki sıfırlar tarayıcıda sekizlik sayılır.
  const ip = sayilar(yazilan).join('.');
  const yanit = await istek<{urun?: string; surum?: number; ad?: string}>(ip, '/ev/kim', {ms, iptal, govde}).catch(() => null);
  if (yanit?.urun !== 'ozgurceizle') return null;
  return {ip, ad: yanit.ad === 'Telefon' ? 'Telefon' : 'Bilgisayar', ...(yanit.surum !== SURUM && {uyumsuz: true})};
}

/** Adresleri sınırlı eşzamanlılıkla yoklar; her bulunan hemen `bulundu`ya verilir. */
export async function tara(ipler: readonly string[], bulundu: (b: Bulunan) => void, iptal?: AbortSignal): Promise<void> {
  let sira = 0;
  const isci = async () => {
    while (sira < ipler.length && !iptal?.aborted) {
      const b = await kim(ipler[sira++]!, KIM_MS, iptal);
      if (b && !iptal?.aborted) bulundu(b);
    }
  };
  await Promise.all(Array.from({length: Math.min(TARAMA_ES, ipler.length)}, isci));
}

// ---------------------------------------------------------------- eşleme

export interface Esleme { istek: string; hane: number; sureSn: number; kalanDeneme: number }
/** iPadOS kendini Mac diye tanıtır; listede "iPad" yazsın. */
const ipadMi = () => /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
export const esleBasla = (ip: string, iptal?: AbortSignal) =>
  istek<Esleme>(ip, '/ev/esle/basla', {govde: ipadMi() ? {dokunmatik: true} : {}, ms: ESLEME_MS, iptal});
export const esleIptal = (ip: string, id: string) =>
  void istek(ip, '/ev/esle/iptal', {govde: {istek: id}, ms: DURUM_MS}).catch(() => undefined);

/** Kod doğruysa anahtar saklanır ve bağlantı kurulur. */
export async function esleBitir(b: Bulunan, id: string, kod: string): Promise<void> {
  const {anahtar, tvId} = await istek<{anahtar: string; tvId: string}>(b.ip, '/ev/esle/bitir', {govde: {istek: id, kod}, ms: ESLEME_MS});
  if (!/^[0-9a-f]{64}$/.test(anahtar) || !/^[0-9a-f]+$/.test(tvId)) throw new KopruHatasi('yanit', 'Köprüden beklenmeyen bir yanıt geldi.');
  // Yeni cihaza geçilirken eskisinin listesinde artık kullanılmayan bir kayıt kalmasın.
  const eski = kayit;
  if (eski && eski.ip !== b.ip) void veda(eski);
  sakla({ip: b.ip, ad: b.ad, tvId, anahtar});
  degistir('bagli');
}

// ---------------------------------------------------------------- köprünün kanıtı

let kanit: {kayit: KopruKaydi; an: number; sonuc: Promise<void>} | undefined;

/**
 * Anahtar, köprünün onu zaten bildiği kanıtlanmadan hiçbir adrese gönderilmez: aynı adrese geçen ya da köprü
 * gibi davranan başka bir cihaz onu alamaz. Kanıt köprünün kendi adresini de içerir, aktarılan kanıt tutmaz.
 * Tarayıcı sayfasını korumaz: orada bu kodu da adresteki cihaz verir (docs/ev-koprusu.md, "Saklama ve güvenlik").
 */
async function kanitIste({ip, tvId, anahtar}: KopruKaydi): Promise<void> {
  const sayi = onalti(crypto.getRandomValues(new Uint8Array(16)));
  const yanit = await istek<{kanit?: string}>(ip, '/ev/tani', {govde: {tvId, sayi}, ms: DURUM_MS});
  const beklenen = onalti(hmac(sha256(ascii(anahtar)), ascii(`ozgurceizle-kopru|${sayi}|${ip}`)));
  if (yanit.kanit !== beklenen) throw new KopruHatasi('ag', 'Köprüye ulaşılamıyor.');
}

/** Taze kanıt varsa beklemez. */
function kanitla(k: KopruKaydi): Promise<void> {
  if (kanit?.kayit === k && Date.now() - kanit.an < KANIT_MS) return kanit.sonuc;
  const yeni = {kayit: k, an: Date.now(), sonuc: kanitIste(k)};
  kanit = yeni;
  yeni.sonuc.catch(() => { if (kanit === yeni) kanit = undefined; });
  return yeni.sonuc;
}

/** Köprünün listesindeki kaydı siler; ulaşılamazsa orada kalır. */
const veda = (k: KopruKaydi) => kanitla(k)
  .then(() => istek(k.ip, '/ev/ayril', {govde: {}, anahtar: k.anahtar, ms: DURUM_MS})).then(() => undefined, () => undefined);

// ---------------------------------------------------------------- kayıt ve durum

let kayit: KopruKaydi | null = null;
let durum: Baglanti = 'eslesmemis';
/** TV'nin kendi adresleri (tvapp/paket/cihaz.ts). */
let adresler: () => Promise<string[]> = async () => [];
const dinleyenler = new Set<() => void>();

export const kopruKaydi = () => kayit;
export const kopruDurumu = () => durum;
export function kopruyuDinle(fn: () => void): () => void {
  dinleyenler.add(fn);
  return () => { dinleyenler.delete(fn); };
}

function degistir(yeni: Baglanti) {
  if (yeni === durum) return;
  durum = yeni;
  dinleyenler.forEach(fn => fn());
  if (yeni === 'kopuk') void yenidenBaglan();
}

function sakla(yeni: KopruKaydi | null) {
  kayit = yeni;
  try {
    if (yeni) localStorage.setItem(KAYIT_ANAHTARI, JSON.stringify(yeni));
    else localStorage.removeItem(KAYIT_ANAHTARI);
  } catch {
    /* depolama kapalı: bağlantı bu oturumda sürer */
  }
  if (yeni) adresleriTasi(yeni);
}

/**
 * Köprünün adresi değişince kayıtlı afiş adreslerinin yalnız `http://ip:port` kısmı değişir: `k` her adresin
 * kendi imzasıdır, başka adrese taşınmaz. Eski bir eşlemenin imzası (`k`nin başı başka `tvId`) artık geçmez;
 * yerine afişin sitedeki adresi yazılır, o da açılmazsa kart TMDB afişine düşer.
 */
export function adresleriTasi({ip, tvId}: Pick<KopruKaydi, 'ip' | 'tvId'>) {
  const eski = /http:\/\/\d{1,3}(?:\.\d{1,3}){3}:47330\/([a-z]+)\?([^"\\\s]*)/g;
  const tasi = (_: string, yol: string, sorgu: string) => {
    const alanlar = new URLSearchParams(sorgu);
    if ((alanlar.get('k') ?? '').split('.')[0] === tvId) return `http://${ip}:${KOPRU_PORTU}/${yol}?${sorgu}`;
    const asil = alanlar.get('u') ?? '';
    return /^https?:\/\/[^"\\\s]+$/.test(asil) ? asil : '';
  };
  try {
    for (const ad of Array.from({length: localStorage.length}, (_, i) => localStorage.key(i)!)) {
      const deger = localStorage.getItem(ad);
      if (!deger || deger.indexOf(':47330/') < 0) continue;
      const tasinan = deger.replace(eski, tasi);
      if (tasinan !== deger) localStorage.setItem(ad, tasinan);
    }
  } catch {
    /* depolama kapalı ya da dolu: afişler yenilenince düzelir */
  }
}

/** Açılışta bir kez, kayıtlı afişleri okuyan modüllerden önce çağrılır. Kayıt varsa bağlantı arkada denetlenir; `yalniz` verilirse başka adresin kaydı kullanılmaz. */
export function kopruyuBaslat(tvAdresleri: () => Promise<string[]>, yalniz?: string): void {
  adresler = tvAdresleri;
  try {
    const ham = JSON.parse(localStorage.getItem(KAYIT_ANAHTARI) ?? 'null') as KopruKaydi | null;
    if (ham && yerelIpMi(ham.ip) && (!yalniz || ham.ip === yalniz) && typeof ham.anahtar === 'string' && typeof ham.tvId === 'string') kayit = ham;
  } catch {
    /* kayıt yok ya da bozuk: yeniden eşlenir */
  }
  if (!kayit) return;
  adresleriTasi(kayit);
  durum = 'bagli';
  void yokla();
}

/**
 * Sayfayı köprünün kendisi verdiyse: adres `location.hostname`dir, ağ hiç taranmaz. Köprünün adresi değişince
 * yeni adres açılır; ayrı kaynak olduğundan orada yeniden eşlenir.
 */
export function sayfadanBaslat(): void {
  kopruyuBaslat(async () => [], location.hostname);
}
/** Sayfayı veren köprü; yanıt vermiyorsa `null`. POST `Origin` taşır: kaynaksız istekleri başka bir site de tüketebilir. */
export const sayfaKoprusu = (iptal?: AbortSignal) => kim(location.hostname, DURUM_MS, iptal, {});

export const tvAdresleri = () => adresler().catch((): string[] => []);

let cikarildi = false;
/** Bağlantı bu TV'den değil, öteki cihazdan mı kaldırıldı? */
export const baskasiCikardi = () => cikarildi;

function unut(eski: KopruKaydi, neden?: 'cikarildi') {
  if (kayit !== eski) return;
  cikarildi = neden === 'cikarildi';
  sakla(null);
  degistir('eslesmemis');
}

let yoklanan: Promise<boolean> | undefined;
/** Köprü orada mı ve TV'yi tanıyor mu? Sonuç `durum`a da yazılır. */
export function yokla(): Promise<boolean> {
  return yoklanan ??= (async () => {
    const k = kayit;
    if (!k) return false;
    try {
      await kanitla(k);
      await istek(k.ip, '/ev/durum', {anahtar: k.anahtar, ms: DURUM_MS});
    } catch (hata) {
      const {kod} = hata as KopruHatasi;
      if (kod === 'anahtar_gecersiz') { unut(k, 'cikarildi'); return false; }
      // Başka her hata yanıtı köprünün ayakta olduğunu gösterir.
      if (kod === 'ag' || kod === 'sure' || kod === 'kopru_kapali' || kod === 'yanit') {
        if (kayit === k) degistir('kopuk');
        return false;
      }
    }
    if (kayit === k) degistir('bagli');
    return true;
  })().finally(() => { yoklanan = undefined; });
}

/** Köprü ağda başka bir adrese geçtiyse bulur. Anahtar yalnız onu bildiğini kanıtlayan cihaza gönderilir. */
async function adresiBul(): Promise<void> {
  const k = kayit;
  if (!k) return;
  const dur = new AbortController();
  const adaylar: Promise<void>[] = [];
  await tara(taranacaklar(await tvAdresleri()), b => {
    if (b.ip === k.ip || b.uyumsuz || b.ad !== k.ad) return;
    const yeni = {...k, ip: b.ip};
    adaylar.push(kanitIste(yeni).then(() => istek(b.ip, '/ev/durum', {anahtar: k.anahtar, ms: DURUM_MS})).then(() => {
      if (kayit !== k || durum === 'bagli') return;
      dur.abort();
      sakla(yeni);
      degistir('bagli');
    }, () => undefined));
  }, dur.signal);
  await Promise.all(adaylar);
}

let uyandir: (() => void) | undefined;
const bekle = (ms: number) => new Promise<void>(tamam => {
  const sayac = setTimeout(tamam, ms);
  uyandir = () => { clearTimeout(sayac); tamam(); };
});

let deneniyor = false;
async function yenidenBaglan() {
  if (deneniyor) return;
  deneniyor = true;
  try {
    for (let tur = 1; durum === 'kopuk'; tur++) {
      await bekle(YENIDEN_MS);
      if (durum !== 'kopuk' || document.hidden) continue;
      if (!await yokla() && durum === 'kopuk' && tur % TARAMA_ARALIGI === 1) await adresiBul();
    }
  } finally {
    deneniyor = false;
  }
}

/** Kullanıcı beklemeden denemek istedi. */
export function simdiDene(): Promise<boolean> {
  return yokla().then(oldu => {
    if (!oldu) uyandir?.();
    return oldu;
  });
}

/** TV kendini köprünün listesinden siler. Köprüye ulaşılamasa da bu TV anahtarı unutur. */
export async function ayril(): Promise<void> {
  const k = kayit;
  if (!k) return;
  await veda(k);
  unut(k);
}

const baglaninca = () => durum === 'bagli' ? Promise.resolve() : new Promise<void>(tamam => {
  const birak = kopruyuDinle(() => {
    if (durum !== 'bagli') return;
    birak();
    tamam();
  });
});

/**
 * `invoke`un köprüdeki karşılığı. Köprüye ulaşılamıyorsa ekranda durum anlatılır ve istek, bağlantı gelince
 * kendiliğinden yinelenir; komutların hepsi salt okunurdur.
 */
export async function kopruCagir<T>(komut: string, veri: unknown = {}): Promise<T> {
  const ms = komut.startsWith('extract_') ? AKIS_MS : KOMUT_MS;
  for (let deneme = 0, yogun = 0; ;) {
    await baglaninca();
    const k = kayit!;
    try {
      await kanitla(k);
      return (await istek<{sonuc: T}>(k.ip, '/ev/cagir', {govde: {komut, veri}, anahtar: k.anahtar, ms})).sonuc;
    } catch (hata) {
      const {kod, tekrarSn} = hata as KopruHatasi;
      if (kod === 'anahtar_gecersiz') unut(k, 'cikarildi');
      else if (kod === 'ag' || kod === 'kopru_kapali') {
        if (++deneme > 3) throw hata;
        // Köprü ayaktaysa kopan yalnız bu istektir.
        if (await yokla()) await new Promise(tamam => setTimeout(tamam, 500 * deneme));
      } else if (kod === 'cok_istek' && ++yogun <= 2) {
        await new Promise(tamam => setTimeout(tamam, Math.min(30, Math.max(1, tekrarSn)) * 1000));
      } else {
        if (kod === 'sure') void yokla();
        throw hata;
      }
    }
  }
}
