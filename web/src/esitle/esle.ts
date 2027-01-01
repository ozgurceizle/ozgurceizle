/**
 * Yeni cihaz ekleme (docs/esitleme-protokolu.md §7). Araya giren biri iki ekrandaki
 * sayıyı tutturamaz: yeni cihaz anahtarlarını, karşı tarafınkini görmeden taahhüt eder.
 */
import {iptalSart, yanitSart, type Sunucu} from './ag';
import {Hesap} from './hesap';
import {b32, b32coz, b64, b64coz, birlestir, rastgele, sabitEsit} from './kod';
import {cihazAdi, cihazUret, esleSayisi, esleTaahhudu, type EsleTarafi} from './sifre';

export class EslemeHatasi extends Error {
  constructor(readonly kod: 'kod' | 'sure' | 'uyusmuyor') {
    super(`eşleştirme: ${kod}`);
  }
}

interface Oda {
  kod: string;
  anahtar: string;
}

interface Mesaj {
  taraf: 'acan' | 'katilan';
  veri: string;
}

/** İki ekranda aynı olduğu kullanıcıya sorulan sayı ve onay. */
export interface Onay<T> {
  sayi: string;
  onayla(): Promise<T>;
}

const SORMA_ARASI = 1500;
const ODA_OMRU = 5 * 60_000;
const KOD_BOYU = 8;
/** Bulutta taşınan 16 bayt: sürüm, oda kodu (40 bit), taahhüdün ilk 80 biti. */
const BULUT_SURUMU = 1;
const BULUT_BOYU = 16;
const ONEK_YERI = 6;

const uyu = (ms: number, iptal?: AbortSignal) => new Promise<void>((tamam, hata) => {
  const bitir = () => {
    clearTimeout(sure);
    iptal?.removeEventListener('abort', bitir);
    try {
      tamam(iptalSart(iptal));
    } catch (neden) {
      hata(neden);
    }
  };
  const sure = setTimeout(bitir, ms);
  iptal?.addEventListener('abort', bitir);
  // Önceden iptal edilmiş sinyal bir daha olay göndermez.
  if (iptal?.aborted) bitir();
});

function tarafOku(veri: string): EsleTarafi & {hesap?: string} {
  try {
    const t = JSON.parse(veri);
    b64coz(t.imza, 65);
    b64coz(t.degisim, 65);
    b64coz(t.r, 32);
    return t;
  } catch { /* aşağıda */ }
  throw new EslemeHatasi('uyusmuyor');
}

/** Karşı tarafın ilk mesajını bekler. */
async function bekle(sunucu: Sunucu, oda: Oda, taraf: Mesaj['taraf'], iptal?: AbortSignal, ara = SORMA_ARASI): Promise<string> {
  const son = Date.now() + ODA_OMRU;
  while (Date.now() < son) {
    const {mesajlar} = await sunucu.istek<{mesajlar: Mesaj[]}>('POST', '/v1/oda/oku', oda, undefined, iptal);
    yanitSart(Array.isArray(mesajlar));
    const mesaj = mesajlar.find(m => m.taraf === taraf);
    if (mesaj) return mesaj.veri;
    await uyu(ara, iptal);
  }
  throw new EslemeHatasi('sure');
}

const yaz = (sunucu: Sunucu, oda: Oda, veri: unknown, iptal?: AbortSignal) =>
  sunucu.istek('POST', '/v1/oda/yaz', {...oda, veri: JSON.stringify(veri)}, undefined, iptal);

/** Ekranda döndürülecek bulutun verisi (web/src/bulut `kodla`). */
export const bulutYaz = (kod: string, taahhut: string): Uint8Array =>
  birlestir(Uint8Array.of(BULUT_SURUMU), b32coz(kod)!, b64coz(taahhut, 32).slice(0, BULUT_BOYU - ONEK_YERI));

/** Kameranın okuduğu bulut; başka boy ya da sürümse null. */
export function bulutOku(veri: Uint8Array): {kod: string; taahhut: Uint8Array} | null {
  if (veri.length !== BULUT_BOYU || veri[0] !== BULUT_SURUMU) return null;
  return {kod: b32(veri.slice(1, ONEK_YERI), KOD_BOYU), taahhut: veri.slice(ONEK_YERI)};
}

