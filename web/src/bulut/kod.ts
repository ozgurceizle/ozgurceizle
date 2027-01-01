import {crc, K, N, rsCoz, rsKodla} from './duzeltme';

/** Veri → hücre fazları: 16 bayt + CRC-32, RS(40,20); her bayt yan yana dört hücrede durur. */
export const HALKA = 5, DILIM = 36, HUCRE = HALKA * DILIM;
export const VERI_BOY = 16;
/** Az dağılımlı veride komşu hücreler aynı anda parlamasın diye karıştırılır. */
const perde = (() => {
  let x = 0x2f6b1d;
  return Uint8Array.from({length: N + 8}, () => ((x = (Math.imul(x, 1103515245) + 12345) >>> 0), x >>> 21));
})();

/** Sıra dilim dilim ilerler: yan yana duran dört hücre aynı baytın, her dokuzuncu hücre bilinen işarettir. */
export const bilinen: {h: number; d: number}[] = [];
export const veriHucre: number[] = [];
for (let i = 0; i < HUCRE; i++) {
  const s = Math.floor(i / HALKA), k = i % HALKA, h = (s & 1 ? HALKA - 1 - k : k) * DILIM + s;
  if (i % 9 === 4) bilinen.push({h, d: Math.floor(0x9c5a72e1b4 / 4 ** bilinen.length) & 3});
  else veriHucre.push(h);
}

/** Hücre başına 0..3: iki bit, iki dik fazın işareti. */
export interface BulutKodu {
  hucre: Uint8Array;
}

export function kodla(veri: Uint8Array): BulutKodu {
  if (veri.length !== VERI_BOY) throw new Error(`bulut: ${VERI_BOY} bayt gerekir`);
  const d = new Uint8Array(K);
  d.set(veri);
  new DataView(d.buffer).setUint32(VERI_BOY, crc(veri, VERI_BOY));
  const c = rsKodla(d), hucre = new Uint8Array(HUCRE);
  veriHucre.forEach((h, i) => (hucre[h] = ((c[i >> 2]! ^ perde[i >> 2]!) >> ((i & 3) * 2)) & 3));
  for (const b of bilinen) hucre[b.h] = b.d;
  return {hucre};
}

/** İlk bayt sürümdür; başka sürümü bu okuyucu tanımaz. */
export const SURUM = 1;

/** Yumuşak çözüm: hücre başına iki bitin işaretli güveni (artı = 0). En zayıf baytlar silinerek denenir. */
export function coz(yumusak: Float32Array): Uint8Array | null {
  const c = new Uint8Array(N), guven: {p: number; g: number}[] = [];
  for (let p = 0; p < N; p++) {
    let b = 0, g = 9;
    for (let k = 0; k < 4; k++) {
      const h = veriHucre[p * 4 + k]! * 2, a = yumusak[h]!, q = yumusak[h + 1]!;
      b |= ((a < 0 ? 1 : 0) | (q < 0 ? 2 : 0)) << (k * 2);
      g = Math.min(g, Math.abs(a), Math.abs(q));
    }
    c[p] = b ^ perde[p]!;
    guven.push({p, g});
  }
  guven.sort((a, b) => a.g - b.g);
  for (const s of [0, 4, 8, 12, 15]) {
    const y = rsCoz(c, guven.slice(0, s).map((x) => x.p));
    if (y && y[0] === SURUM && new DataView(y.buffer).getUint32(VERI_BOY) === crc(y, VERI_BOY)) return y.slice(0, VERI_BOY);
  }
  return null;
}
