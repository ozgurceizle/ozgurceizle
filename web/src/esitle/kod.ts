/** Eşitlemenin bayt ve metin dönüşümleri (docs/esitleme-protokolu.md §1). */

const HARFLER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const DEGERLER = new Map([...HARFLER].map((harf, i) => [harf, i]));

export type Baytlar = Uint8Array<ArrayBuffer>;

export function utf8(metin: string): Baytlar {
  return new TextEncoder().encode(metin) as Baytlar;
}

export function metne(baytlar: Uint8Array): string {
  return new TextDecoder('utf-8', {fatal: true}).decode(baytlar);
}

export function b64(baytlar: Uint8Array): string {
  const parcalar: string[] = [];
  for (let i = 0; i < baytlar.length; i += 3) {
    const kalan = baytlar.length - i;
    const n = (baytlar[i]! << 16) | ((baytlar[i + 1] ?? 0) << 8) | (baytlar[i + 2] ?? 0);
    parcalar.push(HARFLER[n >> 18]! + HARFLER[(n >> 12) & 63]! +
      (kalan > 1 ? HARFLER[(n >> 6) & 63]! : '') + (kalan > 2 ? HARFLER[n & 63]! : ''));
  }
  return parcalar.join('');
}

/** Tek bir yazılışı olmayan (dolgulu, artık bitli) metni reddeder; `boy` verilirse uzunluğu da denetler. */
export function b64coz(metin: string, boy?: number): Baytlar {
  const artan = metin.length % 4;
  const sonuc = new Uint8Array(Math.floor((metin.length * 3) / 4));
  let biriken = 0;
  let bit = 0;
  let yer = 0;
  for (const harf of metin) {
    const deger = DEGERLER.get(harf);
    if (deger === undefined) throw new Error('b64 geçersiz');
    biriken = ((biriken << 6) | deger) & 0xfff;
    bit += 6;
    if (bit >= 8) {
      bit -= 8;
      sonuc[yer++] = (biriken >> bit) & 255;
    }
  }
  if (artan === 1 || (biriken & ((1 << bit) - 1)) !== 0) throw new Error('b64 geçersiz');
  if (boy !== undefined && sonuc.length !== boy) throw new Error('b64 uzunluğu yanlış');
  return sonuc;
}

export function birlestir(...parcalar: Uint8Array[]): Baytlar {
  const sonuc = new Uint8Array(parcalar.reduce((toplam, p) => toplam + p.length, 0));
  let yer = 0;
  for (const parca of parcalar) {
    sonuc.set(parca, yer);
    yer += parca.length;
  }
  return sonuc;
}

/** Süresi, ilk farkın yerini belli etmez. */
export function sabitEsit(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let fark = 0;
  for (let i = 0; i < a.length; i++) fark |= a[i]! ^ b[i]!;
  return fark === 0;
}

export function rastgele(boy: number): Baytlar {
  return crypto.getRandomValues(new Uint8Array(boy));
}

/** İmza ve anahtar türetmede amaçları ve alanları birbirinden ayıran metin: E(amaç, a, b, …). */
export function etiket(amac: string, ...alanlar: (string | number)[]): Baytlar {
  const metinler = alanlar.map(String);
  if (metinler.some(alan => alan.includes('\n'))) throw new Error('alanda satır sonu olamaz');
  return utf8(['ozgurceizle-esitleme/v1/' + amac, ...metinler].join('\n'));
}

/** Crockford base32: karıştırılan harfler (I, L, O, U) kullanılmaz. */
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function b32(baytlar: Uint8Array, harf: number): string {
  let sonuc = '';
  for (let i = 0; i < harf; i++) {
    let deger = 0;
    for (let bit = i * 5; bit < i * 5 + 5; bit++) deger = (deger << 1) | (((baytlar[bit >> 3] ?? 0) >> (7 - (bit & 7))) & 1);
    sonuc += B32[deger];
  }
  return sonuc;
}

/** Boşluk, tire ve küçük harf serbesttir; O → 0, I ve L → 1 okunur. Geçersiz harf varsa null. */
export function b32coz(metin: string): Baytlar | null {
  const temiz = metin.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[ILİ]/g, '1');
  const sonuc = new Uint8Array(Math.ceil((temiz.length * 5) / 8));
  for (let i = 0; i < temiz.length; i++) {
    const deger = B32.indexOf(temiz[i]!);
    if (deger < 0) return null;
    for (let j = 0; j < 5; j++) {
      const bit = i * 5 + j;
      if ((deger >> (4 - j)) & 1) sonuc[bit >> 3]! |= 128 >> (bit & 7);
    }
  }
  return sonuc;
}

/** Karşılaştırması kolay olsun, her ekranda aynı görünsün: "739298" → "739 298". */
export const sayiMetni = (sayi: string) => sayi.replace(/^(\d{3})(\d{3})$/, '$1\u00a0$2');
