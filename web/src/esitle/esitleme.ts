/**
 * Hesap ve eşitlemenin çalışan hali: açılış, zamanlama ve ekranların kullandığı işlemler.
 * Arayüz çerçevesi içermez; React `useSyncExternalStore` ile, TV sürümü kendi sinyaliyle dinler.
 */
import {activeProfile, getProfiles, MAIN_PROFILE_ID, newProfileId, renameProfileId, splitMainProfile, subscribeProfiles} from '../profiles';
import {writeRaw} from '../rawStorage';
import {watchWrites} from '../storage';
import {iptalSart, Sunucu, SunucuHatasi} from './ag';
import {ADRES, ESITLENDI} from './baslat';
import {alanlar} from './birlesim';
import {Defter} from './defter';
import {CihazDeposu} from './depo';
import {bulutOku, EslemeHatasi, kodGoster, kodOku, koduGir, type Onay} from './esle';
import {Hesap, VazgecmeHatasi, type HesapKaydi} from './hesap';
import {ANAHTARLAR, Kopru, YerHatasi} from './kopru';
import {ACIK_ANAHTARI, islemleriOnayla, kuyruguBagla, kuyruguSil, profilIslemleriTasi} from './silinen';
import {etkinCihazlar, ZincirHatasi} from './zincir';

/** "Ayrı profil olarak ekle" denmiş: yeni profilin kimliği, taşınınca AYRILDI. İlk birleşme bitene dek durur. */
const AYRI = 'ozgurceizle.esitleme.ayri';
const AYRILDI = 'tamam';
/** Ölçülmüş sunucu saati farkı: saati yanlış cihaz, sunucuya ulaşmadan da doğru damga atar. */
const FARK = 'ozgurceizle.esitleme.fark';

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
  /** Gösterilmiş ama kullanıcının henüz "yazdım" demediği kurtarma kodu; uygulama kapansa da durur. */
  bekleyenKod?: string;
}

/** Bazı kayıtlar sunucunun kabul ettiğinden büyük. */
export class SigmayanHatasi extends Error {}
/** Yenilemesi yarıda kalan kurtarma kodu varken hesap kapatılıyor: eski kod artık geçmeyebilir. */
export class YarimKodHatasi extends Error {}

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
  /** Diskteki son hali. */
  yazilan: HesapKaydi;
  /** Hesap bu cihazda kapatılıyor: süren iş artık hiçbir şey yazmaz. */
  kapandi: boolean;
  calisan?: Promise<void>;
  /** Deftere geçti, sunucuya gönderilmedi. */
  bekliyor: boolean;
  /** Defter bu oturumda cihaza bir kez yazıldı: önceki oturumda yarım kaldıysa tamamlandı. */
  uygulandi: boolean;
  /** Eklenirken vazgeçilen ama geri çıkarılamayan cihaz; listede durdukça söylenir. */
  vazgecilen?: VazgecmeHatasi;
  /** Yarıda kalan kurtarma kodu, kapatmak isteyene söylendi. */
  yarimKodSoylendi?: boolean;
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

let kilitBizde = false;

