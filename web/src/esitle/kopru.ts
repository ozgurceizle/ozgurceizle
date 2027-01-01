/**
 * Cihazdaki kayıtlar (localStorage) ile eşitleme defteri arasındaki köprü. Mağaza modüllerini
 * içe aktarmaz: onlar profil seçilmeden yüklenmemeli. Gelen değişikliği depoya yazar ve
 * mağazaların zaten dinlediği `storage` olayıyla duyurur; sayfa yenilenmez.
 */
import type {EpisodeItem, MediaItem} from '../api';
import type {FollowState} from '../follow';
import type {HistoryEntry, Progress} from '../history';
import type {UserList} from '../lists';
import {
  activeProfile, getProfiles, guardian, isDefaultAvatar, MAIN_PROFILE_ID, newProfileId, profileKey, reloadProfiles, renameProfileId,
  replaceProfiles, updateProfile,
  type AvatarStyle, type Profile,
} from '../profiles';
import {writeRaw} from '../rawStorage';
import {alanlar, damgaAni, duzYaz, enYeniDamga, ogeAnahtari, paylasilir, uzakMi, type Damga, type Deger, type Durum} from './birlesim';
import type {Defter, Satir} from './defter';
import {degistirildi, goruldu, islemler, islemleriTasi, profilIslemleriTasi, type Islem} from './silinen';

export const ANAHTARLAR = {
  gecmis: 'ozgurceizle.history.v1',
  liste: 'ozgurceizle.lists.v1',
  takip: 'ozgurceizle.follow.v1',
  kanal: 'ozgurceizle.liveFavorites',
} as const;

const EN_COK_GECMIS = 80;
/** İçerik bilgisi siteye göre az çok değişir: kayıtta bir kez yazılır, cihazlar birbirininkini ezmez. */
const SABIT = new Set(['takip.o', 'oge.o', 'oge.t', 'liste.t', 'profil.t']);
/** Silinemeyen listeler (bkz. lists.ts). */
const YERLESIK: Record<string, string> = {later: 'İzlemek istediklerim', favorites: 'Favorilerim'};
const RESIMLER: readonly unknown[] = ['adventurer', 'bottts', 'funEmoji', 'lorelei', 'thumbs', 'bigSmile', 'title'] satisfies AvatarStyle[];

/** Bu cihazın deposunda yer kalmadı. */
export class YerHatasi extends Error {}
function yerSart(yazildi: boolean) {
  if (!yazildi) throw new YerHatasi('cihazda yer yok');
}

/** Bir kaydın eşitlenen alanları: değer ve o değerin kendi tarihi. */
type Alanlar = Record<string, [deger: Deger, tarih: number]>;
interface Kayit {
  tur: string;
  anahtar: string;
  /** Değişmediyse alanlara bakılmaz; oynatırken bütün geçmiş yeniden yazıya dökülmesin. */
  iz: string;
  /** Yalnız bu cihazda açılan içerikse null: gönderilmez. */
  alanlar(): Alanlar | null;
}

const adi = (tur: string, profil: string, anahtar: string) => JSON.stringify([tur, profil, anahtar]);
const nesneMi = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);
const sayiMi = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const metinMi = (x: unknown): x is string => typeof x === 'string';
const ayniAd = (a: unknown, b: string) => String(a).trim().toLocaleLowerCase('tr-TR') === b.trim().toLocaleLowerCase('tr-TR');
/** Silindiği yazılı kayıt. Boş ama silme damgasız kayıt bozuktur, silme sayılmaz. */
const silik = (d: Durum | undefined) => !!d?.d && !alanlar(d).size;

function oku(anahtar: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(anahtar) ?? 'null');
  } catch {
    return null;
  }
}

/** Yazılamazsa (yer yok) false. */
function yaz(anahtar: string, deger: unknown): boolean {
  const metin = JSON.stringify(deger);
  if (!writeRaw(anahtar, metin)) return false;
  window.dispatchEvent(new StorageEvent('storage', {key: anahtar, newValue: metin}));
  return true;
}

/* -------------------------------------------------- kayıt biçimleri */

const YEREL_AG = String.raw`(?:10|127|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d+){2,3}`;
/** Bu cihazın vekili ya da ev köprüsü (47330): ikisi de asıl adresi `u`da taşır. */
const VEKIL = new RegExp(String.raw`^http:\/\/(?:(?:127\.0\.0\.1|localhost):\d+|${YEREL_AG}:47330)\/[a-z]+\?(.*)`, 'i');
const EV_ADRESI = new RegExp(String.raw`^https?:\/\/(?:[^/?#]*@)?${YEREL_AG}(?:[:/?#]|$)`, 'i');
/** Vekilin portu ve anahtarı bu oturuma özeldir: afişin yalnız asıl adresi çıkar, ev ağındaki bir adres hiç çıkmaz. */
function afis(poster: unknown): string {
  const sorgu = VEKIL.exec(String(poster))?.[1];
  const asil = sorgu === undefined ? poster : new URLSearchParams(sorgu).get('u');
  return uzakMi(asil) && !EV_ADRESI.test(asil) ? asil : '';
}

