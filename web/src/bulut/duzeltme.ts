/** RS(40,20): 20 bayta kadar silik ya da 10 bayta kadar hata düzelir. */
export const K = 20, N = 40;
const E = N - K;

const us = new Uint8Array(512), lg = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  us[i] = us[i + 255] = x;
  lg[x] = i;
  x = (x << 1) ^ (x & 128 ? 0x11d : 0);
}
const carp = (a: number, b: number) => (a && b ? us[lg[a]! + lg[b]!]! : 0);
const bol = (a: number, b: number) => (a ? us[lg[a]! + 255 - lg[b]!]! : 0);

const uretec = (() => {
  let g = [1];
  for (let i = 0; i < E; i++) {
    const y = new Array<number>(g.length + 1).fill(0);
    g.forEach((v, j) => ((y[j]! ^= v), (y[j + 1]! ^= carp(v, us[i]!))));
    g = y;
  }
  return g;
})();

export function rsKodla(veri: Uint8Array): Uint8Array {
  const c = new Uint8Array(N);
  c.set(veri);
  for (let i = 0; i < K; i++) {
    const k = c[i]!;
    if (k) for (let j = 1; j <= E; j++) c[i + j]! ^= carp(uretec[j]!, k);
  }
  c.set(veri);
  return c;
}

/** Sendromları S'ye yazar; kelime temizse 0 döner. */
function sendrom(c: Uint8Array, S: Uint8Array): number {
  let bozuk = 0;
  for (let i = 0; i < E; i++) {
    let s = 0;
    for (let j = 0; j < N; j++) s = (s ? us[lg[s]! + i]! : 0) ^ c[j]!;
    bozuk |= S[i] = s;
  }
  return bozuk;
}

/** `silik`: güvenilmeyen yerler. 2*hata + silik <= 20 ise düzeltir, yoksa null. */
export function rsCoz(al: Uint8Array, silik: number[]): Uint8Array | null {
  const S = new Uint8Array(E), c = al.slice();
  if (!sendrom(c, S)) return c;
  // Berlekamp-Massey, silik yerlerin çarpımından başlar.
  let L = new Uint8Array(E + 1), B = new Uint8Array(E + 1);
  L[0] = 1;
  for (const p of silik) for (let j = E, x = us[N - 1 - p]!; j > 0; j--) L[j]! ^= carp(L[j - 1]!, x);
  B.set(L);
  let d = silik.length;
  for (let r = silik.length; r < E; r++) {
    let f = 0;
    for (let j = 0; j <= d; j++) f ^= carp(L[j]!, S[r - j]!);
    B.copyWithin(1, 0);
    B[0] = 0;
    if (!f) continue;
    const Y = L.slice();
    for (let j = 0; j <= E; j++) Y[j]! ^= carp(f, B[j]!);
    if (2 * d <= r + silik.length) {
      d = r + 1 + silik.length - d;
      for (let j = 0; j <= E; j++) B[j] = bol(L[j]!, f);
    }
    L = Y;
  }
  if (2 * d - silik.length > E) return null;
  const O = new Uint8Array(E);
  for (let i = 0; i < E; i++) for (let j = 0; j <= i; j++) O[i]! ^= carp(S[i - j]!, L[j]!);
  let kok = 0;
  for (let p = 0; p < N; p++) {
    const ters = (255 - (N - 1 - p)) % 255;
    let l = 0, tek = 0, o = 0;
    for (let j = 0; j <= d; j++) {
      const v = L[j] ? us[(lg[L[j]!]! + ters * j) % 255]! : 0;
      l ^= v;
      if (j & 1) tek ^= v;
    }
    if (l) continue;
    if (!tek) return null;
    for (let j = 0; j < E; j++) if (O[j]) o ^= us[(lg[O[j]!]! + ters * j) % 255]!;
    c[p]! ^= bol(o, tek);
    kok++;
  }
  if (kok !== d) return null;
  return sendrom(c, S) ? null : c;
}

/** CRC-32: Reed–Solomon'un yanlış kelimeye oturduğu ender durumu yakalar. */
export const crc = (d: Uint8Array, n: number): number => {
  let c = ~0;
  for (let i = 0; i < n; i++) {
    c ^= d[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return ~c >>> 0;
};
