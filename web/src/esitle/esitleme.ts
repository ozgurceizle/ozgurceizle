/**
 * Hesap ve eşitlemenin çalışan hali: açılış, zamanlama ve ekranların kullandığı işlemler.
 * Arayüz çerçevesi içermez; React `useSyncExternalStore` ile, TV sürümü kendi sinyaliyle dinler.
 */
import {activeProfile, MAIN_PROFILE_ID, splitMainProfile, subscribeProfiles} from '../profiles';
import {watchWrites} from '../storage';
import {Sunucu, SunucuHatasi} from './ag';
import {ADRES, ESITLENDI} from './baslat';
import {alanlar} from './birlesim';
import {Defter} from './defter';
import {CihazDeposu} from './depo';
import {EslemeHatasi, kodGoster, kodOku, koduGir, type Onay} from './esle';
import {Hesap, type HesapKaydi} from './hesap';
import {ANAHTARLAR, Kopru} from './kopru';
import {ACIK_ANAHTARI} from './silinen';
import {etkinCihazlar, ZincirHatasi} from './zincir';

/** Deftere geçen kaydın cihaza yazılması bitmediyse durur; yarıda kalan açılışta tamamlanır. */
const YARIM = 'ozgurceizle.esitleme.yarim';

const YAKALAMA = 5_000;
const GONDERME = 20_000;
const YOKLAMA = 120_000;
const GERI_GELINCE = 30_000;

export interface CihazBilgisi {
  ad: string;
  isim: string;
  buCihaz: boolean;
  /** Son görüldüğü gün. */
  gun?: number;
}

export interface EsitlemeDurumu {
  durum: 'yukleniyor' | 'mesgul' | 'kapali' | 'acik' | 'cikarildi';
  calisiyor: boolean;
  /** Son başarılı eşitleme. */
  son?: number;
  hata?: unknown;
  cihazlar: CihazBilgisi[];
}

let simdiki: EsitlemeDurumu = {durum: 'yukleniyor', calisiyor: false, cihazlar: []};
const dinleyenler = new Set<() => void>();

export const anlik = () => simdiki;
export function dinle(fn: () => void) {
  dinleyenler.add(fn);
  return () => {
    dinleyenler.delete(fn);
  };
}
function guncelle(yeni: Partial<EsitlemeDurumu>) {
  simdiki = {...simdiki, ...yeni};
  dinleyenler.forEach(fn => fn());
}

interface Acik {
  hesap: Hesap;
  defter: Defter;
  kopru: Kopru;
}
let depo: CihazDeposu | undefined;
let acik: Acik | undefined;

const bayrak = () => localStorage.getItem(ACIK_ANAHTARI);
const bugun = () => Math.floor(Date.now() / 86_400_000);

function buCihazinIsmi(): string {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) {
    const model = /Android [^;]+; ([^;)]+?)(?: Build|[;)])/.exec(ua)?.[1] ?? '';
    const tur = /OzgurceizleTV/.test(ua) ? 'TV' : 'Telefon';
    return model.length > 1 && model !== 'wv' ? `${tur} (${model})` : tur;
  }
  if (/Windows/i.test(ua)) return 'Windows bilgisayar';
  return /Mac OS X/i.test(ua) ? 'Mac' : 'Linux bilgisayar';
}

/* ------------------------------------------------------------ açılış */

/** Aynı defteri iki pencere birden yazmasın. Bu özellik olmayan eski WebView'de zaten tek pencere vardır. */
function kilit(): Promise<boolean> {
  const {locks} = navigator as {locks?: LockManager};
  if (!locks) return Promise.resolve(true);
  return new Promise(sonuc => {
    const bekleme = setTimeout(() => sonuc(false), 1500);
    locks.request(ACIK_ANAHTARI, () => {
      clearTimeout(bekleme);
      sonuc(true);
      // Sayfa kapanana dek bırakılmaz.
      return new Promise(() => undefined);
    }).catch(() => sonuc(true));
  });
}

let baslangic: Promise<void> | undefined;

