/** Açılıştaki tek dokunuş: eşitleme kapalıysa hiçbir şey yüklenmez, açıksa ekran oturduktan sonra yüklenir. */
import {ACIK_ANAHTARI} from './silinen';

/** Derlemede verilir. Boşsa sunucu yoktur ve ekranlarda hesap bölümü hiç görünmez. */
export const ADRES: string = import.meta.env.VITE_ESITLEME_SUNUCU ?? (import.meta.env.DEV ? 'http://127.0.0.1:8787' : '');
export const esitlemeVar = !!ADRES;

/** Öteki cihazlardan gelenler depoya yazıldı. */
export const ESITLENDI = 'ozgurceizle:esitlendi';

const GECIKME = 4_000;

export function esitlemeyiBaslat(): () => void {
  let acik = false;
  try {
    acik = !!localStorage.getItem(ACIK_ANAHTARI);
  } catch {
    /* depolama kapalı */
  }
  if (!acik || !esitlemeVar) return () => undefined;
  const sayac = setTimeout(() => {
    void import('./esitleme').then(m => m.basla()).catch(hata => console.warn('eşitleme:', hata));
  }, GECIKME);
  return () => clearTimeout(sayac);
}

/* ---------------------------------------------- telefon kamerasıyla açılan bağlantı */

const BAGLANTI = 'ozgurceizle:esle';
const kopru = () => (window as {OzgurceizleLink?: {take(): string}}).OzgurceizleLink;
/** Eşleme odası sunucuda 5 dakika yaşar; eskimiş bağlantı sorulmaz. */
const OMUR = 5 * 60_000;
let bekleyen = '';
let gelis = 0;

/**
 * Karekodu telefonun kamerası okursa uygulama bu bağlantıyla açılır. Aynı bağlantıyı bir internet sayfası
 * da açabilir: kodu gösterilip onaylanmadan hiçbir şey gönderilmez.
 */
export function baglantiDinle(gelince: () => void): () => void {
  if (!esitlemeVar) return () => undefined;
  const bak = () => {
    const yeni = kopru()?.take();
    if (!yeni) return;
    bekleyen = yeni;
    gelis = Date.now();
    gelince();
  };
  bak();
  window.addEventListener(BAGLANTI, bak);
  return () => window.removeEventListener(BAGLANTI, bak);
}

export const bekleyenKod = () => (Date.now() - gelis < OMUR ? bekleyen : '');
export function kodKullanildi() {
  bekleyen = '';
}