/** İçeriğin cihazlar arasında taşınan hali; gidene de gelene de uygulanır. Başka cihazda açılmayacaksa null. */
function paketle(x: unknown): (MediaItem & Record<string, Deger>) | null {
  if (!nesneMi(x) || !paylasilir(x)) return null;
  const ekler = ['originalTitle', 'year', 'rating', 'description'].filter(ad => metinMi(x[ad])).map(ad => [ad, x[ad]]);
  const digerleri = (Array.isArray(x.alternateMatches) ? x.alternateMatches : [])
    .filter(m => nesneMi(m) && uzakMi(m.url) && metinMi(m.title) && metinMi(m.providerId) && ['movie', 'series'].includes(m.mediaType))
    .map(m => ({providerId: m.providerId, providerName: String(m.providerName ?? ''), url: m.url, title: m.title, mediaType: m.mediaType}));
  return {
    title: x.title, url: x.url, poster: afis(x.poster), mediaType: x.mediaType, providerId: x.providerId,
    providerName: metinMi(x.providerName) ? x.providerName : '', episodes: [], alternateMatches: digerleri, ...Object.fromEntries(ekler),
  };
}
/** Gelen içerik. Afişi, açan cihazın vekilinden geçecek biçimde saklanır (bkz. proxyUrl.ts). */
function icerik(x: unknown): MediaItem | null {
  const p = paketle(x);
  return p && {...p, poster: p.poster && `http://127.0.0.1:0/img?u=${encodeURIComponent(p.poster)}&r=${encodeURIComponent(p.url)}`};
}

const ilerleme = (p: Progress): Deger => [Math.round(p.position), Math.round(p.duration), p.finished ? 1 : 0, p.updatedAt];
function ilerlemeOku(x: unknown): Progress | null {
  if (!Array.isArray(x) || !x.slice(0, 4).every(sayiMi) || x.length < 4) return null;
  return {position: Math.max(0, x[0]), duration: Math.max(0, x[1]), finished: x[2] === 1, updatedAt: x[3]};
}
const bolum = (x: unknown): (EpisodeItem & Record<string, Deger>) | null =>
  nesneMi(x) && uzakMi(x.url) && metinMi(x.title) && sayiMi(x.season) && sayiMi(x.episode)
    ? {title: x.title, url: x.url, season: x.season, episode: x.episode} : null;

const BOLUM = 'b:';
/** Numarasız bölümün anahtarı adresidir (bkz. history.ts `episodeKey`). */
const bolumAdi = (ad: string) => /^s-?\d+e-?\d+$/.test(ad) || uzakMi(ad);
const bolumAlani = (alan: string) => alan.startsWith(BOLUM) && bolumAdi(alan.slice(BOLUM.length));
const sonHal = (e: HistoryEntry): Deger => [...(ilerleme(e) as Deger[]), bolum(e.episode), bolum(e.next)];

function gecmisAlanlari(e: HistoryEntry): Alanlar | null {
  const o = paketle(e.item);
  if (!o) return null;
  return Object.fromEntries([
    ['o', [o, e.updatedAt]],
    // Kalınan yer ile hangi bölüm olduğu birbirinden ayrılamaz: tek alan.
    ['s', [sonHal(e), e.updatedAt]],
    ...Object.entries(e.episodes ?? {}).filter(([ad, p]) => bolumAdi(ad) && nesneMi(p) && ilerlemeOku(ilerleme(p)))
      .map(([ad, p]) => [BOLUM + ad, [ilerleme(p), p.updatedAt]]),
  ]);
}

function gecmisKur(anahtar: string, a: Map<string, Deger>, yerel?: HistoryEntry): HistoryEntry | null {
  const s = a.get('s');
  const son = ilerlemeOku(s);
  const item = icerik(a.get('o'));
  if (!son || !item) return null;
  const bolumler = [...a].filter(([ad]) => ad.startsWith(BOLUM))
    .map(([ad, p]): [string, Progress | null] => [ad.slice(BOLUM.length), ilerlemeOku(p)])
    .filter((x): x is [string, Progress] => bolumAdi(x[0]) && !!x[1]);
  // Yalnız bu cihazda açılan bölümler defterde yoktur, burada durur.
  const buradakiler = Object.entries(yerel?.episodes ?? {}).filter(([ad]) => !bolumAdi(ad));
  const kurulan = {...son, key: anahtar, episode: bolum((s as Deger[])[4]), next: bolum((s as Deger[])[5])};
  return {
    ...(yerel && duzYaz(sonHal(yerel)) === duzYaz(s) ? yerel : kurulan),
    item: yerel && duzYaz(paketle(yerel.item)) === duzYaz(paketle(item)) ? yerel.item : item,
    episodes: Object.fromEntries([...buradakiler, ...bolumler]),
  };
}

function takipAlanlari(s: FollowState): Alanlar | null {
  const o = paketle(s.item);
  // Ne zaman görüldüğü bilinmez; iki cihaz ilk birleşirken çok görülen kalsın diye tarih yerine sayısı yazılır.
  return o && {o: [o, s.checkedAt], g: [s.seenCount, s.seenCount]};
}

function takipKur(a: Map<string, Deger>, yerel?: FollowState): FollowState | null {
  const g = a.get('g');
  const item = icerik(a.get('o'));
  if (!sayiMi(g) || !item) return null;
  // Yeni bölüm var mı, her cihaz kendi denetler; ortak olan nereye kadar görüldüğüdür.
  return yerel ? {...yerel, seenCount: g, latestCount: Math.max(g, yerel.latestCount)}
    : {seenCount: g, latestCount: g, latest: null, checkedAt: 0, item};
}