/** Aynı defteri iki pencere birden yazmasın. Bu özellik olmayan eski WebView'de zaten tek pencere vardır. */
function kilit(): Promise<boolean> {
  const {locks} = navigator as {locks?: LockManager};
  if (!locks || kilitBizde) return Promise.resolve(true);
  return new Promise(sonuc => {
    const vazgec = new AbortController();
    const bekleme = setTimeout(() => {
      sonuc(false);
      vazgec.abort();
    }, 1500);
    locks.request(ACIK_ANAHTARI, {signal: vazgec.signal}, () => {
      clearTimeout(bekleme);
      kilitBizde = true;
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
    if (!await kilit()) {
      baslangic = undefined;
      return guncelle({durum: 'mesgul'});
    }
    depo = await CihazDeposu.ac();
    const kayit = await depo.hesapOku();
    if (!kayit) {
      izleriSil();
      return guncelle({durum: 'kapali', hata: undefined});
    }
    if (!bayrak() && !writeRaw(ACIK_ANAHTARI, 'ilk')) throw new YerHatasi();
    await kur(kayit);
  })().catch(hata => {
    baslangic = undefined;
    guncelle({durum: 'kapali', hata});
  });
}

/** Hesap kapanınca ondan hiçbir şey kalmaz: bekleyen silmeler sonraki hesaba uygulanmasın. */
function izleriSil() {
  localStorage.removeItem(ACIK_ANAHTARI);
  localStorage.removeItem(AYRI);
  localStorage.removeItem(FARK);
  kuyruguSil();
}

async function kur(kayit: HesapKaydi, iptal?: AbortSignal) {
  const hesap = Hesap.ac(new Sunucu(ADRES, undefined, undefined, Number(localStorage.getItem(FARK)) || undefined), kayit);
  const defter = await Defter.ac(depo!, hesap.kim.ad, hesap.sunucu.saat);
  iptalSart(iptal);
  kuyruguBagla(hesap.no);
  acik = {
    hesap, defter, kopru: new Kopru(defter), yazilan: kayit,
    kapandi: false, bekliyor: defter.satirlar().some(s => s.kirli), uygulandi: false,
  };
  ayir();
  watchWrites(anahtar => {
    if ((Object.values(ANAHTARLAR) as string[]).includes(anahtar)) degisti();
  });
  guncelle({durum: 'acik', hata: undefined, ...hesapHali(acik)});
  void esitle();
}

/**
 * Ayrı eklenecek veriyi kendi profiline taşır; taşındıysa (ya da istenmediyse) true. Öteki profiller de
 * yeni kimlik alır: bu hesaptan kalmış olabilirler, eski kimlikleriyle hesaptakine karışırlardı.
 */
function ayir(): boolean {
  const id = localStorage.getItem(AYRI);
  if (!id || id === AYRILDI) return true;
  const ad = buCihazinIsmi().replace(/ \(.*|^\S+ (?=bilgisayar)/, '').replace('bilgisayar', 'Bilgisayar');
  const tasinmis = (x: string) => x === MAIN_PROFILE_ID || x.startsWith(id);
  if (!getProfiles().some(p => p.id === id)) {
    if (!splitMainProfile(ad, id)) return false;
    profilIslemleriTasi(MAIN_PROFILE_ID, id);
  }
  for (const p of getProfiles().filter(x => !tasinmis(x.id))) {
    const yeni = `${id}-${newProfileId().slice(-6)}`;
    if (!renameProfileId(p.id, {...p, id: yeni})) return false;
    profilIslemleriTasi(p.id, yeni);
  }
  return writeRaw(AYRI, AYRILDI);
}

const hesapHali = (a: Acik) => ({cihazlar: cihazlar(), bekleyenKod: a.hesap.bekleyenGecerli ? a.hesap.bekleyenKod?.kod : undefined});

async function hesabiYaz(a: Acik) {
  if (a.kapandi) return;
  const kayit = a.hesap.kayit();
  await depo!.hesapYaz(kayit);
  a.yazilan = kayit;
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
    const a = acik;
    if (!a || a.kapandi) return;
    void yakala(a, [activeProfile()?.id ?? MAIN_PROFILE_ID]).catch(hata => guncelle({hata}));
    if (a.bekliyor) gonderme ??= setTimeout(() => void esitle(), GONDERME);
  }, YAKALAMA);
}

/** Buradaki değişiklikleri deftere geçirir. İşlemler, defter diske yazılmadan kuyruktan düşmez. */
async function yakala(a: Acik, profiller?: string[]) {
  // İlk birleştirme bitmeden defter hesabı bilmez; o sırada her şeyi `tur` toplar.
  if (bayrak() === 'ilk') return;
  await deftere(a, profiller);
}

async function deftere(a: Acik, profiller?: string[]) {
  if (a.kopru.yakala(profiller)) a.bekliyor = true;
  const son = a.kopru.islenen;
  await a.defter.kaydet();
  if (!a.kapandi) islemleriOnayla(son);
}

if (typeof window !== 'undefined') {
  subscribeProfiles(() => acik && degisti());
  document.addEventListener('visibilitychange', () => {
    if (!acik || acik.kapandi) return;
    if (document.hidden) {
      void yakala(acik).catch(hata => guncelle({hata}));
      if (acik.bekliyor) void esitle();
    } else if (Date.now() - sonDeneme > GERI_GELINCE) void esitle();
  });
  window.addEventListener('online', () => void esitle());
  setInterval(() => {
    if (!document.hidden) void esitle();
  }, YOKLAMA);
}

/** Alır, birleştirir, gönderir, ekrana yansıtır. Hata vermez; sonucu durumda yazar. */
export function esitle(): Promise<void> {
  const a = acik;
  if (!a || a.kapandi || simdiki.durum !== 'acik') return Promise.resolve();
  return a.calisan ??= tur(a).finally(() => {
    a.calisan = undefined;
    // Eşitlenirken yapılan değişiklik sonrakini beklemesin; uygulama arka plandaysa bir daha çalışmayabilir.
    if (a.kapandi || !a.bekliyor || simdiki.hata) return;
    if (document.hidden) void esitle();
    else gonderme ??= setTimeout(() => void esitle(), GONDERME);
  });
}

async function tur(a: Acik) {
  const {hesap, defter, kopru} = a;
  clearTimeout(gonderme);
  gonderme = undefined;
  sonDeneme = Date.now();
  guncelle({calisiyor: true});
  let hata: unknown;
  let gelen = false;
  try {
    if (bayrak() === 'ilk') {
      // Önce hesaptakiler alınır ki aynı adlı profil ve listeler ikiye çıkmasın.
      await defter.esitle(hesap);
      if (a.kapandi) return;
      if (!ayir()) throw new YerHatasi();
      kopru.adlariEsle(!!localStorage.getItem(AYRI));
      await deftere(a);
      if (a.kapandi) return;
      localStorage.setItem(ACIK_ANAHTARI, '1');
      localStorage.removeItem(AYRI);
    } else await deftere(a);
    kendiniYaz(hesap, defter);
    a.bekliyor = false;
    gelen = (await defter.esitle(hesap)).length > 0;
  } catch (e) {
    hata = e;
    a.bekliyor = true;
  }
  if (a.kapandi) return;
  const {fark} = hesap.sunucu;
  if (fark !== undefined && Math.abs(fark - Number(localStorage.getItem(FARK))) > 1000) writeRaw(FARK, String(fark));
  try {
    if (bayrak() !== 'ilk') {
      await deftere(a).catch(e => { hata ??= e; });
      if (a.kapandi) return;
      if (gelen || kopru.farkli || !a.uygulandi) {
        // Diske yazım beklenirken yapılan değişiklik de önce deftere geçsin.
        if (kopru.yakala()) a.bekliyor = true;
        a.uygulandi = kopru.uygula();
        window.dispatchEvent(new Event(ESITLENDI));
        if (!a.uygulandi) throw new YerHatasi();
      }
    }
    if (hesap.zincir !== a.yazilan.zincir || hesap.bekleyenKod !== a.yazilan.bekleyenKod) await hesabiYaz(a);
    if (a.vazgecilen && etkinCihazlar(hesap.zincir).includes(a.vazgecilen.ad)) throw a.vazgecilen;
    if (defter.sigmayan) throw new SigmayanHatasi();
  } catch (e) {
    hata ??= e;
  }
  if (a.kapandi) return;
  if (hata) console.warn('eşitleme:', hata);
  guncelle({
    calisiyor: false, hata, ...hesapHali(a),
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

let baglaniyor = false;
/** Cihaz aynı anda tek hesaba bağlanır. */
async function baglanirken<T>(is: () => Promise<T>): Promise<T> {
  if (acik || baglaniyor) throw new Error('hesap zaten açık');
  baglaniyor = true;
  try {
    return await is();
  } finally {
    baglaniyor = false;
  }
}

/** Hesaba geçer. `ayri`: bu cihazdakiler hesapla karışmaz, kendi profiline taşınır. */
async function baglandi(hesap: Hesap, ayri = false, iptal?: AbortSignal) {
  try {
    iptalSart(iptal);
    await depo!.temizle();
    izleriSil();
    if ((ayri && !writeRaw(AYRI, newProfileId())) || !writeRaw(ACIK_ANAHTARI, 'ilk')) throw new YerHatasi();
    await depo!.hesapYaz(hesap.kayit());
    await kur(hesap.kayit(), iptal);
  } catch (hata) {
    izleriSil();
    await depo!.temizle().catch(() => undefined);
    // Vazgeçilen cihaz hesapta adsız durmasın.
    if (etkinCihazlar(hesap.zincir).length > 1) void Hesap.vazgec(hesap.sunucu, hesap.kim, hesap.no);
    throw hata;
  }
}

/**
 * Yeni hesap açar ve kurtarma kodunu verir; kod `koduYazdim` denene dek durumda da durur.
 * Beklerken vazgeçilirse açılan hesap geri silinir, cihaz hesapsız kalır.
 */
export function hesapAc(iptal?: AbortSignal): Promise<string> {
  return baglanirken(async () => {
    const {hesap, kod} = await Hesap.olustur(new Sunucu(ADRES));
    try {
      await baglandi(hesap, false, iptal);
    } catch (hata) {
      if (iptal?.aborted) void hesap.sil().catch(() => undefined);
      throw hata;
    }
    return kod;
  });
}

/** Bu cihazı var olan hesaba eklemek için kod gösterir; sayı onaylanınca bağlanır. */
export async function baglantiKodu(iptal: AbortSignal) {
  const oda = await kodGoster(new Sunucu(ADRES), {iptal});
  return {
    kod: oda.kod.replace(/^(.{4})/, '$1-'),
    bulut: oda.bulut,
    async katilim(): Promise<{sayi: string; onayla(ayri: boolean): Promise<void>}> {
      const {sayi, onayla} = await oda.katilim();
      return {sayi, onayla: ayri => baglanirken(async () => baglandi(await onayla(), ayri, iptal))};
    },
  };
}

/** Kod yanlışsa false. */
export function kurtar(kod: string, ayri: boolean, iptal?: AbortSignal): Promise<boolean> {
  return baglanirken(async () => {
    const hesap = await Hesap.kurtar(new Sunucu(ADRES), kod, iptal);
    if (hesap) await baglandi(hesap, ayri, iptal);
    return !!hesap;
  });
}

/** Hesaptaki cihazda: öteki cihazın gösterdiği kod (yazılan metin) ya da bulut (kameranın okuduğu 16 bayt). */
export async function cihazEkle(gelen: string | Uint8Array, iptal: AbortSignal): Promise<Onay<void>> {
  const girilen = typeof gelen === 'string' ? kodOku(gelen) : bulutOku(gelen);
  if (!girilen) throw new EslemeHatasi('kod');
  const a = acikOlan();
  const {sayi, onayla} = await koduGir(a.hesap, girilen, {iptal});
  return {sayi, async onayla() {
    try {
      await onayla();
    } catch (hata) {
      if (hata instanceof VazgecmeHatasi && !a.kapandi) {
        // Vazgeçenin ekranı kapanmıştır: hesap ekranında söylenir.
        a.vazgecilen = hata;
        guncelle({hata});
      }
      throw hata;
    } finally {
      await hesapDegisti(a);
    }
  }};
}

/** İşlem sunucuda tamamlandı; buraya yazılamaması onu başarısız göstermez, sonraki eşitleme yeniden dener. */
async function hesapDegisti(a: Acik) {
  await hesabiYaz(a).catch(hata => console.warn('eşitleme:', hata));
  if (!a.kapandi) guncelle(hesapHali(a));
}

export async function cihazCikar(ad: string) {
  const a = acikOlan();
  await a.hesap.cikar(ad);
  a.defter.sil('cihaz', '', ad);
  a.bekliyor = true;
  await hesapDegisti(a);
  void esitle();
}

/** Önceki kod henüz yazılmadıysa ve geçerliyse yine o gelir. */
export async function yeniKurtarmaKodu(): Promise<string> {
  const a = acikOlan();
  try {
    return await a.hesap.kurtarmayiYenile(async kayit => {
      if (a.kapandi) throw new Error('hesap kapandı');
      await depo!.hesapYaz(kayit);
      a.yazilan = kayit;
    });
  } finally {
    await hesapDegisti(a);
  }
}

/** Kullanıcı kurtarma kodunu yazdığını söyledi. */
export async function koduYazdim(): Promise<void> {
  const a = acikOlan();
  a.hesap.koduUnut();
  await hesapDegisti(a);
}

async function birak(a: Acik) {
  a.kapandi = true;
  watchWrites(undefined);
  clearTimeout(yakalama);
  clearTimeout(gonderme);
  yakalama = gonderme = undefined;
  // Süren eşitleme, silinen deponun üstüne yazmasın.
  await a.defter.kapat();
  await a.calisan;
  await depo!.temizle();
  izleriSil();
  acik = undefined;
  guncelle({durum: 'kapali', calisiyor: false, cihazlar: [], hata: undefined, son: undefined, bekleyenKod: undefined});
}

/** Bu cihazda kapatır; geçmiş ve listeler cihazda, hesap sunucuda kalır. */
export async function kapat() {
  const a = acikOlan();
  const {hesap} = a;
  if (simdiki.durum === 'acik' && hesap.bekleyenKod && !simdiki.bekleyenKod && !a.yarimKodSoylendi) {
    a.yarimKodSoylendi = true;
    // Geçerliyse kod ekranda belirir; öğrenilemezse kullanıcı bilerek kapatır.
    await hesap.guncelle().catch(() => undefined);
    await hesapDegisti(a);
    if (hesap.bekleyenKod) throw new YarimKodHatasi();
  }
  // Ulaşılamazsa da kapanır; cihaz listede kalırsa öteki cihazdan çıkarılabilir.
  if (simdiki.durum === 'acik' && etkinCihazlar(hesap.zincir).length > 1) await hesap.cikar(hesap.kim.ad).catch(() => undefined);
  await birak(a);
}

/** Hesabı sunucudan siler; her cihazdaki geçmiş ve listeler o cihazda kalır. */
export async function hesabiSil() {
  const a = acikOlan();
  // Önceki denemede sunucudan silinmiş ama cihaz temizlenememiş olabilir.
  if (!a.kapandi) await a.hesap.sil();
  await birak(a);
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
    return hata.kod === 'geri' ? 'Sunucudaki cihaz listesi eskiye dönmüş, eşitleme durdu. Bu cihazda kapatıp yeniden bağlan; cihazdaki kayıtlar silinmez.'
      : hata.message.includes('zincir dolu') ? 'Bu hesapta çok fazla cihaz değişikliği yapılmış, yenisi eklenemiyor.'
      : hata.message.includes('sınır') ? 'Hesapta en çok 10 cihaz olabilir. Önce kullanmadığın birini çıkar.'
      : 'Sunucudan gelen cihaz listesi doğrulanamadı. Güvenlik için eşitleme durdu.';
  }
  if (hata instanceof YerHatasi || (hata as Error | undefined)?.name === 'QuotaExceededError') {
    return 'Cihazda yer kalmadı, eşitleme tamamlanamadı. Yer açıp yeniden dene.';
  }
  if (hata instanceof VazgecmeHatasi) return 'Vazgeçtiğin cihaz hesaba eklenmiş olabilir. Listede “Yeni cihaz” görürsen çıkar.';
  if (hata instanceof YarimKodHatasi) {
    return 'Yeni kurtarma kodu alınırken işlem yarıda kaldı, eski kod artık geçmeyebilir. Önce yeni kodu alıp yaz. Kodsuz kapatmak istiyorsan yeniden dene.';
  }
  if (hata instanceof SigmayanHatasi) return 'Bazı kayıtlar çok büyük olduğu için gönderilemedi. Ötekiler eşitlendi.';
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