/** Yeni cihazda: ekranda gösterilecek kod ve bulut, ardından öteki cihazın katılması. */
export async function kodGoster(sunucu: Sunucu, ayar: {iptal?: AbortSignal; ara?: number} = {}) {
  const kim = await cihazUret();
  const ben: EsleTarafi = {imza: kim.imza, degisim: kim.degisim, r: b64(rastgele(32))};
  const taahhut = await esleTaahhudu(ben, ben.r);
  const {kod, anahtar} = await sunucu.istek<Oda>('POST', '/v1/oda', {ilk: taahhut}, undefined, ayar.iptal);
  yanitSart(typeof kod === 'string' && kodOku(kod)?.kod === kod);
  const oda = {kod, anahtar};
  return {
    kod,
    bulut: bulutYaz(kod, taahhut),
    async katilim(): Promise<Onay<Hesap>> {
      const {hesap, ...o} = tarafOku(await bekle(sunucu, oda, 'katilan', ayar.iptal, ayar.ara));
      if (typeof hesap !== 'string') throw new EslemeHatasi('uyusmuyor');
      const ekleyen = await cihazAdi(o);
      await yaz(sunucu, oda, ben, ayar.iptal);
      let denendi = false;
      // Öteki cihaz bunu eklemiş ya da birazdan ekleyecek olabilir.
      const birak = async (hata: unknown): Promise<never> => {
        await Hesap.vazgec(sunucu, kim, hesap);
        throw hata;
      };
      ayar.iptal?.addEventListener('abort', () => {
        if (!denendi) void Hesap.vazgec(sunucu, kim, hesap);
      });
      return {
        sayi: await esleSayisi(taahhut, hesap, o, ben),
        // Öteki ekranda da onaylanana dek hesap bu cihazı tanımaz.
        async onayla() {
          // Bırakılan kimlik arkada hesaptan çıkarılır: onunla yeniden bağlanan cihaz sonradan düşerdi.
          if (denendi) throw new EslemeHatasi('uyusmuyor');
          denendi = true;
          const son = Date.now() + ODA_OMRU;
          for (;;) {
            try {
              await sunucu.istek('GET', '/v1/zincir?sonra=-1', undefined, {kim, hesap}, ayar.iptal);
              break;
            } catch (hata) {
              // Beklerken bir an kopan bağlantı yeni kod gerektirmesin.
              if (!['yetki', 'ag'].includes((hata as {kod?: string}).kod ?? '')) return birak(hata);
              if (Date.now() > son) return birak(new EslemeHatasi('sure'));
              await uyu(ayar.ara ?? SORMA_ARASI, ayar.iptal).catch(birak);
            }
          }
          return Hesap.baglan(sunucu, kim, hesap, ekleyen, ayar.iptal).catch(birak);
        },
      };
    },
  };
}

/** Elle yazılan kod; 8 haneli değilse null. */
export function kodOku(metin: string): {kod: string} | null {
  const kod = metin.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[ILİ]/g, '1');
  return kod.length === KOD_BOYU && b32coz(kod) ? {kod} : null;
}

/** Buluttan okunan taahhüt başı, sunucunun verdiği tam taahhüde uyuyor mu? */
function basiTutar(bas: Uint8Array, ilk: unknown): boolean {
  try {
    return bas.length === BULUT_BOYU - ONEK_YERI && sabitEsit(bas, b64coz(ilk as string, 32).slice(0, bas.length));
  } catch {
    return false;
  }
}

/** Hesabı olan cihazda: kodu yazılan ya da bulutu okunan cihazı ekler. */
export async function koduGir(hesap: Hesap, girilen: {kod: string; taahhut?: Uint8Array}, ayar: {iptal?: AbortSignal; ara?: number} = {}): Promise<Onay<void>> {
  const {sunucu, kim} = hesap;
  const {ilk, anahtar} = await sunucu.istek<{ilk: string; anahtar: string}>('POST', '/v1/oda/katil', {kod: girilen.kod}, undefined, ayar.iptal);
  if (girilen.taahhut && !basiTutar(girilen.taahhut, ilk)) throw new EslemeHatasi('uyusmuyor');
  const oda = {kod: girilen.kod, anahtar};
  // Taahhüt geldikten sonra seçilir: sunucu buna bakıp kendi anahtarını deneyemez.
  const ben: EsleTarafi = {imza: kim.imza, degisim: kim.degisim, r: b64(rastgele(32))};
  await yaz(sunucu, oda, {hesap: hesap.no, ...ben}, ayar.iptal);
  const o = tarafOku(await bekle(sunucu, oda, 'acan', ayar.iptal, ayar.ara));
  if (await esleTaahhudu(o, o.r) !== ilk) throw new EslemeHatasi('uyusmuyor');
  const ad = await cihazAdi(o);
  return {
    sayi: await esleSayisi(ilk, hesap.no, ben, o),
    onayla: () => hesap.ekle({ad, imza: o.imza, degisim: o.degisim}, ayar.iptal),
  };
}
