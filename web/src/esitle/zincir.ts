/**
 * Hesabın cihaz listesi: imzalı ve birbirine bağlı girişler (docs/esitleme-protokolu.md §2).
 * Sunucuya güvenilmez; her giriş burada yeniden denetlenir.
 */
import {b64, b64coz, etiket, rastgele, utf8} from './kod';
import {cihazAdi, imzala, imzaTutuyor, ozet, type AcikAnahtarlar, type Kimlik} from './sifre';

export const KURTARMA = 'kurtarma';
export const EN_COK_CIHAZ = 10;
/** On cihazın hepsi kaybolduysa kurtarma kodu yine işe yarasın. */
const KURTARMADA_CIHAZ = 20;
const EN_COK_GIRIS = 500;
const EN_UZUN_GOVDE = 1024;

export interface Giris {
  govde: string;
  imza: string;
}

export interface Cihaz extends AcikAnahtarlar {
  /** Çıkarıldıysa, artık kayıt yazamadığı ilk dönem. */
  cikti?: number;
}

export interface Zincir {
  hesap: string;
  sira: number;
  /** Son girişin özeti: sunucu geçmişi değiştirirse fark edilir. */
  son: string;
  donem: number;
  cihazlar: Record<string, Cihaz>;
  kurtarma: AcikAnahtarlar;
  /** Dönem → içerik anahtarının taahhüdü. */
  taahhutler: Record<number, string>;
  /** Son dönemin anahtarını, kendini çıkaran cihaz seçti: onunla yeni kayıt yazılmaz. */
  kendiCikti: boolean;
}

export type Eylem =
  | {tur: 'ilk'; cihaz: AcikAnahtarlar & {id: string}; kurtarma: AcikAnahtarlar; taahhut: string; tuz: string}
  | {tur: 'ekle'; cihaz: AcikAnahtarlar & {id: string}}
  | {tur: 'cikar'; cikan: string; taahhut: string}
  | {tur: 'kurtarma'; kurtarma: AcikAnahtarlar; taahhut: string}
  | {tur: 'anahtar'; taahhut: string};

/** `geri`: sunucudaki zincir bu cihazın gördüğünden kısa ya da ondan ayrılmış (ör. eski yedeğe dönüldü). */
export class ZincirHatasi extends Error {
  constructor(neden: string, readonly kod?: 'geri') {
    super(neden);
  }
}

function sart(dogru: unknown, neden: string): asserts dogru {
  if (!dogru) throw new ZincirHatasi(neden);
}

export const etkinCihazlar = (z: Zincir) => Object.keys(z.cihazlar).filter(ad => z.cihazlar[ad]!.cikti === undefined);

const ALANLAR: Record<string, string[]> = {
  ilk: ['cihaz', 'kurtarma', 'taahhut', 'tuz'],
  ekle: ['cihaz'],
  cikar: ['cikan', 'taahhut'],
  kurtarma: ['kurtarma', 'taahhut'],
  anahtar: ['taahhut'],
};
const ORTAK = ['v', 'sira', 'onceki', 'tur', 'kim', 'zaman'];

const yalniz = (nesne: any, alanlar: string[]): boolean =>
  !!nesne && typeof nesne === 'object' && !Array.isArray(nesne) &&
  Object.keys(nesne).length === alanlar.length && alanlar.every(alan => Object.hasOwn(nesne, alan));

function acikOku(ham: any, alanlar = ['imza', 'degisim']): AcikAnahtarlar {
  sart(yalniz(ham, alanlar) && typeof ham.imza === 'string' && typeof ham.degisim === 'string', 'anahtar biçimi');
  b64coz(ham.imza, 65);
  b64coz(ham.degisim, 65);
  return {imza: ham.imza, degisim: ham.degisim};
}

export const girisOzeti = async (govde: string) => b64(await ozet(utf8(govde)));