/* ---------------------------------------------- ebeveyn sınırları */

type Sinirlar = Pick<Profile, 'maxAge' | 'dailyMinutes' | 'bedtime'>;
/** Alan → profildeki adı. Üçünde de küçük olan sıkıdır. */
const SINIRLAR = {y: 'maxAge', s: 'dailyMinutes', u: 'bedtime'} as const;
type SinirAlani = keyof typeof SINIRLAR;
const SINIR_ALANLARI = Object.keys(SINIRLAR) as SinirAlani[];

const SINIR_BICIMI: Record<SinirAlani, (x: unknown) => boolean> = {
  y: x => sayiMi(x) && Number.isInteger(x) && x > 0 && x <= 18,
  s: x => sayiMi(x) && x > 0 && x <= 1440,
  // 06:00'dan erken yatma saati profili bütün gün kilitler.
  u: x => metinMi(x) && /^(?:0[6-9]|1\d|2[0-3]):[0-5]\d$/.test(x),
};
const siki = <T extends string | number>(a: T | undefined, b: T | undefined) => (a === undefined ? b : b === undefined || a < b ? a : b);
const ikisindenSiki = (a: Sinirlar, b: Sinirlar): Sinirlar => ({
  maxAge: siki(a.maxAge, b.maxAge), dailyMinutes: siki(a.dailyMinutes, b.dailyMinutes), bedtime: siki(a.bedtime, b.bedtime),
});
/** Hesaptaki sınırlar; biçimi bozuk olanın yerine yereldeki kalır. */
const sinirlarOku = (a: Map<string, Deger>, yerel?: Sinirlar): Sinirlar => Object.fromEntries(
  SINIR_ALANLARI.map(alan => [SINIRLAR[alan], !a.has(alan) ? undefined : SINIR_BICIMI[alan](a.get(alan)) ? a.get(alan) : yerel?.[SINIRLAR[alan]]]),
);

function profilAlanlari(p: Profile): Alanlar {
  // İlk profil her cihazda vardır: adı ya da resmi seçilmemişse seçilmiş olanı ezmesin.
  const tarih = (secilmis: boolean) => (p.id === MAIN_PROFILE_ID ? (secilmis ? 1 : 0) : p.createdAt);
  return {
    ad: [p.name, tarih(p.name !== 'Ben')],
    r: [[p.avatarStyle, p.avatarSeed], tarih(!isDefaultAvatar(p))],
    y: [p.maxAge ?? null, tarih(!!p.maxAge)],
    s: [p.dailyMinutes ?? null, tarih(!!p.dailyMinutes)],
    u: [p.bedtime ?? null, tarih(!!p.bedtime)],
    t: [p.createdAt, p.createdAt],
  };
}

/** `sinirlar` verilmezse hesaptakiler geçer. */
function profilKur(id: string, a: Map<string, Deger>, yerel?: Profile, sinirlar = sinirlarOku(a, yerel)): Profile | null {
  const [ad, r] = [a.get('ad'), a.get('r')];
  if (!metinMi(ad) || !ad.trim() || !Array.isArray(r) || !RESIMLER.includes(r[0]) || !metinMi(r[1])) return null;
  const {maxAge: _y, dailyMinutes: _s, bedtime: _u, ...kalan} = yerel ?? {createdAt: Number(a.get('t')) || 0};
  return {
    ...kalan, id, name: ad.slice(0, 24), avatarStyle: r[0] as AvatarStyle, avatarSeed: r[1],
    ...Object.fromEntries(Object.entries(sinirlar).filter(([, x]) => x !== undefined)),
  };
}

/* ------------------------------------------------- cihazdaki kayıtlar */

const harita = <T>(ham: unknown) => new Map(Object.entries(nesneMi(ham) ? ham : {}).filter(([, x]) => nesneMi(x))) as Map<string, T>;
const gecmisOku = (profil: string) => harita<HistoryEntry>(oku(profileKey(ANAHTARLAR.gecmis, profil)));
const takipOku = (profil: string) => harita<FollowState>(oku(profileKey(ANAHTARLAR.takip, profil)));
function listeOku(profil: string): UserList[] {
  const ham = oku(profileKey(ANAHTARLAR.liste, profil));
  return (Array.isArray(ham) ? ham : []).filter(l => nesneMi(l) && metinMi(l.id) && metinMi(l.name) && Array.isArray(l.entries));
}
function kanalOku(profil: string): string[] {
  const ham = oku(profileKey(ANAHTARLAR.kanal, profil));
  return Array.isArray(ham) ? [...new Set(ham.filter(metinMi))] : [];
}

