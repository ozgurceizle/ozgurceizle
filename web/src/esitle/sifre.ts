/**
 * Eşitlemenin şifreleme işleri; hepsi tarayıcının WebCrypto'sudur, algoritma yazılmaz
 * (docs/esitleme-protokolu.md §1, §3, §4).
 */
import {b32, b32coz, b64, b64coz, birlestir, etiket, metne, rastgele, utf8, type Baytlar} from './kod';

const IMZA = {name: 'ECDSA', namedCurve: 'P-256'} as const;
const DEGISIM = {name: 'ECDH', namedCurve: 'P-256'} as const;
const IMZALA = {name: 'ECDSA', hash: 'SHA-256'} as const;
const IV = 12;

export interface AcikAnahtarlar {
  imza: string;
  degisim: string;
}

/** Bir cihazın ya da kurtarmanın anahtarları. Cihazınkiler dışarı verilemez, IndexedDB'de öyle saklanır. */
export interface Kimlik extends AcikAnahtarlar {
  /** Cihaz kimliği ya da "kurtarma". */
  ad: string;
  imzaGizli: CryptoKey;
  degisimGizli: CryptoKey;
}

export async function ozet(veri: Baytlar): Promise<Baytlar> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', veri));
}

async function turet(ikm: Baytlar, tuz: Baytlar, bilgi: Baytlar, boy = 32): Promise<Baytlar> {
  const anahtar = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({name: 'HKDF', hash: 'SHA-256', salt: tuz, info: bilgi}, anahtar, boy * 8));
}

const BOS = new Uint8Array(0);

const gcm = (anahtar: Baytlar) => crypto.subtle.importKey('raw', anahtar, 'AES-GCM', false, ['encrypt', 'decrypt']);

async function kapat(anahtar: CryptoKey, veri: Baytlar, ek: Baytlar = BOS): Promise<Baytlar> {
  const iv = rastgele(IV);
  return birlestir(iv, new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData: ek}, anahtar, veri)));
}

async function ac(anahtar: CryptoKey, kutu: Baytlar, ek: Baytlar = BOS): Promise<Baytlar> {
  return new Uint8Array(await crypto.subtle.decrypt(
    {name: 'AES-GCM', iv: kutu.subarray(0, IV), additionalData: ek}, anahtar, kutu.subarray(IV)));
}

/* ------------------------------------------------------------- kimlik */

export async function cihazAdi(acik: AcikAnahtarlar): Promise<string> {
  return b64((await ozet(birlestir(b64coz(acik.imza, 65), b64coz(acik.degisim, 65)))).subarray(0, 16));
}

async function anahtarUret(disari: boolean) {
  const [imza, degisim] = await Promise.all([
    crypto.subtle.generateKey(IMZA, disari, ['sign', 'verify']),
    crypto.subtle.generateKey(DEGISIM, disari, ['deriveBits']),
  ]);
  const ham = async (k: CryptoKey) => b64(new Uint8Array(await crypto.subtle.exportKey('raw', k)));
  return {
    imza: await ham(imza.publicKey),
    degisim: await ham(degisim.publicKey),
    imzaGizli: imza.privateKey,
    degisimGizli: degisim.privateKey,
  };
}

export async function cihazUret(): Promise<Kimlik> {
  const k = await anahtarUret(false);
  return {ad: await cihazAdi(k), ...k};
}

export async function imzala(kim: Kimlik, veri: Baytlar): Promise<string> {
  return b64(new Uint8Array(await crypto.subtle.sign(IMZALA, kim.imzaGizli, veri)));
}

/** Biçimi bozuk anahtar ya da imza da "tutmadı" sayılır. */
export async function imzaTutuyor(acik: string, imza: string, veri: Baytlar): Promise<boolean> {
  try {
    const anahtar = await crypto.subtle.importKey('raw', b64coz(acik, 65), IMZA, false, ['verify']);
    return await crypto.subtle.verify(IMZALA, anahtar, b64coz(imza, 64), veri);
  } catch {
    return false;
  }
}

/* ----------------------------------------------------- içerik anahtarı */

export const taahhut = async (icerik: Baytlar, donem: number) => b64(await turet(icerik, BOS, etiket('taahhut', donem)));

const sarmaAnahtari = async (ortak: ArrayBuffer, gecici: Baytlar, alici: Baytlar, donem: number, ad: string) =>
  gcm(await turet(new Uint8Array(ortak), birlestir(gecici, alici), etiket('sarma', donem, ad)));

/** İçerik anahtarını yalnız `alici`nın açabileceği biçimde kapatır. */
export async function sar(icerik: Baytlar, donem: number, ad: string, alici: string): Promise<string> {
  const P = b64coz(alici, 65);
  const [acik, cift] = await Promise.all([
    crypto.subtle.importKey('raw', P, DEGISIM, false, []),
    crypto.subtle.generateKey(DEGISIM, false, ['deriveBits']),
  ]);
  const G = new Uint8Array(await crypto.subtle.exportKey('raw', cift.publicKey));
  const ortak = await crypto.subtle.deriveBits({name: 'ECDH', public: acik}, cift.privateKey, 256);
  return b64(birlestir(G, await kapat(await sarmaAnahtari(ortak, G, P, donem, ad), icerik)));
}

