import {tersi, type Durus} from './hizala';
import {DILIM, HALKA} from './kod';
import {DALGA, KIVRIM, R0, R1, TUR} from './toz';

/** [merkez x, y, ln ölçek, e1, e2, p, q]: birim daireden karenin düzlemine; e eğimin ezdiği, p-q perspektifin payı. */
export type Oturus = number[];

/** Hücre başına açı boyunca 4, yarıçap boyunca 3 örnek. */
export const INCE = 4, ALT = [-0.27, 0, 0.27], NA = DILIM * INCE;
/** Hücre düzenindeki örnek noktaları: x, y çiftleri. */
export const ORNEK = (() => {
  const u = new Float32Array(HALKA * ALT.length * NA * 2);
  let o = 0;
  for (let h = 0; h < HALKA; h++)
    for (const a of ALT) {
      const r = R0 + ((h + 0.5 + a) * (R1 - R0)) / HALKA;
      for (let i = 0; i < NA; i++) (u[o++] = r * Math.cos(KIVRIM * r + (i * TUR) / NA)), (u[o++] = r * Math.sin(KIVRIM * r + (i * TUR) / NA));
    }
  return u;
})();

/** Kılavuz dalganın bir noktası: [x, y, fazın x eğimi, y eğimi, cos faz, sin faz]. */
type Nokta = readonly [number, number, number, number, number, number];
const nokta = (r: number, a: number): Nokta => {
  const c = Math.cos(a), s = Math.sin(a), f = 3 * a - DALGA * r;
  return [r * c, r * s, (-3 * s) / r - DALGA * c, (3 * c) / r - DALGA * s, Math.cos(f), Math.sin(f)];
};
const sablon = (halkalar: number[], n: number) => halkalar.flatMap((r) => Array.from({length: n}, (_, i) => nokta(r, ((i + r * 7) * TUR) / n)));
export const KABA = sablon([0.42, 0.56, 0.7, 0.84], 14);
const SIK = sablon([0.38, 0.48, 0.58, 0.68, 0.78, 0.88], 30);
/** ORNEK'in kılavuz noktaları: her alt halkada INCE örneğin ortası. */
const INCELIK = Array.from({length: ORNEK.length / 2 / INCE}, (_, k) => {
  const i = k * INCE, r = Math.hypot(ORNEK[2 * i]!, ORNEK[2 * i + 1]!);
  return nokta(r, KIVRIM * r + (((i % NA) + (INCE - 1) / 2) * TUR) / NA);
});

export const yer = (h: Oturus, x: number, y: number): [number, number] => {
  const s = Math.exp(h[2]!) / (1 + h[5]! * x + h[6]! * y);
  return [h[0]! + s * ((1 + h[3]!) * x + h[4]! * y), h[1]! + s * (h[4]! * x + (1 - h[3]!) * y)];
};

/** Bulunan duruş el hareketiyle sonraki kareye taşınır. `g` yarım çözünürlükte, oturuş onun dörtte birindedir. */
export function tasi(e: Oturus, g: Durus): Oturus {
  const a = Math.atan2(g.ai, g.ar), x = e[0]! * 4, y = e[1]! * 4, c = Math.cos(a), s = Math.sin(a), c2 = Math.cos(2 * a), s2 = Math.sin(2 * a);
  return [
    (g.ar * x - g.ai * y + g.bx) / 4, (g.ar * y + g.ai * x + g.by) / 4, e[2]! + Math.log(Math.hypot(g.ar, g.ai)),
    e[3]! * c2 - e[4]! * s2, e[3]! * s2 + e[4]! * c2, e[5]! * c - e[6]! * s, e[5]! * s + e[6]! * c,
  ];
}

export interface Adim {
  h: Oturus;
  /** 0..1: kılavuz dalganın şablona uyumu. */
  puan: number;
  faz: number;
  boy: number;
}

