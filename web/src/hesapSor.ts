/** İlk açılıştaki hesap sorusu. Cevabı cihaz ayarıdır: eşitlenmez, aktarıma girmez. */
import {esitlemeVar} from './esitle/baslat';
import {ACIK_ANAHTARI} from './esitle/silinen';
import {writeRaw} from './rawStorage';

const SORULDU = 'ozgurceizle.hesapSoruldu';

/** Cevaplandı; bir daha kendiliğinden sorulmaz. */
export const hesapSoruldu = () => void writeRaw(SORULDU, '1');

/** Sorulacak mı? Hesabı olan cihaz cevaplamış sayılır: hesabı sonradan kapatana da sorulmaz. */
export function hesapSorulsun(): boolean {
  if (!esitlemeVar) return false;
  // Ölçüm betiği (scripts/bench) doğrudan uygulamayı bekler.
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).has('bench')) return false;
  try {
    if (localStorage.getItem(SORULDU)) return false;
    if (!localStorage.getItem(ACIK_ANAHTARI)) return true;
    hesapSoruldu();
  } catch {
    /* depolama kapalı: hesap da çalışmaz */
  }
  return false;
}
