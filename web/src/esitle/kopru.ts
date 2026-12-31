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
  activeProfile, getProfiles, isDefaultAvatar, MAIN_PROFILE_ID, profileKey, renameProfileId, replaceProfiles,
  type AvatarStyle, type Profile,
} from '../profiles';
import {writeRaw} from '../storage';
import {alanlar, duzYaz, type Deger} from './birlesim';
import type {Defter, Satir} from './defter';
import {silinenleriAl} from './silinen';

export const ANAHTARLAR = {
  gecmis: 'ozgurceizle.history.v1',
  liste: 'ozgurceizle.lists.v1',
  takip: 'ozgurceizle.follow.v1',
  kanal: 'ozgurceizle.liveFavorites',
} as const;

const EN_COK_GECMIS = 80;
/** Bundan eski izleme, değişiklik şimdi fark edilse de kendi tarihiyle girer. */
const TAZE = 60_000;
/** İçerik bilgisi siteye göre az çok değişir: kayıtta bir kez yazılır, cihazlar birbirininkini ezmez. */
const SABIT = new Set(['takip.o', 'oge.o', 'oge.t', 'liste.t', 'profil.t']);
const RESIMLER: readonly unknown[] = ['adventurer', 'bottts', 'funEmoji', 'lorelei', 'thumbs', 'bigSmile', 'title'] satisfies AvatarStyle[];

/** Bir kaydın eşitlenen alanları: değer ve o değerin kendi tarihi. */
type Alanlar = Record<string, [deger: Deger, tarih: number]>;
interface Kayit {
  tur: string;
  anahtar: string;
  /** Değişmediyse alanlara bakılmaz; oynatırken bütün geçmiş yeniden yazıya dökülmesin. */
  iz?: string;
  alanlar(): Alanlar;
}

const adi = (tur: string, profil: string, anahtar: string) => JSON.stringify([tur, profil, anahtar]);
const nesneMi = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);
const sayiMi = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const metinMi = (x: unknown): x is string => typeof x === 'string';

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

const VEKIL = /^http:\/\/127\.0\.0\.1:\d+\/([a-z]+)\?(?:k=[0-9a-f]*&)?/;
/** Yalnız bu cihazda açılan içerik: dosya, yerel sunucu. */
const YEREL = /^(?:file|blob|data|content):|^https?:\/\/(?:127\.|localhost)|^[\\/]|^[a-z]:[\\/]/i;

/** Vekilin portu ve anahtarı bu oturuma özeldir, dışarı çıkmaz; alan cihaz kendi vekilini koyar. */
const paketle = (item: MediaItem): Deger => JSON.parse(JSON.stringify({
  ...item, episodes: [], poster: item.poster.replace(VEKIL, 'http://127.0.0.1:0/$1?'),
}));
const icerikMi = (x: unknown): x is MediaItem =>
  nesneMi(x) && metinMi(x.title) && metinMi(x.url) && metinMi(x.poster) && metinMi(x.mediaType) && metinMi(x.providerId);
const icerik = (x: MediaItem): MediaItem => ({
  ...x, providerName: x.providerName ?? '', episodes: [], alternateMatches: Array.isArray(x.alternateMatches) ? x.alternateMatches : [],
});

const ilerleme = (p: Progress): Deger => [Math.round(p.position), Math.round(p.duration), p.finished ? 1 : 0, p.updatedAt];
function ilerlemeOku(x: unknown): Progress | null {
  if (!Array.isArray(x) || !x.slice(0, 4).every(sayiMi) || x.length < 4) return null;
  return {position: Math.max(0, x[0]), duration: Math.max(0, x[1]), finished: x[2] === 1, updatedAt: x[3]};
}
const bolum = (x: unknown): EpisodeItem | null =>
  nesneMi(x) && metinMi(x.url) && metinMi(x.title) && sayiMi(x.season) && sayiMi(x.episode) ? (x as EpisodeItem) : null;

const BOLUM = 'b:';

function gecmisAlanlari(e: HistoryEntry): Alanlar {
  const sonuc: Alanlar = {
    o: [paketle(e.item), e.updatedAt],
    // Kalınan yer ile hangi bölüm olduğu birbirinden ayrılamaz: tek alan.
    s: [[...(ilerleme(e) as Deger[]), e.episode as Deger, e.next as Deger], e.updatedAt],
  };
  for (const [ad, p] of Object.entries(e.episodes ?? {})) {
    if (ilerlemeOku(ilerleme(p))) sonuc[BOLUM + ad] = [ilerleme(p), p.updatedAt];
  }
  return sonuc;
}

