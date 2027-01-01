import {describe, expect, it} from 'vitest';
import {kodla, VERI_BOY} from './kod';
import {BulutOkuyucu} from './oku';
import {resimle} from './resim';
import {an, CAP_ORANI, fazlar, PARCACIK, tozKur} from './toz';

const EKRAN = 320, EN = 270, BOY = 360;
const veri = Uint8Array.from({length: VERI_BOY}, (_, i) => (i * 89 + 1) & 255);
const toz = tozKur(PARCACIK), faz = fazlar(kodla(veri));
const film = new Map<string, Float32Array>();

/** Ekranın t anındaki doğrusal ışığı; kareler durumlar arasında paylaşılır. */
function ekran(kareNo: number, azHareket: boolean): Float32Array {
  const ad = `${kareNo}${azHareket}`, var_ = film.get(ad);
  if (var_) return var_;
  const c = new Uint8ClampedArray(EKRAN * EKRAN * 4), g = new Float32Array(EKRAN * EKRAN);
  resimle(toz, PARCACIK, faz, an(3 + kareNo / 30, azHareket), EKRAN, c);
  for (let i = 0; i < g.length; i++) g[i] = 0.3 * (c[i * 4]! / 255) ** 2.2 + 0.59 * (c[i * 4 + 1]! / 255) ** 2.2 + 0.11 * (c[i * 4 + 2]! / 255) ** 2.2;
  film.set(ad, g);
  return g;
}

interface Sart {
  /** Bulutun çapı / karenin kısa kenarı. */
  cap?: number;
  don?: number;
  egim?: number;
  titreme?: number;
  gurultu?: number;
  isik?: number;
  /** Ekranın üstüne düşen sabit yansıma. */
  yansima?: number;
  fps?: number;
  azHareket?: boolean;
}

/** Küçük kamera: perspektif, el titremesi, kayan satır okuması, oda ışığı, gürültü, gama. Okunana dek geçen süre (sn) döner. */
function cek({cap = 0.75, don = 0, egim = 0, titreme = 2, gurultu = 2, isik = 3, yansima = 0, fps = 30, azHareket = false}: Sart, sure = 2.5) {
  const o = new BulutOkuyucu(), g = new Uint8Array(EN * BOY), C = Math.cos(don), S = Math.sin(don), ce = Math.cos(egim), se = Math.sin(egim);
  let tohum = 7;
  const r = () => (tohum = (Math.imul(tohum, 1103515245) + 12345) >>> 0) / 4294967296;
  const olcek = EKRAN / ((cap / CAP_ORANI) * EN);
  for (let n = 0; n / fps < sure; n++) {
    const t = n / fps, mx = EN / 2 + titreme * Math.sin(t * 9), my = BOY / 2 + titreme * Math.cos(t * 7);
    for (let y = 0, p = 0; y < BOY; y++) {
      const k = (t + 0.02 * (y / BOY)) * 30, k0 = Math.floor(k), a = ekran(k0, azHareket), b = ekran(k0 + 1, azHareket), w = k - k0;
      for (let x = 0; x < EN; x++, p++) {
        // Eğik düzleme ışın: uzaklık 2.5 kare genişliği.
        const X = x - mx, Y = y - my, L = 2.5 * EN, z = L / (L * ce - X * se), U = X * z * olcek, V = Y * z * ce * olcek;
        const u = C * U + S * V + EKRAN / 2, v = C * V - S * U + EKRAN / 2;
        let l = 0.004 + yansima * Math.exp(-((x - 90) ** 2 + (y - 130) ** 2) / 3000);
        if (u >= 0 && v >= 0 && u < EKRAN - 1 && v < EKRAN - 1) {
          const i = u | 0, j = v | 0, fu = u - i, fv = v - j, q = j * EKRAN + i;
          const al = (e: Float32Array) => (1 - fv) * ((1 - fu) * e[q]! + fu * e[q + 1]!) + fv * ((1 - fu) * e[q + EKRAN]! + fu * e[q + EKRAN + 1]!);
          l += (1 - w) * al(a) + w * al(b);
        }
        g[p] = Math.max(0, Math.min(255, 255 * Math.min(1, l * isik) ** 0.45 + gurultu * (r() + r() - 1) * 2));
      }
    }
    const s = o.kare(g, EN, BOY, 5000 + t * 1000);
    if (s) return {sure: t, dogru: s.join() === veri.join(), kilit: o.kilit};
  }
  return {sure: Infinity, dogru: false, kilit: o.kilit};
}

describe('bulut okuyucu', () => {
  it.each<[string, Sart]>([
    ['düz çekim', {}],
    ['küçük ve ters', {cap: 0.5, don: Math.PI}],
    ['eğik ve dönük', {egim: 0.43, don: 1.1, titreme: 4}],
    ['15 fps, gürültülü', {fps: 15, gurultu: 7, don: -0.6}],
    ['yansıma ve loş ekran', {yansima: 0.15, isik: 1.5, don: 2.2}],
    ['azaltılmış hareket', {azHareket: true}],
  ])('%s: 2,5 sn içinde okur', (_, sart) => {
    expect(cek(sart)).toMatchObject({dogru: true, kilit: 1});
  });

  it('gürültüde ve tek düze yanıp sönmede bir şey uydurmaz', () => {
    const o = new BulutOkuyucu(), W = 180, H = 240, g = new Uint8Array(W * H);
    let x = 1;
    for (let n = 0; n < 75; n++) {
      const taban = 90 + 40 * Math.sin((n / 30) * 2 * Math.PI * (n < 40 ? 1.25 : 2.5));
      for (let i = 0; i < g.length; i++) g[i] = taban + ((x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 25);
      expect(o.kare(g, W, H, n * 33)).toBeNull();
    }
    expect(o.kilit).toBeLessThan(0.9);
    o.sifirla();
    expect(o.kilit).toBe(0);
  });

  it('zamanı olmayan kareyi atlar', () => {
    const o = new BulutOkuyucu(), g = new Uint8Array(64 * 48).fill(9);
    for (let n = 0; n < 30; n++) expect(o.kare(g, 64, 48, n & 1 ? NaN : n * 33)).toBeNull();
    expect(o.kilit).toBeGreaterThan(0);
  });
});
