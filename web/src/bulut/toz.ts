import {DILIM, HALKA, type BulutKodu} from './kod';

/**
 * Bulutun tarifi. Birim: bulutun yarıçapı 1, y aşağı. Aynı hesap golge.ts'te GPU, resim.ts'te işlemci içindir.
 * Sayılar kullanıcının onayladığı görünümdür (.team/bulut-onayli); değişirse onay ve tezgâh yeniden gerekir.
 */
/** Veri ve kılavuz dalganın sıklığı (Hz): ikisi de ışığa duyarlılık sınırı olan 3'ün altında. */
export const F_VERI = 1.25, F_KLAVUZ = 2.5;
/** Kod alanının iç/dış yarıçapı; dışında en yakın halka sürer. */
export const R0 = 0.35, R1 = 0.95;
/** Hücre sütunları kanatlarla birlikte kıvrılır: ışıma kanat boyunca akar, ışınsal ızgara görünmez. */
export const KIVRIM = 1.5;
/** Kılavuz dalga: faz = 3*açı - DALGA*r. Okuyucu duruşu bu dalgadan bulur. */
export const DALGA = 5;
/** Bulutun çapı / tuvalin kenarı. */
export const CAP_ORANI = 0.92;
export const G_VERI = 0.32, G_KLAVUZ = 0.13;
const KANAT = 6;
export const TUR = 2 * Math.PI;
export const ZEMIN = [16, 19, 15] as const;
/** Bundan büyük parçacık pustur: hücreden geniş olduğundan nefes almaz, yoksa komşunun bitini bozar. */
export const PUS = 0.06;

export const PARCACIK = 16000;
/** Toz seyrelince kalan taneler daha derin nefes alır: okuyucu aynı ışımayı daha az taneden toplar. */
export const gucu = (n: number) => Math.min(1.5, (PARCACIK / n) ** 0.4);
const TOZ_ORAN = 0.22, ISIK_ORAN = 0.085, MERKEZ = 3;
/** Dizinin başındaki pus parçacıklarının sayısı. */
export const BUGU = 260;

const rast = (a: number) => () => {
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Logodaki bilet (web/public/logo.svg): çentikli dikdörtgen, içinde iki eğik boşluk. */
const bilette = (x: number, y: number) => {
  const kx = Math.max(0, Math.abs(x) - 390), ky = Math.max(0, Math.abs(y) - 200);
  if (Math.abs(x) > 450 || Math.abs(y) > 260 || kx * kx + ky * ky > 3600 || (Math.abs(x) - 450) ** 2 + y * y < 9216) return false;
  for (const c of [-104, 104]) {
    const u = Math.max(-1, Math.min(1, (-(x - c) * 38 + y * 84) / (38 * 38 + 84 * 84)));
    if ((x - c + 38 * u) ** 2 + (y - 84 * u) ** 2 < 2916) return false;
  }
  return true;
};

/** Parçacık başına 10 sayı: [ömür fazı, açı, yayılma, derinlik] [rastgele, boy, ışık, tür] [bilet x, y]. Koda bağlı değildir. */
export const OGE = 10;
export const tozKur = (n: number): Float32Array => {
  const r = rast(20270101), d = new Float32Array(n * OGE);
  const c = Math.cos(-Math.PI / 18), s = Math.sin(-Math.PI / 18);
  for (let i = 0, o = 0; i < n; i++, o += OGE) {
    // İlk sıradakiler büyük ve sönük pus. Tür altın oranla dağılır: dizinin her ön parçası da tam bir buluttur.
    const bugu = i < BUGU, mrk = i < MERKEZ, z = bugu ? 0 : (i * 0.6180339887) % 1, tur = mrk || z > 1 - ISIK_ORAN ? 2 : z > 1 - ISIK_ORAN - TOZ_ORAN ? 1 : 0;
    const yakin = r() ** 10, es = bugu ? (i * 0.7548776662) % 1 : r(), kn = bugu ? (i * 0.5698402909) % 1 : r();
    d[o] = mrk ? 0.003 : es;
    d[o + 1] = tur === 0 ? ((Math.floor(kn * KANAT) + ((kn * KANAT) % 1) ** 2.5 * 1.25) * TUR) / KANAT : kn * TUR;
    d[o + 2] = r() + r() - 1;
    d[o + 3] = r() * 2 - 1;
    d[o + 4] = r();
    d[o + 5] = mrk ? 0.24 + 0.22 * i : bugu ? 0.08 + 0.05 * r() : 0.0024 + 0.0034 * r() * r() + 0.015 * yakin;
    d[o + 6] = mrk ? [0.48, 0.2, 0.06][i]! : bugu ? 0.05 : (0.2 + 0.85 * r() ** 2.6) * (1 - 0.78 * yakin);
    d[o + 7] = tur;
    let x, y;
    do (x = r() * 900 - 450), (y = r() * 520 - 260);
    while (!bilette(x, y));
    d[o + 8] = ((x * c - y * s) / 450) * 0.74;
    d[o + 9] = ((x * s + y * c) / 450) * 0.74;
  }
  return d;
};

/** Hücre başına faz vektörü (cos, sin). */
export const fazlar = (kod: BulutKodu): Float32Array => {
  const f = new Float32Array(HALKA * DILIM * 2);
  kod.hucre.forEach((d, h) => ((f[h * 2] = d & 1 ? -Math.SQRT1_2 : Math.SQRT1_2), (f[h * 2 + 1] = d & 2 ? -Math.SQRT1_2 : Math.SQRT1_2)));
  return f;
};

export type Renk = readonly [number, number, number];
export const VURGU: Renk = [163 / 255, 246 / 255, 53 / 255];

/** Karenin bütün parçacıklarda ortak sayıları. */
export interface An {
  hareket: number;
  isik: [number, number, number, number];
  topla: number;
  /** 0..1 bilete uçuş; eksi değer aynı yolu hareketsiz, sönüp yanarak alır. */
  bilet: number;
  vurgu: Renk;
}
const GELIS = 1.1;
export const an = (t: number, azHareket: boolean, bilet = 0, vurgu = VURGU): An => ({
  hareket: azHareket ? 7 : t,
  isik: [Math.cos(TUR * F_VERI * t), Math.sin(TUR * F_VERI * t), Math.cos(TUR * F_KLAVUZ * t), Math.sin(TUR * F_KLAVUZ * t)],
  topla: azHareket ? 1 : Math.min(1, t / GELIS),
  bilet: azHareket ? -bilet : bilet,
  vurgu,
});