/** Sarmayı açar ve zincirdeki taahhüde uyduğunu denetler: sunucu başka bir anahtar veremez. */
export async function sarmaAc(sarma: string, donem: number, kim: Kimlik, beklenen: string): Promise<Baytlar> {
  const veri = b64coz(sarma, 125);
  const G = veri.slice(0, 65);
  const acik = await crypto.subtle.importKey('raw', G, DEGISIM, false, []);
  const ortak = await crypto.subtle.deriveBits({name: 'ECDH', public: acik}, kim.degisimGizli, 256);
  const icerik = await ac(await sarmaAnahtari(ortak, G, b64coz(kim.degisim, 65), donem, kim.ad), veri.slice(65));
  if (await taahhut(icerik, donem) !== beklenen) throw new Error('içerik anahtarı zincirle uyuşmuyor');
  return icerik;
}

/** `donem`in anahtarını bilen, bir öncekine de ulaşsın. */
export async function eskiyiKapat(yeni: Baytlar, donem: number, onceki: Baytlar): Promise<string> {
  return b64(await kapat(await gcm(await turet(yeni, BOS, etiket('eski', donem))), onceki));
}

export async function eskiyiAc(yeni: Baytlar, donem: number, kutu: string, beklenen: string): Promise<Baytlar> {
  const onceki = await ac(await gcm(await turet(yeni, BOS, etiket('eski', donem))), b64coz(kutu, 60));
  if (await taahhut(onceki, donem - 1) !== beklenen) throw new Error('eski anahtar zincirle uyuşmuyor');
  return onceki;
}

/* ------------------------------------------------------------ kurtarma */

export interface KurtarmaKutusu {
  yer: string;
  kutu: string;
}

const KOD_HARF = 28;
const EC_PKCS8 = 'pkcs8';

async function kodBaytlari(S: Baytlar): Promise<Baytlar> {
  return birlestir(S, (await ozet(S)).subarray(0, 2));
}

/** Kodu yazarken yapılan hatayı yakalar; doğruysa içindeki 16 baytı verir. */
export async function kurtarmaKoduCoz(kod: string): Promise<Baytlar | null> {
  const veri = b32coz(kod);
  // 28 harf 17,5 bayttır; başka hiçbir uzunluk 18 bayta yuvarlanmaz.
  if (!veri || veri.length !== 18) return null;
  const S = veri.slice(0, 16);
  return b32(veri, KOD_HARF) === b32(await kodBaytlari(S), KOD_HARF) ? S : null;
}

const kurtarmaYeri = async (S: Baytlar) => b64(await turet(S, BOS, etiket('kurtarma-yer')));
const kurtarmaKilidi = async (S: Baytlar) => gcm(await turet(S, BOS, etiket('kurtarma-anahtar')));

export async function kurtarmaUret() {
  const S = rastgele(16);
  const k = await anahtarUret(true);
  const disari = async (g: CryptoKey) => b64(new Uint8Array(await crypto.subtle.exportKey(EC_PKCS8, g)));
  const [imzaGizli, degisimGizli] = await Promise.all([disari(k.imzaGizli), disari(k.degisimGizli)]);
  return {
    kod: b32(await kodBaytlari(S), KOD_HARF).match(/.{4}/g)!.join('-'),
    acik: {imza: k.imza, degisim: k.degisim} as AcikAnahtarlar,
    /** Hesap numarası ilk zincir girişinden çıktığı için kutu ondan sonra kapatılır. */
    async kutula(hesap: string): Promise<KurtarmaKutusu> {
      const yer = await kurtarmaYeri(S);
      const icerik = utf8(JSON.stringify({hesap, imza: imzaGizli, degisim: degisimGizli}));
      return {yer, kutu: b64(await kapat(await kurtarmaKilidi(S), icerik, etiket('kurtarma-kutu', yer)))};
    },
  };
}

export const kurtarmaYeriBul = async (kod: string) => {
  const S = await kurtarmaKoduCoz(kod);
  return S && {S, yer: await kurtarmaYeri(S)};
};

export async function kurtarmaAc(S: Baytlar, kutu: string): Promise<{hesap: string; imzaGizli: CryptoKey; degisimGizli: CryptoKey}> {
  const yer = await kurtarmaYeri(S);
  const {hesap, imza, degisim} = JSON.parse(metne(await ac(await kurtarmaKilidi(S), b64coz(kutu), etiket('kurtarma-kutu', yer))));
  return {
    hesap,
    imzaGizli: await crypto.subtle.importKey(EC_PKCS8, b64coz(imza), IMZA, false, ['sign']),
    degisimGizli: await crypto.subtle.importKey(EC_PKCS8, b64coz(degisim), DEGISIM, false, ['deriveBits']),
  };
}