function gecmisKur(anahtar: string, a: Map<string, Deger>): HistoryEntry | null {
  const [s, o] = [a.get('s'), a.get('o')];
  const son = ilerlemeOku(s);
  if (!son || !icerikMi(o)) return null;
  const bolumler = [...a].filter(([ad]) => ad.startsWith(BOLUM))
    .map(([ad, p]): [string, Progress | null] => [ad.slice(BOLUM.length), ilerlemeOku(p)])
    .filter((x): x is [string, Progress] => !!x[1]);
  return {
    ...son, key: anahtar, item: icerik(o), episode: bolum((s as Deger[])[4]), next: bolum((s as Deger[])[5]),
    episodes: Object.fromEntries(bolumler),
  };
}

const takipAlanlari = (s: FollowState): Alanlar => ({
  o: [paketle(s.item), s.checkedAt],
  g: [s.seenCount, s.checkedAt],
});

function takipKur(a: Map<string, Deger>, yerel?: FollowState): FollowState | null {
  const [g, o] = [a.get('g'), a.get('o')];
  if (!sayiMi(g) || !icerikMi(o)) return null;
  // Yeni bölüm var mı, her cihaz kendi denetler; ortak olan nereye kadar görüldüğüdür.
  return yerel ? {...yerel, seenCount: g, latestCount: Math.max(g, yerel.latestCount)}
    : {seenCount: g, latestCount: g, latest: null, checkedAt: 0, item: icerik(o)};
}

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

function profilKur(id: string, a: Map<string, Deger>, yerel?: Profile): Profile | null {
  const [ad, r] = [a.get('ad'), a.get('r')];
  if (!metinMi(ad) || !Array.isArray(r) || !RESIMLER.includes(r[0]) || !metinMi(r[1])) return null;
  const {maxAge: _y, dailyMinutes: _s, bedtime: _u, ...kalan} = yerel ?? {createdAt: Number(a.get('t')) || 0};
  const [y, s, u] = [a.get('y'), a.get('s'), a.get('u')];
  return {
    ...kalan, id, name: ad.slice(0, 24), avatarStyle: r[0] as AvatarStyle, avatarSeed: r[1],
    ...(sayiMi(y) && {maxAge: y}), ...(sayiMi(s) && {dailyMinutes: s}), ...(metinMi(u) && {bedtime: u}),
  };
}

const harita = <T>(ham: unknown, gecerli: (x: any) => boolean) =>
  new Map(Object.entries(nesneMi(ham) ? ham : {}).filter(([, x]) => nesneMi(x) && gecerli(x))) as Map<string, T>;
const gecmisOku = (profil: string) =>
  harita<HistoryEntry>(oku(profileKey(ANAHTARLAR.gecmis, profil)), e => icerikMi(e.item) && !!ilerlemeOku(ilerleme(e as Progress)));
const takipOku = (profil: string) =>
  harita<FollowState>(oku(profileKey(ANAHTARLAR.takip, profil)), s => icerikMi(s.item) && sayiMi(s.seenCount) && sayiMi(s.latestCount));
function listeOku(profil: string): UserList[] {
  const ham = oku(profileKey(ANAHTARLAR.liste, profil));
  return (Array.isArray(ham) ? ham : []).filter(l => nesneMi(l) && metinMi(l.id) && metinMi(l.name) && Array.isArray(l.entries));
}
function kanalOku(profil: string): string[] {
  const ham = oku(profileKey(ANAHTARLAR.kanal, profil));
  return Array.isArray(ham) ? [...new Set(ham.filter(metinMi))] : [];
}

/** Bu cihazda eşitlenecek bir şey var mı? Hesaba bağlanırken ne yapılacağı ancak o zaman sorulur. */
export const yerelVeriVar = () => getProfiles().length > 1 ||
  getProfiles().some(({id}) => gecmisOku(id).size || kanalOku(id).length || listeOku(id).some(l => l.entries.length));

const sira = (a: Map<string, Deger>) => Number(a.get('s')) || 0;

/* ------------------------------------------------------------- köprü */

