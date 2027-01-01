/**
 * Köprünün tarayıcıda açılan sayfasında giriş (Fire TV, VIDAA, Xbox, PlayStation…): kumanda, oyun kolu, tekerlek
 * ve tarayıcının Geri'si. Hepsi TV arayüzünün bildiği tuşlara çevrilir; ekranlar ayrıca bir şey bilmez.
 *
 * Aynı basış birkaç yoldan birden gelebilir (Xbox'ta kol hem tuş hem Gamepad API; Geri hem tuş hem geçmiş):
 * kısa süre içinde başka yoldan gelen aynı tuş sayılmaz.
 */
import {dinleyiciSinyali, tusAdi} from './cihaz';
import {arayuzSec} from '../../kopruModu';
import {kopru} from './istemci';

type Yol = 'tus' | 'kol' | 'gecmis' | 'isaretci';

const CIFT_MS = 350;
/** Geçmişte hazır duran adım: bu kadar Geri, araya başka tuş girmeden karşılanır. */
const ADIM = 8;
const CIKIS_MS = 900;
const TEKRAR_ILK_MS = 420;
const TEKRAR_MS = 90;
const CUBUK = .55;
const TEKERLEK_MS = 140;
const YENIDEN_MS = 30_000;

/** Xbox tarayıcısının kol tuşları (VK_GAMEPAD_*): `key` boş ya da "GamepadA" gelebilir. */
const KOL_KODLARI: Record<number, string> = {
  195: 'Enter', 196: 'GoBack', 199: 'MediaFastForward', 200: 'MediaRewind',
  203: 'ArrowUp', 204: 'ArrowDown', 205: 'ArrowLeft', 206: 'ArrowRight',
  211: 'ArrowUp', 212: 'ArrowDown', 213: 'ArrowRight', 214: 'ArrowLeft',
};
/** Gamepad API'nin standart düzeni: alt düğme seçer, sağ düğme geri gider. */
const KOL_DUGMELERI: [number, string][] = [[0, 'Enter'], [1, 'GoBack'], [12, 'ArrowUp'], [13, 'ArrowDown'], [14, 'ArrowLeft'], [15, 'ArrowRight']];

const GERI = ['Escape', 'Backspace', 'GoBack', 'BrowserBack', 'Back'];
const SEC = ['Enter', 'OK', 'Select'];
const anlam = (ad: string) => GERI.includes(ad) ? 'GoBack' : SEC.includes(ad) ? 'Enter' : ad;

const bizim = new WeakSet<Event>();
let son: {ad: string; yol: Yol; an: number} | undefined;

/** Tıklamayı yalnız kol üretebilir; kumandanın tuşundan sonra gelen tıklama ayrı bir basıştır. */
const ayri = (a: Yol, b: Yol) => a === b || (a === 'isaretci' && b !== 'kol') || (b === 'isaretci' && a !== 'kol');

/** Bu basış az önce başka yoldan geldi mi? Geldiyse o yolu döndürür. */
function onceki(ad: string, yol: Yol): Yol | undefined {
  const an = performance.now();
  if (son && son.ad === ad && !ayri(son.yol, yol) && an - son.an < CIFT_MS) return son.yol;
  son = {ad, yol, an};
  return undefined;
}

function yolla(ad: string, tekrar = false): boolean {
  const e = new KeyboardEvent('keydown', {key: ad, repeat: tekrar, bubbles: true, cancelable: true});
  bizim.add(e);
  return !(document.body ?? window).dispatchEvent(e);
}
const birak = (ad: string) => void (document.body ?? window).dispatchEvent(new KeyboardEvent('keyup', {key: ad, bubbles: true}));

// ---------------------------------------------------------------- Geri: tarayıcının geçmişi

let yer = 0;
let cikiliyor = false;
const yeri = (durum: unknown) => Number((durum as {tv?: number} | null)?.tv) || 0;

/** Kullanıcı bir şeye basmadan eklenen adımları Chromium Geri'de atlar: yalnız basışta tamamlanır. */
function adimEkle() {
  try { while (yer < ADIM) history.pushState({tv: yer + 1}, ''), yer++; }
  catch { /* çok sık istendi: sonraki basışta tamamlanır */ }
}

function geriyeDonuldu(e: PopStateEvent) {
  const yeni = yeri(e.state);
  const geri = yeni < yer;
  yer = yeni;
  if (geri && !cikiliyor && !onceki('GoBack', 'gecmis')) yolla('GoBack');
}

/** Sayfadan önceki yere döner; öncesi yoksa (sekme bu sayfayla açıldıysa) tarayıcı kapanmaz ve `kaldi` çağrılır. */
export function sayfadanCik(kaldi: () => void): void {
  cikiliyor = true;
  history.go(-(yer + 1));
  const sayac = setTimeout(() => {
    cikiliyor = false;
    window.close();
    kaldi();
  }, CIKIS_MS);
  // Sayfa geçmişten olduğu gibi geri gelebilir.
  window.addEventListener('pagehide', () => { clearTimeout(sayac); cikiliyor = false; }, {once: true});
}

/** Önce eklenmiş adımlar geri alınır: öbür arayüzde Geri, bu arayüzü açmasın. */
export function dokunmatikAc(): void {
  const ac = () => arayuzSec('tel');
  if (!yer) return ac();
  cikiliyor = true;
  window.addEventListener('popstate', ac, {once: true});
  history.go(-yer);
}

// ---------------------------------------------------------------- kumanda ve tarayıcının tuşları