/** Kılavuz artıklarından tek Gauss-Newton adımı. `r`: şablon noktalarındaki, boyu 0..1 olan karmaşık genlikler. */
function adim(S: readonly Nokta[], r: Float32Array, h: Oturus): Adim {
  const M = new Float64Array(64), b = new Float64Array(8), j = new Float64Array(8), olcek = Math.exp(h[2]!), [, , , e1, e2, hp, hq] = h as [number, number, number, number, number, number, number];
  let A = 0, B = 0, t = 0;
  S.forEach((s, i) => {
    const R = r[2 * i]!, I = r[2 * i + 1]!;
    A += r[2 * i] = R * s[4] - I * s[5];
    B += r[2 * i + 1] = R * s[5] + I * s[4];
    t += Math.max(0.25, Math.hypot(R, I));
  });
  const faz = Math.atan2(B, A), c = Math.cos(faz), q = Math.sin(faz);
  S.forEach((n, i) => {
    const R = r[2 * i]! * c + r[2 * i + 1]! * q, I = r[2 * i + 1]! * c - r[2 * i]! * q, g = Math.hypot(R, I);
    if (g < 0.05) return;
    const e = Math.atan2(I, R), w = g / (1 + e * e), x = n[0], y = n[1], D = 1 + hp * x + hq * y, s = olcek / D, u = (1 + e1) * x + e2 * y, v = e2 * x + (1 - e1) * y;
    // Birim daireden kareye türev; tersiyle fazın kare düzlemindeki eğimi bulunur.
    const xx = s * (1 + e1 - (u * hp) / D), yx = s * (e2 - (v * hp) / D), xy = s * (e2 - (u * hq) / D), yy = s * (1 - e1 - (v * hq) / D), det = xx * yy - xy * yx;
    const gx = (n[2] * yy - n[3] * yx) / det, gy = (n[3] * xx - n[2] * xy) / det, gs = s * (gx * u + gy * v);
    j[0] = -gx;
    j[1] = -gy;
    j[2] = -gs;
    j[3] = -s * (gx * x - gy * y);
    j[4] = -s * (gx * y + gy * x);
    j[5] = (gs * x) / D;
    j[6] = (gs * y) / D;
    j[7] = -1;
    for (let k = 0; k < 8; k++) {
      b[k]! -= w * j[k]! * e;
      for (let l = 0; l < 8; l++) M[k * 8 + l]! += w * j[k]! * j[l]!;
    }
  });
  // Eğim telefon tutuşunda küçüktür; önsel, veri azken kaçmayı önler.
  const on = S.length / 15;
  for (let k = 0; k < 8; k++) M[k * 9]! += 0.02;
  for (const k of [3, 4, 5, 6]) (M[k * 9]! += on), (b[k]! -= on * h[k]!);
  const T = tersi(M, 8), y = [...h];
  let boy = 0;
  if (T)
    for (let k = 0; k < 7; k++) {
      const s = k < 2 ? 0.3 * olcek : 0.2;
      let d = 0;
      for (let l = 0; l < 8; l++) d += T[k * 8 + l]! * b[l]!;
      y[k]! += d = Math.max(-s, Math.min(s, d));
      boy = Math.max(boy, Math.abs(d) / s);
    }
  return {h: y, puan: Math.hypot(A, B) / t, faz, boy};
}

/** Kaba kılavuz haritasında elips + perspektif: dalganın fazı düzleşene dek. */
export function oturt(P: Float32Array, W: number, H: number, h: Oturus, tur: number): Adim {
  const cx = (W - 1) / 2, cy = (H - 1) / 2, r = new Float32Array(SIK.length * 2);
  let a: Adim = {h, puan: 0, faz: 0, boy: 1};
  for (let it = 0; it < tur && a.boy >= 0.02; it++) {
    SIK.forEach((s, i) => {
      const [X, Y] = yer(a.h, s[0], s[1]), u = X + cx, v = Y + cy;
      r[2 * i] = r[2 * i + 1] = 0;
      if (!(u >= 0 && v >= 0 && u < W - 1 && v < H - 1)) return;
      const x = u | 0, y = v | 0, e = u - x, f = v - y, p = (y * W + x) * 2, alt = p + W * 2;
      for (let q = 0; q < 2; q++) r[2 * i + q] = (1 - f) * ((1 - e) * P[p + q]! + e * P[p + q + 2]!) + f * ((1 - e) * P[alt + q]! + e * P[alt + q + 2]!);
    });
    a = adim(SIK, r, a.h);
  }
  return a;
}

/** Kaba harita bulutun kenarında yanlıdır; duruş ORNEK noktalarının kılavuz genlikleriyle (`k`) inceltilir. */
export function incelt(k: Float32Array, h: Oturus): Adim {
  const r = new Float32Array(INCELIK.length * 2);
  for (let i = 0; i < k.length; i++) r[Math.floor(i / 2 / INCE) * 2 + (i & 1)]! += k[i]!;
  genligiEsitle(r);
  return adim(INCELIK, r, h);
}

/** Yalnız faz önemli: parlak kenarlar sönük bulutu bastırmasın diye genlik 0..1'e sıkışır. */
export function genligiEsitle(P: Float32Array): void {
  let o = 0;
  for (let i = 0; i < P.length; i += 2) o += Math.hypot(P[i]!, P[i + 1]!);
  o = o / P.length + 1e-6;
  for (let i = 0; i < P.length; i += 2) {
    const a = 1 / (Math.hypot(P[i]!, P[i + 1]!) + o);
    P[i]! *= a;
    P[i + 1]! *= a;
  }
}