/* ------------------------------------------------------------ kayıtlar */

export const EN_BUYUK_KAYIT = 131072;

/** Boyut içeriği ele vermesin: 256, 512, 1024… bayta tamamlanır. */
export function dolgula(metin: string): Baytlar {
  const veri = utf8(metin);
  let boy = 256;
  while (boy < veri.length + 4) boy *= 2;
  if (boy > EN_BUYUK_KAYIT) throw new Error('kayıt çok büyük');
  const sonuc = new Uint8Array(boy);
  new DataView(sonuc.buffer).setUint32(0, veri.length);
  sonuc.set(veri, 4);
  return sonuc;
}

export function dolguyuAc(veri: Baytlar): string {
  const boy = veri.length >= 4 ? new DataView(veri.buffer, veri.byteOffset).getUint32(0) : Infinity;
  if (boy > veri.length - 4) throw new Error('kayıt dolgusu bozuk');
  return metne(veri.subarray(4, 4 + boy));
}

export interface KapaliKayit {
  id: string;
  surum: number;
  donem: number;
  kutu: string;
  imza: string;
}

const kayitEki = (hesap: string, k: {id: string; donem: number; surum: number}) => etiket('kayit-ek', hesap, k.id, k.donem, k.surum);
const kayitImzasi = async (hesap: string, k: Omit<KapaliKayit, 'imza'>) =>
  etiket('kayit-imza', hesap, k.id, k.donem, k.surum, b64(await ozet(utf8(k.kutu))));

/** Bir hesabın bütün dönemlerinin anahtarları. Türetilen anahtarlar bir kez hesaplanır. */
export class Anahtarlik {
  readonly #kayit = new Map<number, Promise<CryptoKey>>();
  #ad: Promise<CryptoKey> | undefined;

  constructor(readonly hesap: string, readonly donemler: ReadonlyMap<number, Baytlar>) {}

  icerik(donem: number): Baytlar {
    const anahtar = this.donemler.get(donem);
    if (!anahtar) throw new Error('bu dönemin anahtarı yok');
    return anahtar;
  }

  #kayitAnahtari(donem: number): Promise<CryptoKey> {
    let anahtar = this.#kayit.get(donem);
    if (!anahtar) {
      anahtar = turet(this.icerik(donem), BOS, etiket('kayit', donem)).then(gcm);
      this.#kayit.set(donem, anahtar);
    }
    return anahtar;
  }

  /** Kaydın sunucudaki adı: türü, profili ve başlığı ele vermez. */
  async kayitId(tur: string, profil: string, anahtar: string): Promise<string> {
    this.#ad ??= turet(this.icerik(1), BOS, etiket('kimlik'))
      .then(ham => crypto.subtle.importKey('raw', ham, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']));
    const veri = etiket('kayit-adi', tur, profil, b64(utf8(anahtar)));
    return b64(new Uint8Array(await crypto.subtle.sign('HMAC', await this.#ad, veri)));
  }

  async kapat(kim: Kimlik, id: string, surum: number, donem: number, metin: string): Promise<KapaliKayit> {
    const kutu = b64(await kapat(await this.#kayitAnahtari(donem), dolgula(metin), kayitEki(this.hesap, {id, donem, surum})));
    const kayit = {id, surum, donem, kutu};
    return {...kayit, imza: await imzala(kim, await kayitImzasi(this.hesap, kayit))};
  }

  /** İmza tutmuyorsa ya da kayıt başka bir yere aitse hata verir. */
  async ac(kayit: KapaliKayit, yazan: string): Promise<string> {
    if (!await imzaTutuyor(yazan, kayit.imza, await kayitImzasi(this.hesap, kayit))) throw new Error('kayıt imzası tutmuyor');
    return dolguyuAc(await ac(await this.#kayitAnahtari(kayit.donem), b64coz(kayit.kutu), kayitEki(this.hesap, kayit)));
  }
}

/* ---------------------------------------------------------- eşleştirme */

export const esleTaahhudu = async (y: AcikAnahtarlar, r: string) => b64(await ozet(etiket('esle-taahhut', y.imza, y.degisim, r)));

export interface EsleTarafi extends AcikAnahtarlar {
  r: string;
}

/** İki ekranda karşılaştırılan altı haneli sayı. */
export async function esleSayisi(verilen: string, hesap: string, e: EsleTarafi, y: EsleTarafi): Promise<string> {
  const veri = await ozet(etiket('esle-ozet', verilen, hesap, e.imza, e.degisim, e.r, y.imza, y.degisim, y.r));
  const altiBayt = await turet(veri, BOS, etiket('esle-sayi'), 6);
  const sayi = altiBayt.reduce((toplam, bayt) => toplam * 256 + bayt, 0) % 1_000_000;
  return String(sayi).padStart(6, '0');
}
