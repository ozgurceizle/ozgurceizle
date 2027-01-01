import {tersi, type Durus} from './hizala';
import {genligiEsitle, KABA, ORNEK, yer, type Oturus} from './oturt';
import {F_KLAVUZ, F_VERI, TUR} from './toz';

/** Hizalanmış kare: yarım çözünürlük (2x2 toplam), sekizde bir çözünürlük ve evrensel düzleme duruş. */
export interface Kare {
  t: number;
  yari: Uint16Array;
  kucuk: Float32Array;
  d: Durus;
}

/** Kare başına dört ağırlık: veri ve kılavuz sıklığının gerçek/sanal parçası. Sabit ışığa ve yavaş kaymaya diktir. */
export function suzgec(D: Kare[], t: number): Float32Array | null {
  const n = D.length, bas = D[0]!.t, m = t - bas > 1.1 ? 7 : 6, M = new Float64Array(m * m), B: number[][] = [];
  for (const k of D) {
    const x = k.t - t, z = (2 * k.t - t - bas) / (t - bas), v = TUR * F_VERI * x, q = TUR * F_KLAVUZ * x;
    const b = [1, z, Math.cos(v), Math.sin(v), Math.cos(q), Math.sin(q), z * z].slice(0, m);
    B.push(b);
    for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) M[i * m + j]! += b[i]! * b[j]!;
  }
  for (let i = 0; i < m; i++) M[i * m + i]! += n * 0.003;
  const I = tersi(M, m);
  if (!I) return null;
  const w = new Float32Array(n * 4);
  B.forEach((b, k) => {
    for (let q = 0; q < 4; q++) for (let j = 0; j < m; j++) w[k * 4 + q]! += (q & 1 ? -1 : 1) * I[(q + 2) * m + j]! * b[j]!;
  });
  return w;
}

const sinir = (x: number, ust: number) => (x < 0 ? 0 : x > ust ? ust : x);

/** Kılavuz dalganın bütün karede kaba karmaşık haritası. `bag`: son kareden her kareye duruş. */
export function harita(D: Kare[], bag: Durus[], agir: Float32Array, W: number, H: number): Float32Array {
  const P = new Float32Array(W * H * 2), cx = (W - 1) / 2, cy = (H - 1) / 2;
  D.forEach((k, n) => {
    const d = bag[n]!, a2 = agir[n * 4 + 2]!, a3 = agir[n * 4 + 3]!, im = k.kucuk;
    for (let y = 0, p = 0; y < H; y++) {
      let u = -d.ar * cx - d.ai * (y - cy) + d.bx / 4 + cx, v = d.ar * (y - cy) - d.ai * cx + d.by / 4 + cy;
      for (let x = 0; x < W; x++, p += 2, u += d.ar, v += d.ai) {
        const a = sinir(u, W - 1.001), b = sinir(v, H - 1.001), i = a | 0, j = b | 0, f = a - i, q = j * W + i;
        const ust = im[q]! + f * (im[q + 1]! - im[q]!), alt = im[q + W]! + f * (im[q + W + 1]! - im[q + W]!), e = d.g * (ust + (b - j) * (alt - ust)) + d.o;
        P[p]! += a2 * e;
        P[p + 1]! += a3 * e;
      }
    }
  });
  genligiEsitle(P);
  return P;
}

/** Eşleşmiş süzgeç: dönme yalnız fazı değiştirdiğinden yer ve boy aramak yeter. En iyi üç aday döner. */
export function ara(P: Float32Array, W: number, H: number): Oturus[] {
  const l: {s: number; h: Oturus}[] = [], kisa = Math.min(W, H) / 2;
  for (let r = kisa * 0.27; r < kisa * 1.12; r *= 1.16) {
    const k = KABA.map((s) => [Math.round(s[0] * r), Math.round(s[1] * r), s[4], s[5]] as const), pay = 0.72 * r, adim = r > 12 ? 2 : 1;
    let en = 0, ex = 0, ey = 0;
    for (let y = Math.ceil(pay); y < H - pay; y += adim)
      for (let x = Math.ceil(pay); x < W - pay; x += adim) {
        let a = 0, b = 0;
        for (const s of k) {
          const X = x + s[0], Y = y + s[1];
          if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
          const p = (Y * W + X) * 2;
          a += P[p]! * s[2] - P[p + 1]! * s[3];
          b += P[p]! * s[3] + P[p + 1]! * s[2];
        }
        const s = a * a + b * b;
        if (s > en) (en = s), (ex = x), (ey = y);
      }
    if (en) l.push({s: en, h: [ex - (W - 1) / 2, ey - (H - 1) / 2, Math.log(r), 0, 0, 0, 0]});
  }
  return l.sort((a, b) => b.s - a.s).slice(0, 3).map((x) => x.h);
}

/** ORNEK noktalarının veri (z) ve kılavuz (k) genlikleri. `W`, `H`: yarım çözünürlük. */
export function ornekle(D: Kare[], bag: Durus[], agir: Float32Array, h: Oturus, W: number, H: number): {z: Float32Array; k: Float32Array} {
  const n = ORNEK.length, xy = new Float32Array(n), z = new Float32Array(n), kl = new Float32Array(n), dis = new Uint8Array(n);
  for (let i = 0; i < n; i += 2) {
    const [x, y] = yer(h, ORNEK[i]!, ORNEK[i + 1]!);
    xy[i] = x * 4;
    xy[i + 1] = y * 4;
  }
  D.forEach((k, s) => {
    const d = bag[s]!, im = k.yari, cx = d.bx + (W - 1) / 2, cy = d.by + (H - 1) / 2, a0 = agir[s * 4]!, a1 = agir[s * 4 + 1]!, a2 = agir[s * 4 + 2]!, a3 = agir[s * 4 + 3]!;
    for (let i = 0; i < n; i += 2) {
      const x = xy[i]!, y = xy[i + 1]!, u = d.ar * x - d.ai * y + cx, v = d.ar * y + d.ai * x + cy, U = sinir(u, W - 1.001), V = sinir(v, H - 1.001);
      if (U !== u || V !== v) dis[i]!++;
      const p = U | 0, q = V | 0, f = U - p, o = q * W + p, ust = im[o]! + f * (im[o + 1]! - im[o]!), alt = im[o + W]! + f * (im[o + W + 1]! - im[o + W]!);
      const e = (d.g * (ust + (V - q) * (alt - ust))) / 4 + d.o;
      z[i]! += a0 * e;
      z[i + 1]! += a1 * e;
      kl[i]! += a2 * e;
      kl[i + 1]! += a3 * e;
    }
  });
  // Karenin dışında kalan örnek uydurma bit vermesin: susar, baytı silinenlere düşer.
  for (let i = 0; i < n; i += 2) if (dis[i]! > D.length * 0.1) z[i] = z[i + 1] = kl[i] = kl[i + 1] = 0;
  return {z, k: kl};
}
