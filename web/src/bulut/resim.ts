import {DILIM, HALKA} from './kod';
import {CAP_ORANI, DALGA, G_KLAVUZ, G_VERI, KIVRIM, OGE, PUS, R0, R1, TUR, ZEMIN, type An} from './toz';

const yum = (a: number, b: number, x: number) => ((x = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a)), x * x * (3 - 2 * x));
const kar = (a: number, b: number, x: number) => a + (b - a) * x;

/**
 * golge.ts'in birebir TS karşılığı: N x N RGBA tuvale, 8 bit toplamalı karışımla basar.
 * WebGL'siz yedeği ve kamera benzetimini besler. `guc`: seyrek tozda ışıma payı. `zemin`: yanlışsa `c`'nin üstüne ekler.
 */
export function resimle(toz: Float32Array, n: number, faz: Float32Array, A: An, N: number, c: Uint8ClampedArray, guc = 1, zemin = true): void {
  if (zemin) for (let i = 0; i < N * N * 4; i += 4) (c[i] = ZEMIN[0]), (c[i + 1] = ZEMIN[1]), (c[i + 2] = ZEMIN[2]), (c[i + 3] = 255);
  const T = A.hareket, [cv, sv, ck, sk] = A.isik, [vr, vg, vb] = A.vurgu, ac = 0.33 + 0.03 * Math.sin(T * 0.33);
  const kx = 0.022 * Math.sin(T * 0.31), ky = 0.022 * Math.cos(T * 0.23);
  for (let i = 0, o = 0; i < n; i++, o += OGE) {
    const a0 = toz[o]!, a1 = toz[o + 1]!, a2 = toz[o + 2]!, a3 = toz[o + 3]!, bx = toz[o + 4]!, by = toz[o + 5]!, bz = toz[o + 6]!;
    let r: number, q: number, e: number;
    if (toz[o + 7]! > 1.5) {
      r = ac * 1.12 * Math.sqrt(a0) * (0.75 + 0.25 * bx);
      q = a1 + T * 0.1 * (bx - 0.5);
      e = 1 - 0.6 * yum(0.1, 1, r / ac);
    } else {
      const s = (((a0 + T * 0.07 * (bx - 0.5) + 8) % 1) + 1) % 1;
      r = ac + (1.03 - ac) * s;
      q = a1 + Math.acos(Math.min(1, ac / r)) + 0.35 * (r - ac) + 0.05 * Math.sin(T * 0.27) + a2 * 0.03;
      r += a2 * 0.02;
      e = yum(0, 0.05, s) * (1 - yum(0.72, 1, s));
    }
    let x = r * Math.cos(q) + a3 * kx + 0.01 * Math.sin(T * 0.6 + bx * 40), y = r * Math.sin(q) + a3 * ky + 0.01 * Math.cos(T * 0.5 + bx * 57);
    r = Math.hypot(x, y);
    q = Math.atan2(y, x);
    const h = Math.max(0, Math.min(HALKA - 1, ((r - R0) * HALKA) / (R1 - R0) - 0.5)), d = ((q - KIVRIM * r) * DILIM) / TUR + DILIM * 2 - 0.5;
    const h0 = Math.min(Math.floor(h), HALKA - 2), d0 = Math.floor(d), u = yum(0.15, 0.85, h - h0), w = yum(0.15, 0.85, d - d0);
    const i0 = (h0 * DILIM + (d0 % DILIM)) * 2, i1 = (h0 * DILIM + ((d0 + 1) % DILIM)) * 2, D = DILIM * 2;
    const zx = kar(kar(faz[i0]!, faz[i1]!, w), kar(faz[i0 + D]!, faz[i1 + D]!, w), u);
    const zy = kar(kar(faz[i0 + 1]!, faz[i1 + 1]!, w), kar(faz[i0 + D + 1]!, faz[i1 + D + 1]!, w), u);
    const f = 3 * q - DALGA * r, g = by > PUS ? 0 : guc * yum(0.2, 0.36, r) * A.topla * (1 - Math.abs(A.bilet));
    let L = bz * e * (1 + g * (G_VERI * (zx * cv - zy * sv) + G_KLAVUZ * (Math.cos(f) * ck + Math.sin(f) * sk)));
    const v = yum(0.24, 0.56, r + 0.1 * a2 + 0.72 * Math.max(0, by - PUS)), k = yum(0.66, 1, r + 0.08 * a2);
    const mr = yum(0, 0.5, r + 1.2 * Math.max(0, by - PUS));
    let R = kar(kar(1, kar(1, vr, v), mr), vr * 0.25, k), G = kar(kar(0.95, kar(0.87, vg, v), mr), vg * 0.52, k), B = kar(kar(0.84, kar(0.62, vb, v), mr), vb * 0.9, k);
    let m = Math.max(0, Math.min(1, A.topla * 1.5 - 0.5 * bx));
    m = 1 - (1 - m) ** 3;
    x = kar(x * (1.25 + 0.5 * bx) + 0.5 * a3, x, m);
    y = kar(y * (1.25 + 0.5 * bx) + 0.5 * a2, y, m);
    L *= m * m * (1 - yum(0.96, 1.07, Math.hypot(x, y)));
    let b = Math.max(0, Math.min(1, A.bilet * 1.35 - 0.35 * bx));
    b = A.bilet < 0 ? +(A.bilet <= -0.5) : b * b * (3 - 2 * b);
    x = kar(x, toz[o + 8]!, b);
    y = kar(y, toz[o + 9]!, b);
    L = 255 * kar(L, by > PUS ? 0.04 : bz * 1.15, b) * (A.bilet < 0 ? Math.abs(1 + 2 * A.bilet) : 1);
    R = kar(R, vr, b) * L;
    G = kar(G, vg, b) * L;
    B = kar(B, vb, b) * L;
    const P = Math.max(1.5, by * kar(1, by > 0.1 ? 0.3 : 1, b) * N), px = ((x * CAP_ORANI + 1) * N) / 2, py = ((y * CAP_ORANI + 1) * N) / 2, H = P / 2;
    const x0 = Math.max(0, Math.ceil(px - H - 0.5)), x1 = Math.min(N - 1, Math.floor(px + H - 0.5)), y1 = Math.min(N - 1, Math.floor(py + H - 0.5));
    for (let Y = Math.max(0, Math.ceil(py - H - 0.5)); Y <= y1; Y++) {
      const dy = ((Y + 0.5 - py) / H) ** 2;
      for (let X = x0, p = (Y * N + x0) * 4; X <= x1; X++, p += 4) {
        const dx = (X + 0.5 - px) / H, t = 1 - dx * dx - dy;
        if (t <= 0) continue;
        const z = t * t;
        c[p]! += (R * z + 0.5) | 0;
        c[p + 1]! += (G * z + 0.5) | 0;
        c[p + 2]! += (B * z + 0.5) | 0;
      }
    }
  }
}