/** Kayıtlı hesabı açar. Hesap ekranı ya da (eşitleme açıksa) uygulama açılışı çağırır. */
export function basla(): Promise<void> {
  return baslangic ??= (async () => {
    if (!await kilit()) return guncelle({durum: 'mesgul'});
    depo = await CihazDeposu.ac();
    const kayit = await depo.hesapOku();
    if (!kayit) {
      localStorage.removeItem(ACIK_ANAHTARI);
      return guncelle({durum: 'kapali'});
    }
    if (!bayrak()) localStorage.setItem(ACIK_ANAHTARI, 'ilk');
    await kur(kayit);
  })().catch(hata => {
    baslangic = undefined;
    guncelle({durum: 'kapali', hata});
  });
}

async function kur(kayit: HesapKaydi) {
  const hesap = Hesap.ac(new Sunucu(ADRES), kayit);
  const defter = await Defter.ac(depo!, hesap.kim.ad, hesap.sunucu.saat);
  const kopru = new Kopru(defter);
  acik = {hesap, defter, kopru};
  if (bayrak() !== 'ilk') {
    kopru.tabanKur();
    kopru.silinenler();
    kopru.yakala(!!localStorage.getItem(YARIM));
  }
  watchWrites(anahtar => {
    if ((Object.values(ANAHTARLAR) as string[]).includes(anahtar)) degisti();
  });
  guncelle({durum: 'acik', hata: undefined, cihazlar: cihazlar()});
  void esitle();
}

function cihazlar(): CihazBilgisi[] {
  if (!acik) return [];
  const {hesap, defter} = acik;
  return etkinCihazlar(hesap.zincir).map(ad => {
    const durum = defter.al('cihaz', '', ad);
    const a = durum ? alanlar(durum) : new Map();
    return {ad, isim: String(a.get('ad') ?? 'Yeni cihaz'), buCihaz: ad === hesap.kim.ad, gun: Number(a.get('g')) || undefined};
  }).sort((x, y) => Number(y.buCihaz) - Number(x.buCihaz) || (y.gun ?? 0) - (x.gun ?? 0));
}

/* --------------------------------------------------------- zamanlama */

let yakalama: ReturnType<typeof setTimeout> | undefined;
let gonderme: ReturnType<typeof setTimeout> | undefined;
let sonDeneme = 0;

/** Oynatıcı saniyeler arayla yazar: değişiklikler toplanıp seyrek gönderilir. */
function degisti() {
  yakalama ??= setTimeout(() => {
    yakalama = undefined;
    if (yakala()) gonderme ??= setTimeout(() => void esitle(), GONDERME);
  }, YAKALAMA);
}

function yakala(): boolean {
  // İlk birleştirme bitmeden defter hesabı bilmez; o sırada her şeyi `esitle` toplar.
  if (!acik || bayrak() === 'ilk') return false;
  acik.kopru.silinenler();
  const yeni = acik.kopru.yakala(false, [activeProfile()?.id ?? MAIN_PROFILE_ID]);
  void acik.defter.kaydet().catch(hata => guncelle({hata}));
  return yeni;
}

if (typeof window !== 'undefined') {
  subscribeProfiles(() => acik && degisti());
  document.addEventListener('visibilitychange', () => {
    if (!acik) return;
    if (document.hidden) {
      if (yakala()) void esitle();
    } else if (Date.now() - sonDeneme > GERI_GELINCE) void esitle();
  });
  window.addEventListener('online', () => void esitle());
  setInterval(() => {
    if (!document.hidden) void esitle();
  }, YOKLAMA);
}

let calisan: Promise<void> | undefined;

/** Alır, birleştirir, gönderir, ekrana yansıtır. Hata vermez; sonucu durumda yazar. */
export function esitle(): Promise<void> {
  if (!acik || simdiki.durum !== 'acik') return Promise.resolve();
  return calisan ??= tur(acik).finally(() => {
    calisan = undefined;
  });
}