/** Kanallar dışındaki yerel kayıtlar (onların sırası deftere de bağlıdır). */
function* yerelKayitlar(profil: string): Generator<Kayit> {
  for (const [anahtar, e] of gecmisOku(profil)) {
    if (ilerlemeOku(ilerleme(e))) yield {
      tur: 'gecmis', anahtar, iz: `${e.updatedAt}|${Object.keys(e.episodes ?? {}).length}`, alanlar: () => gecmisAlanlari(e),
    };
  }
  for (const [anahtar, s] of takipOku(profil)) {
    if (sayiMi(s.seenCount) && sayiMi(s.latestCount)) yield {tur: 'takip', anahtar, iz: String(s.seenCount), alanlar: () => takipAlanlari(s)};
  }
  for (const l of listeOku(profil)) {
    const acilis = Number(l.createdAt) || 0;
    yield {tur: 'liste', anahtar: l.id, iz: l.name, alanlar: () => ({ad: [l.name, acilis], t: [acilis, acilis]})};
    for (const e of l.entries) {
      if (metinMi(e?.key)) yield {
        tur: 'oge', anahtar: JSON.stringify([l.id, e.key]), iz: 'var',
        alanlar: () => {
          const o = paketle(e.item);
          const eklenme = Number(e.addedAt) || 0;
          return o && {o: [o, eklenme], t: [eklenme, eklenme]};
        },
      };
    }
  }
}

/** Bu cihazda eşitlenecek bir şey var mı? Hesaba bağlanırken ne yapılacağı ancak o zaman sorulur. */
export const yerelVeriVar = () => getProfiles().some(p => {
  if (p.id !== MAIN_PROFILE_ID || p.name !== 'Ben' || !isDefaultAvatar(p) || p.maxAge || p.dailyMinutes || p.bedtime || kanalOku(p.id).length) return true;
  for (const {tur, anahtar, iz, alanlar: ver} of yerelKayitlar(p.id)) if (!(tur === 'liste' && YERLESIK[anahtar] === iz) && ver()) return true;
  return false;
});

const sira = (a: Map<string, Deger>) => Number(a.get('s')) || 0;
const yeniOlan = (a: Damga, b: Damga | undefined) => (b && b > a ? b : a);

/* ------------------------------------------------------------- köprü */

export class Kopru {
  /** Son bakılan hal: ne yerel ne defter değiştiyse kayda yeniden bakılmaz. */
  readonly #bakilan = new Map<string, {iz: string; durum: Durum | undefined}>();
  /** Deftere geçen son işlemin sırası. Defter diske yazılınca `islemleriOnayla`ya verilir. */
  islenen = 0;
  /** Bu cihazdaki işlemlerin son damgası. */
  #sonDamga: Damga = '';
  /** Yerelde olan, defterdekinden eski. */
  #farkli = false;

  constructor(readonly defter: Defter) {}

  get farkli() {
    return this.#farkli;
  }

  #satirlar = (tur: string, profil: string): Satir[] => this.defter.satirlar().filter(s => s.tur === tur && s.profil === profil);

