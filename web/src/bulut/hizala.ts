/** Kareleri birbirine oturtur: kayma, dönme, yakınlaşma ve otomatik pozlama birlikte çözülür. */

/** Evrensel düzlemden kareye: z' = a z + b (karmaşık), ışık' = g*ışık + o. Birim: yarım çözünürlük pikseli, merkezden. */
export interface Durus {
  ar: number;
  ai: number;
  bx: number;
  by: number;
  g: number;
  o: number;
}
export interface Kat {
  en: number;
  boy: number;
  kat: number;
  im: Float32Array;
  egim?: Float32Array;
  ters?: Float64Array;
}

/** Simetrik artı-belirli sistemin tersi; tekil ise null. */
export function tersi(m: Float64Array, n: number): Float64Array | null {
  const a = m.slice(), b = new Float64Array(n * n);
  for (let i = 0; i < n; i++) b[i * n + i] = 1;
  for (let i = 0; i < n; i++) {
    const d = a[i * n + i]!;
    if (!(d > 1e-12)) return null;
    for (let j = 0; j < n; j++) (a[i * n + j]! /= d), (b[i * n + j]! /= d);
    for (let k = 0; k < n; k++) {
      const f = a[k * n + i]!;
      if (k === i || !f) continue;
      for (let j = 0; j < n; j++) (a[k * n + j]! -= f * a[i * n + j]!), (b[k * n + j]! -= f * b[i * n + j]!);
    }
  }
  return b;
}

export const bilesik = (w: Durus, p: Durus): Durus => ({
  ar: w.ar * p.ar - w.ai * p.ai, ai: w.ar * p.ai + w.ai * p.ar,
  bx: w.ar * p.bx - w.ai * p.by + w.bx, by: w.ar * p.by + w.ai * p.bx + w.by,
  g: w.g * p.g, o: p.g * w.o + p.o,
});
export const geri = (p: Durus): Durus => {
  const n = p.ar * p.ar + p.ai * p.ai, ar = p.ar / n, ai = -p.ai / n;
  return {ar, ai, bx: -(ar * p.bx - ai * p.by), by: -(ar * p.by + ai * p.bx), g: 1 / p.g, o: -p.o / p.g};
};
export const BIRIM: Durus = {ar: 1, ai: 0, bx: 0, by: 0, g: 1, o: 0};

export function yarila(k: Kat): Kat {
  const en = k.en >> 1, boy = k.boy >> 1, im = new Float32Array(en * boy);
  for (let y = 0, o = 0; y < boy; y++)
    for (let x = 0, p = 2 * y * k.en; x < en; x++, p += 2) im[o++] = (k.im[p]! + k.im[p + 1]! + k.im[p + k.en]! + k.im[p + k.en + 1]!) / 4;
  return {en, boy, kat: k.kat * 2, im};
}

/** Anahtar karenin eğimleri ve 6x6 normal matrisi bir kez kurulur; her kare yalnız fark toplar. */
export function hazirla(k: Kat) {
  const {en, boy, im} = k, e = (k.egim = new Float32Array(en * boy * 2)), H = new Float64Array(36), L = en / 2, j = new Float64Array(6);
  for (let y = 1; y < boy - 1; y++)
    for (let x = 1, p = y * en + 1; x < en - 1; x++, p++) {
      const gx = (e[2 * p] = (im[p + 1]! - im[p - 1]!) / 2), gy = (e[2 * p + 1] = (im[p + en]! - im[p - en]!) / 2);
      const X = (x - (en - 1) / 2) / L, Y = (y - (boy - 1) / 2) / L;
      j[0] = gx * X + gy * Y, j[1] = gy * X - gx * Y, j[2] = gx, j[3] = gy, j[4] = im[p]!, j[5] = 1;
      for (let a = 0; a < 6; a++) for (let b = a; b < 6; b++) H[a * 6 + b]! += j[a]! * j[b]!;
    }
  for (let a = 0; a < 6; a++) for (let b = 0; b < a; b++) H[a * 6 + b] = H[b * 6 + a]!;
  for (let a = 0; a < 4; a++) H[a * 7]! += en * boy * 0.02;
  H[28]! += en * boy * 25;
  H[35]! += 1e-3;
  k.ters = tersi(H, 6) ?? undefined;
}

/** Ters bileşimli Lucas-Kanade: döndürülen sayı kalan farkın karesel ortalaması. */
export function hizala(K: Kat, im: Float32Array, w: Durus, tur: number): number {
  const {en, boy, egim, ters} = K, L = en / 2, cx = (en - 1) / 2, cy = (boy - 1) / 2;
  if (!ters || !egim) return 1e9;
  let kalan = 1e9;
  for (let it = 0; it < tur; it++) {
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, t = 0, n = 0;
    for (let y = 1; y < boy - 1; y++) {
      const Y = y - cy;
      let u = w.ar * (1 - cx) - w.ai * Y + w.bx / K.kat + cx, v = w.ar * Y + w.ai * (1 - cx) + w.by / K.kat + cy;
      for (let x = 1, p = y * en + 1; x < en - 1; x++, p++, u += w.ar, v += w.ai) {
        if (u < 0 || v < 0 || u >= en - 1 || v >= boy - 1) continue;
        const i = u | 0, j = v | 0, a = u - i, q = j * en + i, ust = im[q]! + a * (im[q + 1]! - im[q]!), alt = im[q + en]! + a * (im[q + en + 1]! - im[q + en]!);
        const k = K.im[p]!, e = w.g * (ust + (v - j) * (alt - ust)) + w.o - k, ex = e * egim[2 * p]!, ey = e * egim[2 * p + 1]!, X = x - cx;
        b0 += ex * X + ey * Y, b1 += ey * X - ex * Y, b2 += ex, b3 += ey, b4 += e * k, b5 += e;
        t += e * e, n++;
      }
    }
    if (n < en * boy * 0.25) return 1e9;
    kalan = Math.sqrt(t / n);
    const b = [b0 / L, b1 / L, b2, b3, b4, b5], d = b.map((_, i) => b.reduce((s, v, j) => s + ters[i * 6 + j]! * v, 0));
    const pr = 1 + d[0]! / L, pi = d[1]! / L, N = pr * pr + pi * pi, ar = (w.ar * pr + w.ai * pi) / N, ai = (w.ai * pr - w.ar * pi) / N;
    const dx = d[2]! * K.kat, dy = d[3]! * K.kat;
    w.ar = ar, w.ai = ai;
    w.bx -= ar * dx - ai * dy, w.by -= ar * dy + ai * dx;
    w.g /= 1 + d[4]!, w.o = (w.o - d[5]!) / (1 + d[4]!);
    if (d[2]! ** 2 + d[3]! ** 2 + d[0]! ** 2 + d[1]! ** 2 < 4e-4 && Math.abs(d[4]!) < 0.004) break;
  }
  return kalan;
}