async function tur({hesap, defter, kopru}: Acik) {
  clearTimeout(gonderme);
  gonderme = undefined;
  sonDeneme = Date.now();
  guncelle({calisiyor: true});
  const {sira} = hesap.zincir;
  const ilk = bayrak() === 'ilk';
  const kapandi = () => acik?.hesap !== hesap;
  let hata: unknown;
  let gelen = ilk || !!localStorage.getItem(YARIM);
  try {
    localStorage.setItem(YARIM, '1');
    if (ilk) {
      // Önce hesaptakiler alınır ki aynı adlı profil ve listeler ikiye çıkmasın.
      await defter.esitle(hesap);
      if (kapandi()) return;
      kopru.adlariEsle();
      kopru.yakala(true);
      await defter.kaydet();
      if (kapandi()) return;
      localStorage.setItem(ACIK_ANAHTARI, '1');
    } else {
      kopru.silinenler();
      kopru.yakala(false);
    }
    kendiniYaz(hesap, defter);
    gelen = (await defter.esitle(hesap)).length > 0 || gelen;
  } catch (e) {
    hata = e;
  }
  if (kapandi()) return;
  try {
    if (bayrak() !== 'ilk') {
      kopru.silinenler();
      kopru.yakala(false);
      if (!gelen && !hata && !kopru.farkli) localStorage.removeItem(YARIM);
      else if (kopru.uygula()) {
        localStorage.removeItem(YARIM);
        window.dispatchEvent(new Event(ESITLENDI));
      }
    }
    if (hesap.zincir.sira !== sira) await depo!.hesapYaz(hesap.kayit());
  } catch (e) {
    hata ??= e;
  }
  if (kapandi()) return;
  if (hata) console.warn('eşitleme:', hata);
  guncelle({
    calisiyor: false, hata, cihazlar: cihazlar(),
    ...(hata ? {} : {son: Date.now()}),
    // Sunucu bu cihazı artık tanımıyor. Buradaki kayıtlar durur, kapatmaya kullanıcı karar verir.
    ...(hata instanceof SunucuHatasi && hata.kod === 'yetki' ? {durum: 'cikarildi' as const} : {}),
  });
}

function kendiniYaz(hesap: Hesap, defter: Defter) {
  const {ad} = hesap.kim;
  const eski = defter.al('cihaz', '', ad);
  const a = eski ? alanlar(eski) : new Map();
  const isim = buCihazinIsmi();
  if (a.get('g') !== bugun() || a.get('ad') !== isim) defter.koy('cihaz', '', ad, {ad: isim, g: bugun()});
}

/* ---------------------------------------------------- ekran işlemleri */

function acikOlan(): Acik {
  if (!acik) throw new Error('hesap açık değil');
  return acik;
}

