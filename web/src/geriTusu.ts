/**
 * Tarayıcının Geri'si (Android'in geri tuşu, iPhone'da kenardan kaydırma) sayfadan çıkarmak yerine en üstteki
 * pencereyi, oynatıcıyı ya da detay sayfasını kapatır. Kapatılacak bir şey yoksa tarayıcı olağan davranır.
 */
import {closeTopLayer} from './tv';

const ISARET = 'ozgurceizle';

export function geriTusunuKur(): () => void {
  let bekci = (history.state as {bekci?: string} | null)?.bekci === ISARET;
  // Dokunuş olmadan eklenen adımı Chrome atlar; bu yüzden adım ilk dokunuşta eklenir.
  const ekle = () => {
    if (bekci) return;
    bekci = true;
    history.pushState({bekci: ISARET}, '');
  };
  const geri = () => {
    if ((history.state as {bekci?: string} | null)?.bekci === ISARET) return;
    bekci = false;
    if (closeTopLayer()) ekle();
    else history.back();
  };
  window.addEventListener('click', ekle, true);
  window.addEventListener('popstate', geri);
  return () => {
    window.removeEventListener('click', ekle, true);
    window.removeEventListener('popstate', geri);
  };
}