  #canli(tur: string, profil: string): [string, Map<string, Deger>][] {
    return this.#satirlar(tur, profil).map(({anahtar, durum}): [string, Map<string, Deger>] => [anahtar, alanlar(durum)]).filter(([, a]) => a.size);
  }

  /** Başka cihazda silinmiş ama buradan henüz kaldırılmamış profilin silinme damgası. */
  #silinme(id: string): Damga | undefined {
    const durum = id === MAIN_PROFILE_ID ? undefined : this.defter.al('profil', '', id);
    return silik(durum) ? durum!.d : undefined;
  }

  /** Silinmiş profilde sonradan bu cihazda bir şey izlendi ya da eklendi: sorulmadan yok edilmez. */
  #sonradanKullanildi = (id: string, silinme: Damga) => this.defter.satirlar().some(s => s.profil === id &&
    Object.values(s.durum.a).some(([damga, deger]) => deger !== null && damga > silinme && damga.endsWith(this.defter.saat.cihaz)));

  /** İşlemin yapıldığı an, sunucu saatiyle. */
  #an = (islem: Islem) => islem.an - Date.now() + this.defter.saat.simdi();

  /**
   * İşlem yapıldığı anın damgasını alır: geç işlense de sonradan yapılanı ezmez. Yapılırken ekranda olan
   * değer saat farkı yüzünden daha ileri tarihliyse şimdiki damgayla o da geçilir; o zaman true.
   */
  #gecmeli = (islem: Islem, eski: Damga | undefined): boolean =>
    !!eski && damgaAni(eski) >= Math.floor(this.#an(islem)) && eski <= yeniOlan(islem.gorulen, this.#sonDamga);

  #sonraMi = (islem: Islem, damga: Damga) => this.#an(islem) > damgaAni(damga) || this.#gecmeli(islem, damga);

  #damgalandi(tur: string, profil: string, anahtar: string) {
    const durum = this.defter.al(tur, profil, anahtar);
    if (durum) this.#sonDamga = yeniOlan(this.#sonDamga, enYeniDamga(durum));
  }

  #sil(islem: Islem) {
    const {tur, profil, anahtar, alanlar: yalniz} = islem;
    if (yalniz) {
      const durum = this.defter.al(tur, profil, anahtar);
      this.defter.koyTarihli(tur, profil, anahtar, yalniz.filter(ad => durum?.a[ad] || bolumAlani(ad))
        .map(ad => [ad, null, this.#gecmeli(islem, durum?.a[ad]?.[0]) ? undefined : this.#an(islem)]));
      return this.#damgalandi(tur, profil, anahtar);
    }
    const sil = (t: string, p: string, k: string) => {
      const durum = this.defter.al(t, p, k);
      // Başka cihazda olabilir, daha buraya gelmemiştir. Yalnız bu cihazda açılan dosyanın adı ise silme kaydıyla da çıkmaz.
      if (!durum && !islem.paylasilir && t !== 'kanal') return;
      this.defter.sil(t, p, k, this.#gecmeli(islem, durum && enYeniDamga(durum)) ? undefined : islem.an);
      this.#damgalandi(t, p, k);
    };
    sil(tur, profil, anahtar);
    for (const s of this.defter.satirlar()) {
      if (tur === 'profil' ? s.profil === anahtar
        : tur === 'liste' && s.tur === 'oge' && s.profil === profil && ogeAnahtari(s.anahtar)?.[0] === anahtar) sil(s.tur, s.profil, s.anahtar);
    }
  }

  /**
   * Kullanıcının bu cihazda yaptıklarını deftere geçirir; defter değiştiyse true. İşlemi yazılı olmayan
   * fark kullanıcının değişikliği değildir: kendi eski tarihiyle girer, defterde yenisi varsa o kalır.
   */
  yakala(profiller?: string[]): boolean {
    reloadProfiles();
    const bekleyen = new Map<string, Islem[]>();
    const bakilacak = new Set(profiller ?? getProfiles().map(p => p.id));
    /** Kaydı deftere daha girmemiş bölümlerin silinmesi: kayıttan sonra yazılır. */
    const sonraSil: Islem[] = [];
    let degisti = false;
    for (const islem of islemler()) {
      if (islem.sira <= this.islenen) continue;
      if (islem.degisti) {
        const ad = adi(islem.tur, islem.profil, islem.anahtar);
        bekleyen.set(ad, [...(bekleyen.get(ad) ?? []), islem]);
        bakilacak.add(islem.tur === 'profil' ? islem.anahtar : islem.profil);
      } else if (islem.alanlar && !this.defter.al(islem.tur, islem.profil, islem.anahtar)) {
        sonraSil.push(islem);
        bakilacak.add(islem.profil);
      } else {
        this.#sil(islem);
        degisti = true;
      }
      this.islenen = islem.sira;
    }
    const isle = (profil: string, kayit: Kayit, dirilis?: number[]) => {
      const onceki = this.defter.al(kayit.tur, profil, kayit.anahtar);
      this.#isle(profil, kayit, bekleyen.get(adi(kayit.tur, profil, kayit.anahtar)) ?? [], dirilis);
      degisti = this.defter.al(kayit.tur, profil, kayit.anahtar) !== onceki || degisti;
    };
    for (const p of getProfiles()) {
      const silinme = this.#silinme(p.id);
      if (silinme && !bekleyen.get(adi('profil', '', p.id))?.some(i => this.#sonraMi(i, silinme))) {
        // Profil silik kalır ama burada yapılanlar deftere girer: `uygula` onları görünce kullanıcıya sordurur.
        for (const k of [...yerelKayitlar(p.id), ...this.#kanalKayitlari(p.id, bekleyen)]) {
          if (bekleyen.has(adi(k.tur, p.id, k.anahtar))) isle(p.id, k);
        }
        continue;
      }
      isle('', {tur: 'profil', anahtar: p.id, iz: duzYaz(profilAlanlari(p)), alanlar: () => profilAlanlari(p)}, silinme ? [damgaAni(silinme)] : []);
      if (this.#silinme(p.id) || !bakilacak.has(p.id)) continue;
      // Başka cihaz sildi ama kullanıcı sonradan burada değiştirdi: profille ya da listeyle silinen kayıtlar da geri yazılır.
      const dirilis = (tur: string, profil: string, anahtar: string) => {
        const durum = this.defter.al(tur, profil, anahtar);
        return durum?.d && !silik(durum) ? [damgaAni(durum.d)] : [];
      };
      const profilin = dirilis('profil', '', p.id);
      let listenin: number[] = [];
      for (const k of yerelKayitlar(p.id)) {
        isle(p.id, k, k.tur === 'oge' ? [...profilin, ...listenin] : profilin);
        // Listenin öğeleri hemen ardından gelir.
        if (k.tur === 'liste') listenin = dirilis('liste', p.id, k.anahtar);
      }
      for (const k of this.#kanalKayitlari(p.id, bekleyen)) isle(p.id, k, profilin);
    }
    for (const islem of sonraSil) {
      this.defter.koyTarihli(islem.tur, islem.profil, islem.anahtar, islem.alanlar!.filter(bolumAlani).map(ad => [ad, null, this.#an(islem)]));
      degisti = true;
    }
    if (this.#sonDamga) goruldu(this.#sonDamga);
    return degisti;
  }

  /**
   * Sıra numarası yalnız kullanıcının eklediği ya da yerini değiştirdiği kanala verilir: komşularının
   * arasına girer. Ötekilerinki defterdekidir; aradan silinen ya da başka cihazda taşınan burada değişiklik sayılmaz.
   */
  #kanalKayitlari(profil: string, bekleyen: Map<string, Islem[]>): Kayit[] {
    const kanallar = kanalOku(profil);
    const defterde = new Map(this.#canli('kanal', profil).map(([k, a]) => [k, sira(a)]));
    const son = Math.max(0, ...defterde.values());
    const secilen = kanallar.map(k => bekleyen.has(adi('kanal', profil, k)));
    let siralar: (number | undefined)[] = kanallar.map((k, i) => (secilen[i] ? undefined : defterde.get(k)));
    for (const [i, s] of siralar.entries()) {
      if (s !== undefined) continue;
      const once = siralar[i - 1];
      const sonraki = secilen[i] ? siralar.slice(i + 1).find(x => x !== undefined) : undefined;
      const yeni = sonraki === undefined ? Math.max(son, once ?? 0) + 1 : once === undefined ? sonraki - 1 : (once + sonraki) / 2;
      if (once !== undefined && sonraki !== undefined && !(once < yeni && yeni < sonraki)) {
        // Araya girecek yer kalmamış: hepsi buradaki sırayla yeniden numaralanır.
        siralar = kanallar.map((_, n) => n + 1);
        const islem = bekleyen.get(adi('kanal', profil, kanallar[i]!))!;
        for (const k of kanallar) bekleyen.set(adi('kanal', profil, k), islem);
        break;
      }
      siralar[i] = yeni;
    }
    return kanallar.map((anahtar, i) => ({tur: 'kanal', anahtar, iz: 'var', alanlar: () => ({s: [siralar[i]!, 1]})}));
  }

  /** `dirilis`: kaydın içinde durduğu, silindikten sonra geri gelen profilin ve listenin silinme anları. */
  #isle(profil: string, {tur, anahtar, iz: hamIz, alanlar: ver}: Kayit, bekleyen: Islem[], dirilis: number[] = []) {
    const ad = adi(tur, profil, anahtar);
    const iz = `${hamIz}|${dirilis}`;
    const durum = this.defter.al(tur, profil, anahtar);
    const bakilan = this.#bakilan.get(ad);
    if (!bekleyen.length && bakilan?.iz === iz && bakilan.durum === durum) return;
    const defterde = durum ? alanlar(durum) : new Map<string, Deger>();
    // Profil ya da liste silinirken içindekiler de art arda damgalanmıştır.
    const birlikte = !!durum?.d && dirilis.some(an => Math.abs(damgaAni(durum.d!) - an) < 1000);
    let dirildi = false;
    const yerel = Object.entries(ver() ?? {});
    const yazilan: [string, Deger, number | undefined][] = [];
    const islemi = new Map(bekleyen.flatMap(i => (i.alanlar ?? yerel.map(([alan]) => alan)).map((alan): [string, Islem] => [alan, i])));
    // Kaldırılan sınır boş alandır, silinmiş profili tek başına yaşatmaz; hiç değişmeyen açılış tarihi yaşatır.
    if (tur === 'profil' && bekleyen.length) islemi.set('t', bekleyen.at(-1)!);
    for (const [alan, [deger, tarih]] of yerel) {
      const eski = duzYaz(defterde.get(alan) ?? null);
      const islem = islemi.get(alan);
      // Değiştirilip eski haline getirilen de kullanıcının son kararıdır: yeni damgasını alır.
      if ((!islem && eski === duzYaz(deger)) || (eski !== 'null' && SABIT.has(`${tur}.${alan}`) && !(islem && tur === 'profil'))) continue;
      const yeniden = birlikte && !durum!.a[alan];
      dirildi ||= yeniden;
      const enSon = [durum?.d, durum?.a[alan]?.[0]].reduce<Damga>(yeniOlan, '');
      // Kayıt yaşıyor ama alanı eksik: araya giren silme onu düşürmüş; onsuz başka cihazda kurulamaz.
      const eksik = defterde.size > 0 && !durum?.a[alan] && !alan.startsWith(BOLUM);
      const geri = !islem && (yeniden || eksik);
      // Ebeveyn sınırını yalnız kullanıcının işlemi değiştirir.
      if (!islem && !geri && tur === 'profil' && eski !== 'null' && Object.hasOwn(SINIRLAR, alan)) continue;
      // Tarihsiz olan şimdi değişmiştir.
      yazilan.push([alan, deger, islem ? (this.#gecmeli(islem, enSon) ? undefined : this.#an(islem))
        : !geri ? tarih : durum?.d ? this.defter.saat.ardi(durum.d) : undefined]);
    }
    if (yazilan.length) this.defter.koyTarihli(tur, profil, anahtar, yazilan);
    if (bekleyen.length || dirildi) this.#damgalandi(tur, profil, anahtar);
    const yeni = this.defter.al(tur, profil, anahtar);
    const kalan = yeni ? alanlar(yeni) : new Map<string, Deger>();
    this.#farkli ||= yerel.some(([alan, [deger]]) => !SABIT.has(`${tur}.${alan}`) && duzYaz(kalan.get(alan) ?? null) !== duzYaz(deger));
    this.#bakilan.set(ad, {iz, durum: yeni});
  }

  /**
   * İlk bağlanmada: bu cihazın aynı adlı profil ve listeleri hesaptakilerin yerine geçer, yoksa
   * "Çocuklar" iki tane olurdu. `ayri`: kullanıcı karışmasın dedi, ada göre hiçbir şey eşlenmez.
   * Sonuç hemen depoya yazılır; yarıda kalsa da yeniden karar verilmez. Yazılamazsa hata verir.
   */
  adlariEsle(ayri = false) {
    reloadProfiles();
    for (const {id} of getProfiles()) {
      let p = getProfiles().find(x => x.id === id)!;
      if (this.#silinme(id)) {
        // Hesaptan ayrıyken başka cihazda silinmiş. Buradaki kayıtlar bağlanırken yok olmaz, yeni profil sayılır.
        p = {...p, id: newProfileId(), deletedElsewhere: undefined};
        yerSart(renameProfileId(id, p));
        profilIslemleriTasi(id, p.id);
      }
      const hesapta = this.#canli('profil', '');
      const yerelde = (id: string) => getProfiles().some(x => x.id === id);
      const kendisi = hesapta.find(([id]) => id === p.id);
      if (ayri && !kendisi && hesapta.some(([, a]) => ayniAd(a.get('ad'), p.name))) {
        const dolu = (ad: string) => hesapta.some(([, a]) => ayniAd(a.get('ad'), ad)) || getProfiles().some(x => ayniAd(x.name, ad));
        let n = 2;
        while (dolu(`${p.name.slice(0, 21)} ${n}`)) n++;
        updateProfile(p.id, {name: `${p.name.slice(0, 21)} ${n}`});
      }
      const [hedef, a] = kendisi ?? (ayri || p.id === MAIN_PROFILE_ID ? undefined
        : hesapta.find(([id, x]) => !yerelde(id) && ayniAd(x.get('ad'), p.name))) ?? [];
      if (!hedef || !a) continue;
      // Birleşen iki profilin sınırlarından sıkı olan kalır: bağlanmak ne buradakini ne hesaptakini gevşetir.
      const hesaptaki = sinirlarOku(a);
      const sinirlar = ikisindenSiki(p, hesaptaki);
      const yeni = kendisi ? {...p, ...sinirlar} : profilKur(hedef, a, {...p, createdAt: Number(a.get('t')) || 0}, sinirlar);
      if (!yeni) continue;
      if (!kendisi) {
        yerSart(renameProfileId(p.id, yeni));
        profilIslemleriTasi(p.id, hedef);
      } else if (duzYaz(yeni) !== duzYaz(p)) yerSart(replaceProfiles(getProfiles().map(x => (x.id === p.id ? yeni : x))));
      const sikilasan = SINIR_ALANLARI.filter(alan => sinirlar[SINIRLAR[alan]] !== hesaptaki[SINIRLAR[alan]]);
      if (sikilasan.length) degistirildi({tur: 'profil', profil: '', anahtar: hedef, alanlar: sikilasan});
    }
    if (ayri) return;
    for (const {id: profil} of getProfiles()) {
      const listeler = listeOku(profil);
      const kimlikler = new Set(listeler.map(l => l.id));
      const yeniler = new Map<string, string>();
      for (const l of listeler) {
        if (this.defter.al('liste', profil, l.id)) continue;
        const hedef = this.#canli('liste', profil).find(([id, a]) => !kimlikler.has(id) && ayniAd(a.get('ad'), l.name));
        if (!hedef) continue;
        kimlikler.add(hedef[0]);
        yeniler.set(l.id, hedef[0]);
        Object.assign(l, {id: hedef[0], name: String(hedef[1].get('ad')), createdAt: Number(hedef[1].get('t')) || 0});
      }
      if (!yeniler.size) continue;
      islemleriTasi(i => {
        if (i.profil !== profil || (i.tur !== 'liste' && i.tur !== 'oge')) return i;
        const [liste, icerikAnahtari] = (i.tur === 'oge' && ogeAnahtari(i.anahtar)) || [i.anahtar];
        const yeni = yeniler.get(liste);
        return yeni === undefined ? i : {...i, anahtar: icerikAnahtari === undefined ? yeni : JSON.stringify([yeni, icerikAnahtari])};
      });
      yerSart(yaz(profileKey(ANAHTARLAR.liste, profil), listeler));
    }
  }

  /** Defterdekini cihaza yazar; hepsi yazılabildiyse true. Hemen öncesinde `yakala` çağrılmış olmalı. */
  uygula(): boolean {
    reloadProfiles();
    let tamam = this.#profiller();
    for (const {id} of getProfiles()) {
      if (this.#silinme(id)) continue;
      const yazildi = [this.#gecmis(id), this.#takip(id), this.#listeler(id), this.#kanallar(id)].every(Boolean);
      tamam &&= yazildi;
    }
    this.#farkli = !tamam;
    this.#sonDamga = '';
    if (tamam) goruldu(this.defter.satirlar().reduce<Damga>((x, s) => yeniOlan(x, enYeniDamga(s.durum)), ''));
    return tamam;
  }

  #profiller(): boolean {
    const eskiler = getProfiles();
    const acik = activeProfile()?.id;
    const satirlar = this.#canli('profil', '');
    // PIN burada konmuştur; onu bilmeyen cihaz sınırı gevşetemez, yalnız sıkılaştırabilir.
    const korumali = !!guardian();
    // Silinen profil açıksa, PIN'liyse ya da sonradan kullanıldıysa kullanıcı burada onaylayana dek verisiyle durur.
    const kalan = eskiler.flatMap((p): Profile[] => {
      const silinme = this.#silinme(p.id);
      const {deletedElsewhere, ...kendisi} = p;
      if (!silinme) return [deletedElsewhere ? kendisi : p];
      return p.id === acik || p.pin || this.#sonradanKullanildi(p.id, silinme) ? [{...kendisi, deletedElsewhere: true}] : [];
    });
    const yeni = kalan.map(p => {
      const a = satirlar.find(([id]) => id === p.id)?.[1];
      if (!a) return p;
      const gelen = sinirlarOku(a, p);
      return profilKur(p.id, a, p, korumali ? ikisindenSiki(p, gelen) : gelen) ?? p;
    });
    for (const [id, a] of satirlar) {
      const kurulan = yeni.some(p => p.id === id) ? null : profilKur(id, a);
      // Ebeveyn görmeden açılmasın: çocuk başka cihazda sınırsız profil açmış olabilir.
      if (kurulan) yeni.push(korumali ? {...kurulan, arrived: true} : kurulan);
    }
    return duzYaz(yeni) === duzYaz(eskiler) || replaceProfiles(yeni);
  }

  /** Geçmiş ve takip: anahtarı içerik olan haritalar. */
  #harita<T extends {item: MediaItem}>(
    tur: 'gecmis' | 'takip', profil: string, eski: Map<string, T>,
    kur: (anahtar: string, a: Map<string, Deger>, yerel?: T) => T | null, ver: (x: T) => Alanlar | null,
  ) {
    const yeni = new Map(eski);
    const govde = (x: T) => duzYaz(Object.entries(ver(x) ?? {}).filter(([alan]) => !SABIT.has(`${tur}.${alan}`)).map(([alan, [d]]) => [alan, d]).sort(([x], [y]) => (x! < y! ? -1 : 1)));
    let degisti = false;
    for (const {anahtar, durum} of this.#satirlar(tur, profil)) {
      const yerel = eski.get(anahtar);
      // Yalnız bu cihazda açılan içerik, aynı adlı kayıt gelse de durur.
      if (yerel && !paketle(yerel.item)) continue;
      if (silik(durum)) {
        degisti = yeni.delete(anahtar) || degisti;
        continue;
      }
      const kurulan = kur(anahtar, alanlar(durum), yerel);
      if (!kurulan || (yerel && govde(yerel) === govde(kurulan))) continue;
      yeni.set(anahtar, kurulan);
      degisti = true;
    }
    return {yeni, degisti};
  }

  #gecmis(profil: string): boolean {
    const eski = gecmisOku(profil);
    const {yeni, degisti} = this.#harita('gecmis', profil, eski, gecmisKur, gecmisAlanlari);
    if (!degisti) return true;
    const sirali = [...yeni].sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, EN_COK_GECMIS);
    // Yalnız 80'e sığmayan eski kayıtlar geldiyse yazacak bir şey yok.
    if (sirali.length === eski.size && sirali.every(([k, e]) => eski.get(k) === e)) return true;
    return yaz(profileKey(ANAHTARLAR.gecmis, profil), Object.fromEntries(sirali));
  }

  #takip(profil: string): boolean {
    const {yeni, degisti} = this.#harita('takip', profil, takipOku(profil), (_, a, yerel) => takipKur(a, yerel), takipAlanlari);
    return !degisti || yaz(profileKey(ANAHTARLAR.takip, profil), Object.fromEntries(yeni));
  }

  #listeler(profil: string): boolean {
    const eski = listeOku(profil);
    const listeler = new Map(eski.map(l => [l.id, {...l, entries: [...l.entries]}]));
    for (const {anahtar, durum} of this.#satirlar('liste', profil)) {
      const ad = alanlar(durum).get('ad');
      if (metinMi(ad)) listeler.set(anahtar, {id: anahtar, createdAt: Number(alanlar(durum).get('t')) || 0, entries: [], ...listeler.get(anahtar), name: ad});
      else if (silik(durum) && !Object.hasOwn(YERLESIK, anahtar)) listeler.delete(anahtar);
    }
    for (const {anahtar, durum} of this.#satirlar('oge', profil)) {
      const [liste, icerikAnahtari] = ogeAnahtari(anahtar) ?? [];
      if (liste === undefined || icerikAnahtari === undefined) continue;
      const a = alanlar(durum);
      const item = icerik(a.get('o'));
      if (item && !listeler.has(liste) && Object.hasOwn(YERLESIK, liste)) listeler.set(liste, {id: liste, name: YERLESIK[liste]!, createdAt: 0, entries: []});
      const hedef = listeler.get(liste);
      if (!hedef) continue;
      const i = hedef.entries.findIndex(e => e.key === icerikAnahtari);
      if (i >= 0 && silik(durum) && paketle(hedef.entries[i]!.item)) hedef.entries.splice(i, 1);
      else if (i < 0 && item) {
        hedef.entries.push({key: icerikAnahtari, item, addedAt: Number(a.get('t')) || 0});
        hedef.entries.sort((x, y) => y.addedAt - x.addedAt);
      }
    }
    const yeni = [...listeler.values()];
    return duzYaz(yeni) === duzYaz(eski) || yaz(profileKey(ANAHTARLAR.liste, profil), yeni);
  }

  #kanallar(profil: string): boolean {
    const eski = kanalOku(profil);
    const yeni = this.#canli('kanal', profil).sort((a, b) => sira(a[1]) - sira(b[1]) || (a[0] < b[0] ? -1 : 1)).map(([k]) => k);
    return duzYaz(yeni) === duzYaz(eski) || yaz(profileKey(ANAHTARLAR.kanal, profil), yeni);
  }
}
