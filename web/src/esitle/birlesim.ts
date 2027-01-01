/**
 * Çakışan değişiklikleri her cihazda aynı sonuca vardıran birleştirme
 * (docs/esitleme-protokolu.md §8). İşlem sırası ve tekrarı sonucu değiştirmez.
 */

/** Metin olarak karşılaştırılan mantıksal an: ms + sayaç + cihaz. */
export type Damga = string;
export type Deger = string | number | boolean | null | Deger[] | {[alan: string]: Deger};

export interface Durum {
  /** Kaydın bütünüyle silindiği an; bundan eski alanlar yok sayılır. */
  d?: Damga;
  a: Record<string, [Damga, Deger]>;
}

const DAMGA = /^[0-9a-z]{13}[A-Za-z0-9_-]{22}$/;
const otuzAlti = (n: number, hane: number) => n.toString(36).padStart(hane, '0');
const EN_SAYAC = 36 ** 4 - 1;
/** 2100: bundan ileri damga uydurmadır, alınmaz ve üretilmez. */
export const EN_GEC = 4.102e12;

export function damgala(ms: number, sayac: number, cihaz: string): Damga {
  return otuzAlti(Math.max(0, Math.floor(ms)), 9) + otuzAlti(sayac, 4) + cihaz;
}

export const damgaAni = (damga: Damga) => parseInt(damga.slice(0, 9), 36);
export const damgalar = (durum: Durum): Damga[] =>
  [durum.d, ...Object.values(durum.a).map(([damga]) => damga)].filter((x): x is Damga => !!x);

/** Cihaz saati geri gitse ya da yanlış olsa da hep ileri giden saat. */
export class Saat {
  #ms = 0;
  #sayac = 0;

  constructor(readonly cihaz: string, readonly simdi: () => number, son?: Damga) {
    if (son) this.gor(son);
  }

  /** Verilmiş ya da görülmüş en ileri an. */
  get son() {
    return this.#ms;
  }

  sifirla(ms: number) {
    this.#ms = ms;
    this.#sayac = EN_SAYAC;
  }

  /** Başka cihazın damgası görülünce ondan geri kalınmaz: sonraki yerel değişiklik onu geçer. */
  gor(damga: Damga) {
    const ms = damgaAni(damga);
    const sayac = parseInt(damga.slice(9, 13), 36);
    if (ms > this.#ms || (ms === this.#ms && sayac > this.#sayac)) {
      this.#ms = ms;
      this.#sayac = sayac;
    }
  }