function tus(e: KeyboardEvent) {
  if (bizim.has(e) || e.ctrlKey || e.altKey || e.metaKey) return;
  const ad = KOL_KODLARI[e.keyCode] ?? tusAdi(e);
  if (!e.repeat) {
    const yol = onceki(anlam(ad), 'tus');
    if (yol) {
      if (yol === 'kol') koluBirak();
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
  }
  // Geri tuşu kullanıcı etkileşimi sayılmaz.
  if (anlam(ad) !== 'GoBack') adimEkle();
  if (ad === e.key) return;
  e.stopImmediatePropagation();
  if (yolla(ad, e.repeat)) e.preventDefault();
}

// ---------------------------------------------------------------- oyun kolu

let kare = 0;
let kolVar = true;
const basili = new Map<string, number>();

/** Tarayıcı kolu kendisi tuşa ya da imlece çeviriyor: bir daha okunmaz. */
function koluBirak() {
  kolVar = false;
  cancelAnimationFrame(kare);
  kare = 0;
  basili.clear();
}

const kollar = () => {
  try { return Array.from(navigator.getGamepads?.() ?? []).filter(k => k?.connected && k.mapping === 'standard') as Gamepad[]; }
  catch { return []; }
};
const cubukAdlari = ([x = 0, y = 0]: readonly number[]) => Math.max(Math.abs(x), Math.abs(y)) < CUBUK ? []
  : [Math.abs(x) > Math.abs(y) ? x < 0 ? 'ArrowLeft' : 'ArrowRight' : y < 0 ? 'ArrowUp' : 'ArrowDown'];

function koluOku() {
  kare = 0;
  const liste = kollar();
  if (!kolVar || !liste.length) return;
  const an = performance.now();
  const simdi = new Set(liste.flatMap(k => [...KOL_DUGMELERI.filter(([n]) => k.buttons[n]?.pressed).map(([, ad]) => ad), ...cubukAdlari(k.axes)]));
  for (const ad of Array.from(basili.keys())) if (!simdi.has(ad)) { basili.delete(ad); birak(ad); }
  for (const ad of Array.from(simdi)) {
    const sonraki = basili.get(ad);
    if (sonraki === undefined) {
      basili.set(ad, an + TEKRAR_ILK_MS);
      if (onceki(ad, 'kol')) return koluBirak();
      adimEkle();
      yolla(ad);
    } else if (ad.startsWith('Arrow') && an >= sonraki) {
      basili.set(ad, an + TEKRAR_MS);
      yolla(ad, true);
    }
  }
  kare = requestAnimationFrame(koluOku);
}
const kolTakildi = () => { if (kolVar && !kare) kare = requestAnimationFrame(koluOku); };

// ---------------------------------------------------------------- imleç

/** Kolun çubuğu imleci oynatıyorsa (PlayStation, Xbox) kolu tarayıcı kullanıyordur. */
function imlec(e: MouseEvent) {
  if ((e.movementX || e.movementY) && kare && kollar().some(k => k.axes.some(n => Math.abs(n) > .2))) koluBirak();
}
function tiklandi(e: MouseEvent) {
  // `detail` 0: tıklamayı imleç değil, kodun kendisi üretti.
  if (!e.detail) return;
  if (onceki('Enter', 'isaretci') === 'kol') {
    koluBirak();
    e.preventDefault();
    e.stopImmediatePropagation();
    return;
  }
  adimEkle();
}

let birikim = 0;
let tekerlekAni = 0;
/** İmleçle gezen cihazda sayfa kaymaz; tekerlek seçimi bir adım götürür. */
function tekerlek(e: WheelEvent) {
  const an = performance.now();
  const yan = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
  const fark = (yan && e.deltaX) || e.deltaY;
  if (an - tekerlekAni > 400) birikim = 0;
  birikim += e.deltaMode ? fark * 40 : fark;
  if (Math.abs(birikim) < 40 || an - tekerlekAni < TEKERLEK_MS) return;
  tekerlekAni = an;
  yolla(yan ? birikim < 0 ? 'ArrowLeft' : 'ArrowRight' : birikim < 0 ? 'ArrowUp' : 'ArrowDown');
  birikim = 0;
}

// ---------------------------------------------------------------- kurulum

/** Uygulama güncellendiyse ya da köprü bir an kapandıysa eksik kalan parça: köprü varken sayfa yeniden açılır. */
function parcaInmedi() {
  const ANAHTAR = 'ozgurceizle.kopru.parca';
  try {
    if (Date.now() - Number(sessionStorage.getItem(ANAHTAR)) < YENIDEN_MS) return;
    sessionStorage.setItem(ANAHTAR, String(Date.now()));
  } catch { return; }
  void kopru()?.yokla().then(ayakta => { if (ayakta) location.reload(); });
}

export function sayfayiKur(): void {
  dinleyiciSinyali();
  // Yenilenen sayfada eklenmiş adımlar durur. Arayüz seçimi saklandıysa adresten silinir: geçmişteki `?tv`, öbür
  // arayüzde Geri'ye basılınca seçimi bozmasın.
  yer = yeri(history.state);
  let saklandi = false;
  try { saklandi = !!localStorage.getItem('ozgurceizle.kopru.arayuz'); } catch { /* depolama kapalı */ }
  if (location.search && saklandi) history.replaceState(history.state, '', '/');
  window.addEventListener('popstate', geriyeDonuldu);
  window.addEventListener('keydown', tus, true);
  window.addEventListener('click', tiklandi, true);
  // Seçimi TV arayüzü gösterir: tıklanan düğmede tarayıcının kendi odak çerçevesi kalmasın.
  window.addEventListener('mousedown', e => e.preventDefault());
  window.addEventListener('mousemove', imlec);
  window.addEventListener('wheel', tekerlek);
  window.addEventListener('gamepadconnected', kolTakildi);
  window.addEventListener('vite:preloadError', parcaInmedi);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void kopru()?.yokla(); });
  if (kollar().length) kolTakildi();
}
