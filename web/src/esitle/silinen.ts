/**
 * Kullanıcının bu cihazda sildikleri ve değiştirdikleri, yapıldıkları anla birlikte. Eşitleme
 * kullanıcının işini yalnız buradan bilir: kaydın bu cihazda bulunmaması (geçmişin 80'e kırpılması)
 * silme, hesaptakinden farklı olması (bozulan, eski haline dönen ya da yarım yazılan depo) değişiklik
 * sayılmaz. Mağazalar içe aktardığı için `rawStorage` dışında hiçbir modüle bağlı değildir.
 */
import {writeRaw} from '../rawStorage';

/** Eşitleme açıksa "1"; hesaba yeni bağlanılmış, ilk birleştirme bitmemişse "ilk". */
export const ACIK_ANAHTARI = 'ozgurceizle.esitleme';
const KUYRUK = 'ozgurceizle.esitleme.silinen';

export interface Silinen {
  tur: 'gecmis' | 'takip' | 'liste' | 'oge' | 'kanal' | 'profil';
  profil: string;
  anahtar: string;
  /** Verilirse yalnız bu alanlar; yoksa kaydın tamamı. */
  alanlar?: string[];
  /** Silinen içerik başka cihazda da açılabiliyordu: defterde olmasa da silindiği yazılır. */
  paylasilir?: boolean;
}

export interface Islem extends Silinen {
  /** Hep artar; deftere geçip diske yazılan işlem bununla kuyruktan düşer. */
  sira: number;
  an: number;
  /** İşlem yapılırken ekranda olan en yeni damga: saati geri kalmış cihazda da işlem gördüğünü geçer. */
  gorulen: string;
  /** Silme değil, değişiklik. */
  degisti?: true;
}

interface Kuyruk {
  hesap?: string;
  sira: number;
  gorulen: string;
  islemler: Islem[];
}

/** Depoya yazılamayan kuyruk bu oturumda durur. */
let bellek: Kuyruk | undefined;

function oku(): Kuyruk {
  if (bellek) return bellek;
  let k: Partial<Kuyruk> | null = null;
  try {
    k = JSON.parse(localStorage.getItem(KUYRUK) ?? 'null');
  } catch {
    /* bozuk ya da depolama kapalı */
  }
  return {
    hesap: k?.hesap, sira: Number(k?.sira) || 0, gorulen: String(k?.gorulen ?? ''),
    islemler: Array.isArray(k?.islemler) ? k.islemler : [],
  };
}

function yaz(k: Kuyruk) {
  bellek = writeRaw(KUYRUK, JSON.stringify(k)) ? undefined : k;
}

function ekle(kayit: Silinen, degisti?: true) {
  try {
    if (!localStorage.getItem(ACIK_ANAHTARI)) return;
  } catch {
    return; // Depolama kapalı: eşitleme de çalışmıyordur.
  }
  const k = oku();
  const {tur, profil, anahtar, alanlar} = kayit;
  const hepsi = !alanlar && !degisti;
  // Oynatıcı saniyeler arayla yazar: yenisinin kapsadığı eski işlem durmaz.
  const kapsanan = alanlar && new Set(alanlar);
  const gecersiz = (i: Islem) => i.tur === tur && i.profil === profil && i.anahtar === anahtar &&
    (hepsi || (i.degisti === degisti && (!kapsanan || !!i.alanlar?.every(ad => kapsanan.has(ad)))));
  const islem: Islem = {...kayit, sira: k.sira + 1, an: Date.now(), gorulen: k.gorulen, ...(degisti && {degisti})};
  yaz({...k, sira: islem.sira, islemler: [...k.islemler.filter(i => !gecersiz(i)), islem]});
}

export const silindi = (kayit: Silinen) => ekle(kayit);
export const degistirildi = (kayit: Silinen) => ekle(kayit, true);

/* -------------------------------------------------- eşitleme tarafı */

export const islemler = (): Islem[] => oku().islemler;

/** Bu sıraya kadar olanlar defterle birlikte diske yazıldı. */
export function islemleriOnayla(sira: number) {
  const k = oku();
  const kalan = k.islemler.filter(i => i.sira > sira);
  if (kalan.length !== k.islemler.length) yaz({...k, islemler: kalan});
}

/** Ekrandaki kayıtların en yeni damgası. */
export function goruldu(damga: string) {
  const k = oku();
  if (damga > k.gorulen) yaz({...k, gorulen: damga});
}

/** Profil ya da listenin kimliği değişince bekleyen işlemler de onunla gider. */
export function islemleriTasi(tasi: <T extends Silinen>(i: T) => T) {
  const k = oku();
  if (k.islemler.length) yaz({...k, islemler: k.islemler.map(i => tasi(i))});
}

export const profilIslemleriTasi = (eski: string, yeni: string) => islemleriTasi(i =>
  (i.profil === eski ? {...i, profil: yeni} : i.tur === 'profil' && i.anahtar === eski ? {...i, anahtar: yeni} : i));

/** Kuyruk tek hesabındır; başka hesaptan kalan uygulanmaz. */
export function kuyruguBagla(hesap: string) {
  const k = oku();
  if (k.hesap === hesap) return;
  yaz(k.hesap === undefined ? {...k, hesap} : {hesap, sira: 0, gorulen: '', islemler: []});
}

export function kuyruguSil() {
  bellek = undefined;
  localStorage.removeItem(KUYRUK);
}