/** Hesaba geçer. `ayri`: bu cihazdakiler hesapla karışmaz, kendi profiline taşınır. */
async function baglandi(hesap: Hesap, ayri = false) {
  await depo!.temizle();
  localStorage.setItem(ACIK_ANAHTARI, 'ilk');
  localStorage.removeItem(YARIM);
  await depo!.hesapYaz(hesap.kayit());
  if (ayri) splitMainProfile(buCihazinIsmi().replace(/ \(.*|^\S+ (?=bilgisayar)/, '').replace('bilgisayar', 'Bilgisayar'));
  await kur(hesap.kayit());
}

/** Yeni hesap açar ve yalnız bir kez gösterilecek kurtarma kodunu verir. */
export async function hesapAc(): Promise<string> {
  const {hesap, kod} = await Hesap.olustur(new Sunucu(ADRES));
  await baglandi(hesap);
  return kod;
}

/** Bu cihazı var olan hesaba eklemek için kod gösterir; sayı onaylanınca bağlanır. */
export async function baglantiKodu(iptal: AbortSignal) {
  const oda = await kodGoster(new Sunucu(ADRES), {iptal});
  return {
    kod: oda.kod.replace(/^(.{4})/, '$1-'),
    karekod: oda.karekod,
    async katilim(): Promise<{sayi: string; onayla(ayri: boolean): Promise<void>}> {
      const {sayi, onayla} = await oda.katilim();
      return {sayi, onayla: async ayri => baglandi(await onayla(), ayri)};
    },
  };
}

/** Kod yanlışsa false. */
export async function kurtar(kod: string, ayri: boolean): Promise<boolean> {
  const hesap = await Hesap.kurtar(new Sunucu(ADRES), kod);
  if (hesap) await baglandi(hesap, ayri);
  return !!hesap;
}

/** Hesaptaki cihazda: öteki cihazın gösterdiği kodu (ya da karekodu) kullanır. */
export async function cihazEkle(metin: string, iptal: AbortSignal): Promise<Onay<void>> {
  const girilen = kodOku(metin.trim());
  if (!girilen) throw new EslemeHatasi('kod');
  const {hesap} = acikOlan();
  const {sayi, onayla} = await koduGir(hesap, girilen, {iptal});
  return {sayi, onayla: async () => { await onayla(); await zincirDegisti(); }};
}

async function zincirDegisti() {
  await depo!.hesapYaz(acikOlan().hesap.kayit());
  guncelle({cihazlar: cihazlar()});
}

export async function cihazCikar(ad: string) {
  const {hesap, defter} = acikOlan();
  await hesap.cikar(ad);
  defter.sil('cihaz', '', ad);
  await zincirDegisti();
  void esitle();
}

export async function yeniKurtarmaKodu(): Promise<string> {
  const kod = await acikOlan().hesap.kurtarmayiYenile();
  await zincirDegisti();
  return kod;
}

async function birak() {
  acik = undefined;
  watchWrites(undefined);
  clearTimeout(yakalama);
  clearTimeout(gonderme);
  yakalama = gonderme = undefined;
  await depo!.temizle();
  localStorage.removeItem(ACIK_ANAHTARI);
  localStorage.removeItem(YARIM);
  guncelle({durum: 'kapali', calisiyor: false, cihazlar: [], hata: undefined, son: undefined});
}

/** Bu cihazda kapatır; geçmiş ve listeler cihazda, hesap sunucuda kalır. */
export async function kapat() {
  const {hesap} = acikOlan();
  // Ulaşılamazsa da kapanır; cihaz listede kalırsa öteki cihazdan çıkarılabilir.
  if (simdiki.durum === 'acik' && etkinCihazlar(hesap.zincir).length > 1) await hesap.cikar(hesap.kim.ad).catch(() => undefined);
  await birak();
}

/** Hesabı sunucudan siler; her cihazdaki geçmiş ve listeler o cihazda kalır. */
export async function hesabiSil() {
  await acikOlan().hesap.sil();
  await birak();
}

/* ------------------------------------------------------------ metinler */

const SUNUCU_HATALARI: Record<string, string> = {
  ag: 'Sunucuya ulaşılamadı. Bağlantını kontrol et.',
  yok: 'Bu kod bulunamadı. Süresi dolmuş olabilir, öteki cihazda yeni kod aç.',
  'oda-dolu': 'Bu kod kullanılmış. Öteki cihazda yeni kod aç.',
  yavas: 'Çok sık denendi. Bir dakika bekleyip yeniden dene.',
  dolu: 'Hesapta yer kalmadı.',
  yetki: 'Bu cihaz hesapta değil. Hesaptan çıkarılmış ya da hesap silinmiş olabilir.',
};

export function hataMetni(hata: unknown): string {
  if (hata instanceof SunucuHatasi) return SUNUCU_HATALARI[hata.kod] ?? 'Sunucu isteği tamamlayamadı. Biraz sonra yeniden dene.';
  if (hata instanceof EslemeHatasi) {
    return hata.kod === 'kod' ? 'Kod 8 karakter olmalı. Öteki ekrandakiyle karşılaştır.'
      : hata.kod === 'sure' ? 'Süre doldu. Yeni kodla yeniden dene.'
        : 'Bağlantı doğrulanamadı, cihaz eklenmedi. Yeni kodla yeniden dene.';
  }
  if (hata instanceof ZincirHatasi) {
    return hata.message.includes('sınır') ? 'Hesapta en çok 10 cihaz olabilir. Önce kullanmadığın birini çıkar.'
      : 'Sunucudan gelen cihaz listesi doğrulanamadı. Güvenlik için eşitleme durdu.';
  }
  return 'İşlem tamamlanamadı. Yeniden dene.';
}

/** "Az önce", "12 dk önce", "14:05", "3 gün önce". */
export function neZaman(an: number): string {
  const dakika = Math.floor((Date.now() - an) / 60_000);
  if (dakika < 1) return 'az önce';
  if (dakika < 60) return `${dakika} dk önce`;
  return new Date(an).toLocaleTimeString('tr-TR', {hour: '2-digit', minute: '2-digit'});
}
export function gunMetni(gun: number | undefined): string {
  if (!gun) return 'Henüz eşitlenmedi';
  const fark = bugun() - gun;
  return fark <= 0 ? 'Bugün kullanıldı' : fark === 1 ? 'Dün kullanıldı' : `${fark} gün önce kullanıldı`;
}
