/** Açılıştaki tek dokunuş: eşitleme kapalıysa hiçbir şey yüklenmez, açıksa ekran oturduktan sonra yüklenir. */
import {kopruModu} from '../kopruModu';
import {ACIK_ANAHTARI} from './silinen';

/** Derlemede verilir. Boşsa sunucu yoktur ve ekranlarda hesap bölümü hiç görünmez. */
export const ADRES: string = import.meta.env.VITE_ESITLEME_SUNUCU ?? (import.meta.env.DEV ? 'http://127.0.0.1:8787' : '');
// Hesap şifrelemesi `crypto.subtle` ister; tarayıcı onu köprünün `http://` sayfasına vermez.
export const esitlemeVar = !!ADRES && (!kopruModu() || !!crypto.subtle);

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
