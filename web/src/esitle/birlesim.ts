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

/** Cihaz saati geri gitse ya da yanlış olsa da hep ileri giden saat. */
export class Saat {
  #ms = 0;
  #sayac = 0;

  constructor(readonly cihaz: string, readonly simdi: () => number, son?: Damga) {
    if (son) this.gor(son);
  }

  /** Başka cihazın damgası görülünce ondan geri kalınmaz: sonraki yerel değişiklik onu geçer. */
  gor(damga: Damga) {
    const ms = parseInt(damga.slice(0, 9), 36);
    const sayac = parseInt(damga.slice(9, 13), 36);
    if (ms > this.#ms || (ms === this.#ms && sayac > this.#sayac)) {
      this.#ms = ms;
      this.#sayac = sayac;
    }
  }

  yeni(): Damga {
    const ms = Math.floor(this.simdi());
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

  /** Eşitleme açılmadan önceki kayıt kendi tarihiyle girer; gelecekteki tarih şimdiye çekilir. */
  gecmis(ms: number): Damga {
    return damgala(Math.min(Math.max(0, ms || 0), this.simdi()), 0, this.cihaz);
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
  return [durum.d, ...Object.values(durum.a).map(([damga]) => damga)].filter((x): x is Damga => !!x).sort().at(-1);
}