/** Zincire bir giriş ekler; kurala uymayan giriş hata verir, eldeki zincir değişmez. */
export async function girisIsle(z: Zincir | null, giris: Giris): Promise<Zincir> {
  const {govde, imza} = giris ?? {};
  sart(typeof govde === 'string' && govde.length <= EN_UZUN_GOVDE && !govde.includes('\n'), 'giriş biçimi');
  let g: Record<string, any>;
  try {
    g = JSON.parse(govde);
  } catch {
    throw new ZincirHatasi('giriş biçimi');
  }
  const alanlar = Object.hasOwn(ALANLAR, String(g?.tur)) ? ALANLAR[g.tur] : undefined;
  sart(alanlar && yalniz(g, [...ORTAK, ...alanlar]) && g.v === 1 && Number.isSafeInteger(g.zaman), 'giriş biçimi');
  sart(g.sira === (z ? z.sira + 1 : 0) && g.onceki === (z?.son ?? ''), 'zincir kopuk');
  sart(g.sira < EN_COK_GIRIS, 'zincir dolu');
  sart((g.tur === 'ilk') === !z, 'ilk giriş yanlış yerde');
  if ('taahhut' in g) b64coz(g.taahhut, 32);

  const son = await girisOzeti(govde);
  const yeniCihaz = async () => {
    const acik = acikOku(g.cihaz, ['id', 'imza', 'degisim']);
    sart(g.cihaz.id === await cihazAdi(acik), 'cihaz kimliği anahtarına uymuyor');
    return acik;
  };

  if (!z) {
    const cihaz = await yeniCihaz();
    b64coz(g.tuz, 16);
    sart(g.kim === g.cihaz.id && await imzaTutuyor(cihaz.imza, imza, etiket('zincir', govde)), 'ilk imza tutmuyor');
    return {
      hesap: son, sira: 0, son, donem: 1,
      cihazlar: {[g.kim]: cihaz}, kurtarma: acikOku(g.kurtarma), taahhutler: {1: g.taahhut}, kendiCikti: false,
    };
  }

  const etkin = etkinCihazlar(z);
  const imzalayan = g.kim === KURTARMA && g.tur === 'ekle' ? z.kurtarma
    : etkin.includes(g.kim) ? z.cihazlar[g.kim] : undefined;
  sart(imzalayan, 'imzalayan yetkisiz');
  sart(await imzaTutuyor(imzalayan.imza, imza, etiket('zincir', govde)), 'giriş imzası tutmuyor');

  const sonuc: Zincir = {...z, sira: g.sira, son};
  if (g.tur === 'ekle') {
    const cihaz = await yeniCihaz();
    sart(!Object.hasOwn(z.cihazlar, g.cihaz.id), 'cihaz zaten eklenmiş');
    sart(etkin.length < (g.kim === KURTARMA ? KURTARMADA_CIHAZ : EN_COK_CIHAZ), 'cihaz sınırı');
    return {...sonuc, cihazlar: {...z.cihazlar, [g.cihaz.id]: cihaz}};
  }
  sonuc.donem = z.donem + 1;
  sonuc.taahhutler = {...z.taahhutler, [sonuc.donem]: g.taahhut};
  sonuc.kendiCikti = g.tur === 'cikar' && g.cikan === g.kim;
  if (g.tur === 'anahtar') return sonuc;
  if (g.tur === 'kurtarma') return {...sonuc, kurtarma: acikOku(g.kurtarma)};
  sart(etkin.includes(g.cikan) && etkin.length > 1, 'çıkarılacak cihaz yok ya da sonuncusu');
  return {...sonuc, cihazlar: {...z.cihazlar, [g.cikan]: {...z.cihazlar[g.cikan]!, cikti: sonuc.donem}}};
}

/** Eldeki zinciri sunucudan gelen girişlerle ilerletir. */
export async function zinciriIsle(z: Zincir | null, girisler: Giris[]): Promise<Zincir> {
  sart(Array.isArray(girisler) && girisler.length <= EN_COK_GIRIS, 'giriş listesi');
  let sonuc = z;
  for (const giris of girisler) sonuc = await girisIsle(sonuc, giris);
  sart(sonuc, 'zincir boş');
  return sonuc;
}

export async function girisYaz(z: Zincir | null, kim: Kimlik, eylem: Eylem): Promise<Giris> {
  const govde = JSON.stringify({
    v: 1, sira: z ? z.sira + 1 : 0, onceki: z?.son ?? '', kim: kim.ad, zaman: Date.now(), ...eylem,
  });
  return {govde, imza: await imzala(kim, etiket('zincir', govde))};
}

export const ilkGiris = (kim: Kimlik, kurtarma: AcikAnahtarlar, taahhut: string) =>
  girisYaz(null, kim, {tur: 'ilk', cihaz: {id: kim.ad, imza: kim.imza, degisim: kim.degisim}, kurtarma, taahhut, tuz: b64(rastgele(16))});