export class Kopru {
  /** Yerel kayıtların son görülen hali. Değişiklik defterle değil bununla bulunur: gelip henüz yazılmamış kayıt geri alınmasın. */
  readonly #taban = new Map<string, {iz?: string; alanlar: Record<string, string>}>();
  /** Defterde yerelden yenisi var. */
  #farkli = false;

  constructor(readonly defter: Defter) {}

  /** Açılışta: geçen sefer eşitlenmiş hali taban alınır, aradaki değişiklik `yakala` ile bulunur. */
  tabanKur() {
    for (const satir of this.defter.satirlar()) {
      const a = alanlar(satir.durum);
      if (a.size) this.#taban.set(adi(satir.tur, satir.profil, satir.anahtar), {
        alanlar: Object.fromEntries([...a].map(([ad, deger]) => [ad, duzYaz(deger)])),
      });
    }
  }

  #alanlar = (tur: string, profil: string, anahtar: string) => {
    const durum = this.defter.al(tur, profil, anahtar);
    return durum && alanlar(durum);
  };

  #canli(tur: string, profil: string): [string, Map<string, Deger>][] {
    return this.#satirlar(tur, profil).map(({anahtar, durum}): [string, Map<string, Deger>] => [anahtar, alanlar(durum)]).filter(([, a]) => a.size);
  }

  #satirlar = (tur: string, profil: string): Satir[] => this.defter.satirlar().filter(s => s.tur === tur && s.profil === profil);

  *#yerel(profil: string): Generator<Kayit> {
    for (const [anahtar, e] of gecmisOku(profil)) {
      if (!YEREL.test(e.item.url)) yield {
        tur: 'gecmis', anahtar, iz: `${e.updatedAt}|${Object.keys(e.episodes ?? {}).length}`, alanlar: () => gecmisAlanlari(e),
      };
    }
    for (const [anahtar, s] of takipOku(profil)) yield {tur: 'takip', anahtar, alanlar: () => takipAlanlari(s)};
    for (const l of listeOku(profil)) {
      const acilis = Number(l.createdAt) || 0;
      yield {tur: 'liste', anahtar: l.id, alanlar: () => ({ad: [l.name, acilis], t: [acilis, acilis]})};
      for (const e of l.entries) {
        if (metinMi(e?.key) && icerikMi(e.item) && !YEREL.test(e.item.url)) yield {
          tur: 'oge', anahtar: JSON.stringify([l.id, e.key]), iz: 'var',
          alanlar: () => ({o: [paketle(e.item), e.addedAt], t: [Number(e.addedAt) || 0, e.addedAt]}),
        };
      }
    }
    // Sıra numarası ancak kullanıcı yer değiştirdiyse yeniden verilir; aradan silinen ötekileri kaydırmaz.
    const kanallar = kanalOku(profil);
    const bilinen = kanallar.map(k => this.#alanlar('kanal', profil, k)).map(a => (a?.size ? sira(a) : null));
    const eskiler = bilinen.filter((n): n is number => n !== null);
    const duzgun = eskiler.every((n, i) => !i || n > eskiler[i - 1]!) && bilinen.slice(0, eskiler.length).every(n => n !== null);
    const son = eskiler.at(-1) ?? 0;
    for (const [i, k] of kanallar.entries()) {
      const s = duzgun ? bilinen[i] ?? son + i - eskiler.length + 1 : i + 1;
      yield {tur: 'kanal', anahtar: k, alanlar: () => ({s: [s, 1]})};
    }
  }

  /** Kullanıcının sildiklerini deftere geçirir. */
  silinenler() {
    for (const {tur, profil, anahtar, alanlar: yalniz} of silinenleriAl()) {
      if (yalniz) {
        if (this.defter.al(tur, profil, anahtar)) this.defter.koy(tur, profil, anahtar, Object.fromEntries(yalniz.map(ad => [ad, null])));
        const taban = this.#taban.get(adi(tur, profil, anahtar));
        for (const ad of yalniz) delete taban?.alanlar[ad];
        continue;
      }
      this.#sil(tur, profil, anahtar);
      if (tur === 'liste') {
        for (const s of this.#satirlar('oge', profil)) if (JSON.parse(s.anahtar)[0] === anahtar) this.#sil('oge', profil, s.anahtar);
      } else if (tur === 'profil') {
        for (const s of this.defter.satirlar()) if (s.profil === anahtar) this.#sil(s.tur, anahtar, s.anahtar);
      }
    }
  }

  #sil(tur: string, profil: string, anahtar: string) {
    this.defter.sil(tur, profil, anahtar);
    this.#taban.delete(adi(tur, profil, anahtar));
  }

  /**
   * Cihazdaki değişiklikleri deftere geçirir; değişen varsa true. `temkinli`: yerelin mi defterin mi
   * yeni olduğu bilinmiyor (ilk bağlanma, yarıda kalmış yazma), her kayıt kendi tarihiyle girer.
   */
  yakala(temkinli: boolean, profiller = getProfiles().map(p => p.id)): boolean {
    let degisti = false;
    const isle = (profil: string, kayit: Kayit) => { degisti = this.#isle(profil, kayit, temkinli) || degisti; };
    for (const p of getProfiles()) {
      if (!this.#silinmis(p.id)) isle('', {tur: 'profil', anahtar: p.id, alanlar: () => profilAlanlari(p)});
    }
    for (const profil of profiller) if (!this.#silinmis(profil)) for (const kayit of this.#yerel(profil)) isle(profil, kayit);
    return degisti;
  }

  /** Başka cihazda silinmiş ama burada açık olduğu için henüz kaldırılmamış profil. */
  #silinmis = (id: string) => id !== MAIN_PROFILE_ID && this.#alanlar('profil', '', id)?.size === 0;

  #isle(profil: string, {tur, anahtar, iz, alanlar: ver}: Kayit, temkinli: boolean): boolean {
    const ad = adi(tur, profil, anahtar);
    const taban = this.#taban.get(ad);
    if (iz && taban?.iz === iz) return false;
    const satir = this.#alanlar(tur, profil, anahtar);
    const simdi: Record<string, string> = {};
    const yeni: Record<string, Deger> = {};
    let degisti = false;
    for (const [alan, [deger, tarih]] of Object.entries(ver())) {
      const metin = simdi[alan] = duzYaz(deger);
      const defterde = duzYaz(satir?.get(alan) ?? null);
      if (taban?.alanlar[alan] === metin || defterde === metin) continue;
      if (defterde !== 'null' && SABIT.has(`${tur}.${alan}`)) continue;
      degisti = true;
      if (!temkinli && (tur !== 'gecmis' || Date.now() - tarih < TAZE)) yeni[alan] = deger;
      else {
        this.defter.koy(tur, profil, anahtar, {[alan]: deger}, tarih);
        if (duzYaz(this.#alanlar(tur, profil, anahtar)?.get(alan) ?? null) !== metin) this.#farkli = true;
      }
    }
    if (Object.keys(yeni).length) this.defter.koy(tur, profil, anahtar, yeni);
    this.#taban.set(ad, {iz, alanlar: simdi});
    return degisti;
  }

  /**
   * İlk bağlanmada: bu cihazın aynı adlı profil ve listeleri hesaptakilerin yerine geçer, yoksa
   * "Çocuklar" iki tane olurdu.
   */
  adlariEsle() {
    const ayni = (a: string, b: string) => a.trim().toLocaleLowerCase('tr-TR') === b.trim().toLocaleLowerCase('tr-TR');
    const bul = (tur: string, profil: string, ad: string, dolu: Set<string>) =>
      this.#canli(tur, profil).find(([id, a]) => !dolu.has(id) && ayni(String(a.get('ad')), ad))?.[0];
    for (const p of getProfiles()) {
      if (p.id === MAIN_PROFILE_ID || this.defter.al('profil', '', p.id)) continue;
      const hedef = bul('profil', '', p.name, new Set(getProfiles().map(x => x.id)));
      if (!hedef) continue;
      renameProfileId(p.id, hedef);
      // Hesaptaki profilin yaş ve süre sınırı geçerlidir, buradaki ayarlar onu gevşetemez.
      this.#gorulmus('profil', '', hedef, profilAlanlari(p));
    }
    for (const {id: profil} of getProfiles()) {
      const listeler = listeOku(profil);
      const kimlikler = new Set(listeler.map(l => l.id));
      let degisti = false;
      for (const l of listeler) {
        if (this.defter.al('liste', profil, l.id)) continue;
        const hedef = bul('liste', profil, l.name, kimlikler);
        if (!hedef) continue;
        kimlikler.add(l.id = hedef);
        this.#gorulmus('liste', profil, hedef, {ad: [l.name, 0]});
        degisti = true;
      }
      if (degisti) yaz(profileKey(ANAHTARLAR.liste, profil), listeler);
    }
  }

  /** Yereldeki değer değişiklik sayılmaz; `uygula` hesaptakini yazar. */
  #gorulmus(tur: string, profil: string, anahtar: string, a: Alanlar) {
    this.#taban.set(adi(tur, profil, anahtar), {alanlar: Object.fromEntries(Object.entries(a).map(([alan, [d]]) => [alan, duzYaz(d)]))});
  }

  get farkli() {
    return this.#farkli;
  }

  /** Defterdekini cihaza yazar; hepsi yazılabildiyse true. Hemen öncesinde `yakala` çağrılmış olmalı. */
  uygula(): boolean {
    this.#profiller();
    let tamam = true;
    for (const {id} of getProfiles()) {
      if (this.#silinmis(id)) continue;
      const yazildi = [this.#gecmis(id), this.#takip(id), this.#listeler(id), this.#kanallar(id)].every(Boolean);
      tamam &&= yazildi;
    }
    this.#farkli = !tamam;
    // Yeni hal taban olur; defterle aynı olduğu için burada yeni değişiklik çıkmaz.
    if (tamam) {
      // Silinmiş olan artık burada yok; kullanıcı yeniden eklerse yeni kayıt sayılsın.
      for (const s of this.defter.satirlar()) if (!alanlar(s.durum).size) this.#taban.delete(adi(s.tur, s.profil, s.anahtar));
      this.yakala(false);
    }
    return tamam;
  }

  #profiller() {
    const eskiler = getProfiles();
    const acik = activeProfile()?.id;
    const satirlar = new Map(this.#satirlar('profil', '').map(s => [s.anahtar, alanlar(s.durum)]));
    const kalan = eskiler.filter(p => p.id === MAIN_PROFILE_ID || p.id === acik || satirlar.get(p.id)?.size !== 0);
    const yeni = kalan.map(p => (satirlar.get(p.id)?.size ? profilKur(p.id, satirlar.get(p.id)!, p) ?? p : p));
    for (const [id, a] of satirlar) {
      const kurulan = a.size && !yeni.some(p => p.id === id) ? profilKur(id, a) : null;
      if (kurulan) yeni.push(kurulan);
    }
    if (duzYaz(yeni) !== duzYaz(eskiler)) replaceProfiles(yeni);
  }

  /** Geçmiş ve takip: anahtarı içerik olan haritalar. */
  #harita<T>(tur: 'gecmis' | 'takip', profil: string, eski: Map<string, T>, kur: (anahtar: string, a: Map<string, Deger>, yerel?: T) => T | null, ver: (x: T) => Alanlar) {
    const yeni = new Map(eski);
    const govde = (x: T) => duzYaz(Object.entries(ver(x)).filter(([alan]) => !SABIT.has(`${tur}.${alan}`)).map(([alan, [d]]) => [alan, d]));
    let degisti = false;
    for (const {anahtar, durum} of this.#satirlar(tur, profil)) {
      const a = alanlar(durum);
      const yerel = eski.get(anahtar);
      if (!a.size) {
        degisti = yeni.delete(anahtar) || degisti;
        continue;
      }
      const kurulan = kur(anahtar, a, yerel);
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
      const a = alanlar(durum);
      const ad = a.get('ad');
      if (!a.size) listeler.delete(anahtar);
      else if (metinMi(ad)) listeler.set(anahtar, {id: anahtar, createdAt: Number(a.get('t')) || 0, entries: [], ...listeler.get(anahtar), name: ad});
    }
    for (const {anahtar, durum} of this.#satirlar('oge', profil)) {
      const [liste, icerikAnahtari] = JSON.parse(anahtar) as [string, string];
      const hedef = listeler.get(liste);
      if (!hedef) continue;
      const a = alanlar(durum);
      const o = a.get('o');
      const i = hedef.entries.findIndex(e => e.key === icerikAnahtari);
      if (!a.size && i >= 0) hedef.entries.splice(i, 1);
      else if (i < 0 && icerikMi(o)) {
        hedef.entries.push({key: icerikAnahtari, item: icerik(o), addedAt: Number(a.get('t')) || 0});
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
