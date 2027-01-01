import {tersi} from './hizala';
import {bilinen, coz, DILIM, HALKA, HUCRE} from './kod';
import {ALT, INCE, NA} from './oturt';
import {KIVRIM, TUR} from './toz';

/** Hücrenin `a` ince adım dönmüş haldeki yeri. */
const hucre = (c: number, a: number) => (Math.floor(c / DILIM) * NA + (((c % DILIM) * INCE + INCE / 2 + a) % NA)) * 2;

/**
 * Örneklerin veri (`z`) ve kılavuz (`kl`) genliklerinden 16 bayt: hücrelerin fazı toplanır,
 * dönüş bilinen hücrelerden bulunur, çözülür. `faz`: kılavuzun son karedeki fazı.
 */
export function hucreleriOku(z: Float32Array, kl: Float32Array, faz: number): Uint8Array | null {
  // Alt halkalar toplanır; kılavuzun genliği yerel parlaklığı verir.
  const Z = new Float32Array(HALKA * NA * 2), G = new Float32Array(HALKA * NA);
  for (let r = 0, i = 0; r < HALKA; r++)
    for (let a = 0; a < ALT.length; a++)
      for (let k = 0; k < NA; k++, i += 2) {
        const c = r * NA + k;
        Z[c * 2]! += z[i]!;
        Z[c * 2 + 1]! += z[i + 1]!;
        G[c]! += Math.hypot(kl[i]!, kl[i + 1]!);
      }
  const S = new Float32Array(Z.length), ort = G.reduce((a, b) => a + b, 0) / G.length + 1e-9;
  for (let r = 0; r < HALKA; r++)
    for (let k = 0; k < NA; k++) {
      const o = r * NA, a = o + ((k + 1) % NA), b = o + ((k + NA - 1) % NA), c = o + k, g = 1 / (0.25 * ort + 0.5 * G[c]! + 0.25 * (G[a]! + G[b]!));
      for (let q = 0; q < 2; q++) S[c * 2 + q] = (Z[c * 2 + q]! + 0.6 * (Z[a * 2 + q]! + Z[b * 2 + q]!)) * g;
    }
  const l: {a: number; s: number; f: number}[] = [];
  for (let a = 0; a < NA; a++) {
    let x = 0, y = 0;
    for (const b of bilinen) {
      const o = hucre(b.h, a), R = S[o]!, I = S[o + 1]!, m = 1 / (Math.hypot(R, I) + 0.5), p = b.d & 1 ? -1 : 1, q = b.d & 2 ? -1 : 1;
      x += (R * p + I * q) * m;
      y += (I * p - R * q) * m;
    }
    // Kılavuz zamanı da söyler: veri fazı (faz - 3*dönme)/2, yarım tur belirsiz.
    const f = (faz - (3 * a * TUR) / NA) / 2, s = x * Math.cos(f) + y * Math.sin(f);
    l.push({a, s: Math.abs(s), f: f + (s < 0 ? Math.PI : 0)});
  }
  l.sort((a, b) => b.s - a.s);
  for (const {a, f} of l.slice(0, 3)) {
    const c = coz(yumusat(S, a, f));
    if (c) return c;
  }
  return null;
}

/** Satır satır okunan sensörün faz kayması: karar verilmiş noktalardan düzlem oturtulur. */
function yumusat(S: Float32Array, a: number, f: number): Float32Array {
  const y = new Float32Array(HUCRE * 2), d = [f, 0, 0];
  for (let tur = 0; ; tur++) {
    const M = new Float64Array(9), b = [0, 0, 0];
    for (let c = 0; c < HUCRE; c++) {
      const o = hucre(c, a), r = (Math.floor(c / DILIM) + 1.5) / (HALKA + 1), q = (((c % DILIM) + 0.5) * TUR) / DILIM + KIVRIM * r, j = [1, r * Math.cos(q), r * Math.sin(q)];
      const F = d[0]! + d[1]! * j[1]! + d[2]! * j[2]!, C = Math.cos(F), N = Math.sin(F), R = S[o]! * C + S[o + 1]! * N, I = S[o + 1]! * C - S[o]! * N;
      y[c * 2] = R;
      y[c * 2 + 1] = I;
      const p = R < 0 ? -1 : 1, s = I < 0 ? -1 : 1, e = Math.atan2(I * p - R * s, R * p + I * s), g = Math.hypot(R, I), w = g / (g + 0.5);
      for (let i = 0; i < 3; i++) {
        b[i]! += w * j[i]! * e;
        for (let k = 0; k < 3; k++) M[i * 3 + k]! += w * j[i]! * j[k]!;
      }
    }
    M[4]! += 20;
    M[8]! += 20;
    const T = tur < 3 ? tersi(M, 3) : null;
    if (!T) return y;
    for (let i = 0; i < 3; i++) d[i]! += T[i * 3]! * b[0]! + T[i * 3 + 1]! * b[1]! + T[i * 3 + 2]! * b[2]!;
  }
}
