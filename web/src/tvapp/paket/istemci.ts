/**
 * Ev köprüsü istemcisinin TV arayüzündeki tek yeri (docs/ev-koprusu.md). boot.tsx açılışta koyar: Samsung ve LG
 * paketinde doğrudan, köprünün sayfasında tembel parçadan. Tauri'de boştur ve köprü kodu hiç inmez.
 */
import type * as Istemci from '../../evKoprusu';
import {kopruModu} from '../../kopruModu';
import {uygulamadanCik} from './cihaz';

let istemci: typeof Istemci | undefined;
export const kopruyuKoy = (k: typeof Istemci) => { istemci = k; };
export const kopru = () => istemci;

/**
 * Sayfayı yeniden açan işler için: köprü o an yoksa tarayıcının hata sayfasında kalınırdı. Köprü yanıt vermiyorsa
 * iş yapılmaz, bağlantı ekranı kendiliğinden gelir. Köprünün sayfası dışında hemen yapılır.
 */
export function sayfaVarken(is: () => void): void {
  if (!kopruModu()) return is();
  const k = istemci;
  void (k?.kopruKaydi() ? k.yokla() : fetch('/ev/kim', {method: 'POST', cache: 'no-store'}).then(y => y.ok, () => false)).then(ayakta => { if (ayakta) is(); });
}

/** Uygulamadan çıkar. Tarayıcı kendini kapattırmazsa `kaldi` çağrılır; paketler hep kapanır. */
export function kapat(kaldi: () => void): void {
  if (import.meta.env.VITE_TV_PAKET) uygulamadanCik();
  else void import('./sayfa').then(s => s.sayfadanCik(kaldi));
}

/** Köprünün sayfasını dokunma ve fare arayüzüyle yeniden açar. */
export const dokunmatigeGec = () => sayfaVarken(() => void import('./sayfa').then(s => s.dokunmatikAc()));
