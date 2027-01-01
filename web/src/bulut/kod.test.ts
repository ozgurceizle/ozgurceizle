import {describe, expect, it} from 'vitest';
import {crc, K, N, rsCoz, rsKodla} from './duzeltme';
import {bilinen, coz, HUCRE, kodla, SURUM, VERI_BOY} from './kod';

/** Tohumlu rastgele: kırılan deneme yeniden kurulabilsin. */
const zar = (a: number) => () => {
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const baytlar = (r: () => number, n: number) => Uint8Array.from({length: n}, () => r() * 256);
const veri = (r: () => number) => baytlar(r, VERI_BOY).fill(SURUM, 0, 1);
/** Kusursuz kameranın göreceği yumuşak değerler. */
const yumusak = (v: Uint8Array) => {
  const {hucre} = kodla(v);
  return Float32Array.from({length: HUCRE * 2}, (_, i) => (hucre[i >> 1]! & (i & 1 ? 2 : 1) ? -1 : 1));
};

describe('hata düzeltme', () => {
  it('sınıra kadar her hata + silik karışımını düzeltir', () => {
    const r = zar(1);
    for (let n = 0; n < 400; n++) {
      const c = rsKodla(baytlar(r, K)), b = c.slice(), s = Math.floor(r() * (N - K + 1)), h = (N - K - s) >> 1;
      const yer = Array.from({length: N}, (_, i) => ({i, z: r()})).sort((x, y) => x.z - y.z).map((x) => x.i);
      for (const p of yer.slice(0, s + h)) b[p] = r() * 256;
      expect(rsCoz(b, yer.slice(0, s))).toEqual(c);
    }
  });
  it('sağlama bilinen değeri verir', () => {
    expect(crc(new TextEncoder().encode('123456789'), 9)).toBe(0xcbf43926);
  });
});

describe('bulut kodu', () => {
  it('kodlanan veri geri okunur', () => {
    const r = zar(2);
    for (let n = 0; n < 50; n++) {
      const v = veri(r);
      expect(coz(yumusak(v))).toEqual(v);
    }
  });
  it('örtülen bir dilimi ve dağınık hataları kaldırır', () => {
    const r = zar(3), v = veri(r), y = yumusak(v);
    // Dilim 6-7 baytı susturur; on zayıf hatayla toplam, düzeltme sınırının (20 silik) hemen altındadır.
    for (let i = 0; i < 10; i++) y[Math.floor(r() * y.length)]! *= -0.2;
    for (let h = 0; h < 5; h++) for (let d = 0; d < 5; d++) y.fill(0, (h * 36 + d) * 2, (h * 36 + d) * 2 + 2);
    expect(coz(y)).toEqual(v);
  });
  it('rastgele hücreleri ve başka sürümü kabul etmez', () => {
    const r = zar(4);
    for (let n = 0; n < 1500; n++) expect(coz(Float32Array.from({length: HUCRE * 2}, () => r() * 2 - 1))).toBeNull();
    expect(coz(yumusak(veri(r).fill(SURUM + 1, 0, 1)))).toBeNull();
  });
  it('işaret hücreleri veriden bağımsızdır, yanlış boy reddedilir', () => {
    const r = zar(5), a = kodla(veri(r)).hucre, b = kodla(veri(r)).hucre;
    for (const {h, d} of bilinen) expect([a[h], b[h]]).toEqual([d, d]);
    expect(() => kodla(new Uint8Array(15))).toThrow();
  });
});