  /** Öncekilerin hepsini geçen damga; `an`, olduğu bilinen geçmiş zamandır. */
  yeni(an = Infinity): Damga {
    const ms = Math.floor(Math.min(an, this.simdi()));
    if (ms > this.#ms) {
      this.#ms = ms;
      this.#sayac = 0;
    } else if (this.#sayac < EN_SAYAC) this.#sayac++;
    else if (this.#ms < EN_GEC) {
      this.#ms++;
      this.#sayac = 0;
    }
    return damgala(this.#ms, this.#sayac, this.cihaz);
  }

  /**
   * Silinmeyi aşıp yaşayan kaydın düşen alanları silmenin hemen ardıyla tarihlenir: şimdiki an, sonradan
   * yapılmış ama daha gelmemiş bir işi ezerdi. Silme ileri tarihliyse undefined; onu yalnız `yeni` geçer.
   */
  ardi(silme: Damga): number | undefined {
    const an = damgaAni(silme) + 1;
    return an <= this.simdi() ? an : undefined;
  }

  /** Eşitleme açılmadan önceki kayıt kendi tarihiyle girer; gelecekteki tarih şimdiye çekilir. */
  gecmis(ms: number): Damga {
    const damga = damgala(Math.min(Math.max(0, ms || 0), this.simdi()), 0, this.cihaz);
    this.gor(damga);
    return damga;
  }
}

/** Alan sırası sonucu etkilemesin diye anahtarları sıralı yazar. */
export function duzYaz(deger: unknown): string {
  if (Array.isArray(deger)) return `[${deger.map(duzYaz).join(',')}]`;
  if (deger && typeof deger === 'object') {
    return `{${Object.keys(deger).sort().map(k => `${JSON.stringify(k)}:${duzYaz((deger as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(deger) ?? 'null';
}

const buyuk = (a: [Damga, Deger], b: [Damga, Deger]) =>
  a[0] !== b[0] ? a[0] > b[0] : duzYaz(a[1]) >= duzYaz(b[1]);

export function birlestirDurum(a: Durum, b: Durum): Durum {
  const d = a.d && b.d ? (a.d > b.d ? a.d : b.d) : a.d ?? b.d;
  // Alan adları dışarıdan gelir: "__proto__" gibi bir ad nesneyi bozmasın.
  const alanlar = new Map<string, [Damga, Deger]>();
  for (const kaynak of [a, b]) {
    for (const [ad, yeni] of Object.entries(kaynak.a)) {
      const eski = alanlar.get(ad);
      if ((!d || yeni[0] > d) && (!eski || buyuk(yeni, eski))) alanlar.set(ad, yeni);
    }
  }
  const sonuc: Durum = {a: Object.fromEntries(alanlar)};
  if (d) sonuc.d = d;
  return sonuc;
}

export const ayniDurum = (a: Durum | undefined, b: Durum | undefined) => duzYaz(a) === duzYaz(b);

/** Değeri olan alan kalmadıysa kayıt silinmiş demektir. */
export function alanlar(durum: Durum): Map<string, Deger> {
  return new Map(Object.entries(durum.a).filter(([, [, deger]]) => deger !== null).map(([ad, [, deger]]) => [ad, deger]));
}

/** Şifresi doğru ama biçimi bozuk kayıt (yeni ya da hatalı sürüm) birleştirmeye sokulmaz. */
export function durumOku(ham: unknown): Durum | null {
  const d = ham as Durum | null;
  if (!d || typeof d !== 'object' || !d.a || typeof d.a !== 'object' || Array.isArray(d.a)) return null;
  const damgaMi = (x: unknown): x is Damga => typeof x === 'string' && DAMGA.test(x) && x.slice(0, 9) <= otuzAlti(EN_GEC, 9);
  if (d.d !== undefined && !damgaMi(d.d)) return null;
  if (!Object.values(d.a).every(alan => Array.isArray(alan) && alan.length === 2 && damgaMi(alan[0]))) return null;
  return d.d ? {d: d.d, a: d.a} : {a: d.a};
}

export function enYeniDamga(durum: Durum): Damga | undefined {
  return damgalar(durum).sort().at(-1);
}

/* ------------------------------------------- kayıt biçimleri (§4) */

const metin = (x: unknown) => typeof x === 'string';
const sayi = (x: unknown) => Number.isFinite(x);
const nesne = (x: unknown) => !!x && typeof x === 'object' && !Array.isArray(x);
const ilerleme = (x: unknown) => Array.isArray(x) && x.length >= 4 && x.slice(0, 4).every(sayi);
const resim = (x: unknown) => Array.isArray(x) && x.length >= 2 && x.slice(0, 2).every(metin);
const yaDaYok = (uygun: (x: unknown) => boolean) => (x: unknown) => x === null || uygun(x);

const TURLER = new Map(Object.entries({
  gecmis: {o: nesne, s: ilerleme},
  takip: {o: nesne, g: sayi},
  liste: {ad: metin, t: sayi},
  oge: {o: nesne, t: sayi},
  kanal: {s: sayi},
  profil: {ad: metin, r: resim, y: yaDaYok(sayi), s: yaDaYok(sayi), u: yaDaYok(metin), t: sayi},
  cihaz: {ad: metin, g: sayi},
}).map(([tur, a]) => [tur, new Map<string, (x: unknown) => boolean>(Object.entries(a))]));

const alanDenetimi = (tur: string, alan: string) =>
  (tur === 'gecmis' && alan.startsWith('b:') ? yaDaYok(ilerleme) : TURLER.get(tur)?.get(alan));

/** Tanınmayan alan yeni sürümündür, geçer. */
export const alanUygun = (tur: string, alan: string, deger: unknown) => alanDenetimi(tur, alan)?.(deger) ?? true;

const KIMLIK = /^[A-Za-z0-9_-]{1,40}$/;

const YEREL_AD = /^(?:(?:.*\.)?localhost|127\..*|0\.0\.0\.0|\[::1?\]|\[::ffff:7f.*)\.?$/;
/** Başka cihazda da açılan adres: dosya, yerel sunucu ya da cihazın kendi vekili değil. */
export function uzakMi(x: unknown): x is string {
  try {
    const url = new URL(String(x));
    return metin(x) && /^https?:$/.test(url.protocol) && !YEREL_AD.test(url.hostname);
  } catch {
    return false;
  }
}

/** Başka cihaza gönderilebilen içerik. Ötekilerin adı bile cihazdan çıkmaz. */
export function paylasilir(x: unknown): boolean {
  const {title, url, mediaType, providerId} = (nesne(x) ? x : {}) as Record<string, unknown>;
  return metin(title) && !!title && uzakMi(url) && (mediaType === 'movie' || mediaType === 'series') && metin(providerId);
}

/** `oge` anahtarı: [liste, içerik]. */
export function ogeAnahtari(anahtar: string): [string, string] | null {
  try {
    const x: unknown = JSON.parse(anahtar);
    return Array.isArray(x) && x.length === 2 && x.every(metin) ? (x as [string, string]) : null;
  } catch {
    return null;
  }
}

/** Türünün biçimine uymayan kayıt cihaza hiç yazılamaz ya da silme sanılırdı. */
export function kayitUygun({tur, profil, anahtar, durum}: {tur: string; profil: string; anahtar: string; durum: Durum}): boolean {
  if (![tur, profil, anahtar].every(metin) || !anahtar) return false;
  const profilde = TURLER.has(tur) && tur !== 'profil' && tur !== 'cihaz';
  if (profilde ? !KIMLIK.test(profil) : TURLER.has(tur) ? profil || !KIMLIK.test(anahtar) : profil && !KIMLIK.test(profil)) return false;
  if (tur === 'oge' && !ogeAnahtari(anahtar)) return false;
  const a = Object.entries(durum.a);
  // Canlı alanı kalmayan kayıt ancak silme damgasıyla silinmiş sayılır.
  if (!durum.d && a.every(([alan, [, deger]]) => deger === null && alanDenetimi(tur, alan))) return false;
  return a.every(([alan, [, deger]]) => alanUygun(tur, alan, deger));
}
