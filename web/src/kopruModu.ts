/**
 * Bu sayfa ev köprüsünden mi açıldı, hangi arayüzle? (docs/ev-koprusu.md, "Tarayıcıdan açılan sayfa")
 *
 * Aynı `dist` üç yerde çalışır: Tauri'nin içinde, Samsung/LG paketinde ve köprünün verdiği sayfada
 * (`http://<yerel ip>:47330/`). Karar çalışma anında, yalnız buradan verilir. Giriş parçasına girer: küçük
 * kalmalı, köprü istemcisini (`evKoprusu.ts`) doğrudan içe aktarmamalı.
 */
import type * as Istemci from './evKoprusu';

/** `tv`: kumandayla gezilen Solid arayüzü. `tel`: dokunma ve fare için React arayüzü. */
export type Arayuz = 'tv' | 'tel';

const SECIM = 'ozgurceizle.kopru.arayuz';
const YEREL_IP = /^(?:10|127|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))\.[\d.]+$/;

const sayfaKopruden = typeof window !== 'undefined' && !('__TAURI_INTERNALS__' in window) && !import.meta.env.VITE_TV_PAKET
  && location.protocol === 'http:' && location.port === '47330' && YEREL_IP.test(location.hostname);

/** Sayfayı köprü mü verdi? Tauri'de, TV paketinde, sitede ve geliştirme sunucusunda `false`. Oturum boyunca değişmez. */
export const kopruModu = (): boolean => sayfaKopruden;

/** İçerik bir köprüden mi geliyor: köprünün sayfası ya da Samsung/LG paketi. */
export const kopruyleCalisir = (): boolean => !!import.meta.env.VITE_TV_PAKET || sayfaKopruden;

/** Köprünün izin listesinde olmayan ya da yalnız uygulamanın içinde çalışan özellikler. */
const KOPRUDE_YOK = [
  /** Kullanıcının kendi listeleri, yayın rehberi ve listelerin ayarı. */
  'iptv',
  /** TMDB, YouTube, OpenSubtitles ve debrid anahtarları: uygulamanın çekirdeğinde saklanır. */
  'anahtarlar',
  'trakt',
  /** İndirme, kayıt ve çevrimdışı izleme. */
  'indirme',
  /** Televizyona gönderme ve TV sayfası. */
  'yayinla',
  /** Telefonu kumanda yapma. */
  'kumanda',
  /** Cihazlar arası taşıma ve yedek dosyası. */
  'tasima',
  'panik',
  /** Sistem bildirimi: `http://` sayfasına izin verilmez. */
  'bildirim',
  'discord',
  /** Kaynak sitelerin sayfasından tür, oyuncu ve süre okuma (`media_meta`). */
  'siteBilgisi',
  /** React'in kumandalı TV düzeni: köprü sayfasında yerini `arayuzSec('tv')` tutar. */
  'tvDuzeni',
] as const;
export type Ozellik = (typeof KOPRUDE_YOK)[number];

/** Bu özellik burada çalışır mı? Düğmeler ve bölümler yalnız buna bakar; `false` ise hiç çizilmez. */
export const ozellikVar = (ad: Ozellik): boolean => !(sayfaKopruden && KOPRUDE_YOK.includes(ad));

/** Kumanda ya da oyun koluyla gezilen tarayıcı mı? Dokunmatik akıllı ekran ve tablet değil. */
function kumandali(): boolean {
  const ua = navigator.userAgent;
  if (/Tizen|Web0S|webOS|SMART-?TV|HbbTV|VIDAA|Hisense|Xbox|PlayStation|Nintendo|\bAFT[A-Z0-9]|Android TV|Google ?TV|BRAVIA/i.test(ua)) return true;
  // Fire TV'nin tarayıcısı kendini masaüstü gibi tanıtabilir; Fire tablet ve Echo Show dokunmatiktir.
  return /Silk\/|CrKey/.test(ua) && !navigator.maxTouchPoints;
}

/** Köprü sayfasının arayüzü: adresteki `?tv` / `?tel`, yoksa önceki seçim, yoksa cihazın türü. */
export function kopruArayuzu(): Arayuz {
  const adres = new URLSearchParams(location.search);
  const istenen: Arayuz | undefined = adres.has('tv') ? 'tv' : adres.has('tel') ? 'tel' : undefined;
  try {
    if (istenen) localStorage.setItem(SECIM, istenen);
    const secim = istenen ?? localStorage.getItem(SECIM);
    if (secim === 'tv' || secim === 'tel') return secim;
  } catch {
    /* depolama kapalı: seçim yalnız adreste durur */
    if (istenen) return istenen;
  }
  return kumandali() ? 'tv' : 'tel';
}

/** Öbür arayüzle yeniden açar; seçim bu tarayıcıda kalır. */
export function arayuzSec(arayuz: Arayuz): void {
  location.replace('/?' + arayuz);
}

let eksik = false;
/** Köprüden bir ekranın parçası inmedi: nedeni bağlantı penceresi söyler, sayfa yenilenecek (KopruKapisi.tsx). */
export const parcaEksik = (): boolean => eksik;
export const parcaInmedi = (): void => { eksik = true; };

let yuklenen: Promise<typeof Istemci> | undefined;
/**
 * Köprü istemcisi, kayıtlı eşlemeyle başlatılmış hâlde. Ayrı parçadır ve yalnız köprü sayfasında çağrılır.
 * Parça inemezse (köprü o an kapalı) sonraki çağrı yeniden dener.
 */
export function kopruIstemcisi(): Promise<typeof Istemci> {
  return yuklenen ??= import('./evKoprusu').then(istemci => {
    istemci.sayfadanBaslat();
    return istemci;
  }).catch(hata => {
    yuklenen = undefined;
    throw hata;
  });
}
