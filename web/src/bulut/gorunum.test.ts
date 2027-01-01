import {describe, expect, it, vi} from 'vitest';
import {kodla} from './kod';
import {ikiBoya, YEDEK_GUC, YEDEK_N, YEDEK_PARCACIK} from './boya';
import {resimle} from './resim';
import {an, BUGU, fazlar, gucu, OGE, PARCACIK, PUS, tozKur} from './toz';

const N = 200, toz = tozKur(PARCACIK), faz = fazlar(kodla(new Uint8Array(16).fill(1)));
/** Yarıçap dilimlerinin (0..0,2..1) ortalama rengi. */
const halkalar = (t: number, bilet = 0) => {
  const c = new Uint8ClampedArray(N * N * 4), d = Array.from({length: 5}, () => [0, 0, 0, 0]);
  resimle(toz, PARCACIK, faz, an(t, false, bilet), N, c);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const k = d[Math.floor((Math.hypot(x + 0.5 - N / 2, y + 0.5 - N / 2) / (0.46 * N)) * 5)], p = (y * N + x) * 4;
      if (k) for (let i = 0; i < 4; i++) k[i]! += i < 3 ? c[p + i]! : 1;
    }
  return d.map((k) => k.slice(0, 3).map((v) => Math.round(v / k[3]!)));
};

/** .team/bulut-onayli çiziminden alındı; tutmazsa görünüm değişmiştir ve kullanıcının onayı gerekir. */
const ONAYLI = {
  a: [[152, 151, 108], [66, 72, 43], [70, 90, 37], [48, 67, 26], [25, 37, 20]],
  b: [[154, 155, 110], [81, 89, 53], [65, 85, 35], [45, 63, 25], [24, 36, 20]],
  bilet: [[59, 77, 29], [89, 120, 39], [81, 107, 36], [43, 56, 24], [17, 20, 15]],
};

describe('onaylanan görünüm', () => {
  it('ışığın ve rengin dağılımı onaylı hâlindedir', () => {
    expect({a: halkalar(4.2), b: halkalar(11.7), bilet: halkalar(9, 1)}).toEqual(ONAYLI);
  });
  it('2D yedeğin sakladığı pus gözle görülür iz bırakmaz', () => {
    const tuval = document.createElement('canvas'), boy = YEDEK_N * YEDEK_N * 4, tam = new Uint8ClampedArray(boy), koy = vi.fn();
    vi.spyOn(tuval, 'getContext').mockReturnValue({createImageData: () => ({data: new Uint8ClampedArray(boy)}), putImageData: koy} as never);
    const b = ikiBoya(tuval, faz)!;
    for (const [t, bilet] of [[0.5, 0], [4, 0], [4.18, 0], [9, 0], [9.1, 0.4]] as const) {
      const a = an(t, false, bilet);
      b.ciz(a, 0);
      resimle(toz, YEDEK_PARCACIK, faz, a, YEDEK_N, tam, YEDEK_GUC);
      const c = koy.mock.lastCall![0].data as Uint8ClampedArray;
      // Art arda iki kare arasında pus zaten 5 basamağa dek oynar.
      expect(c.reduce((m, v, i) => Math.max(m, Math.abs(v - tam[i]!)), 0)).toBeLessThan(8);
    }
  });
  it('nokta olarak basılan toz zayıf GPU\'nun nokta sınırının çok altındadır', () => {
    for (let i = 0; i < PARCACIK; i++) expect(toz[i * OGE + 5]! > PUS).toBe(i < BUGU);
  });
  it('ışıma yalnız toz seyrelince derinleşir', () => {
    expect([PARCACIK, 11200, 5488].map((n) => +gucu(n).toFixed(2))).toEqual([1, 1.15, 1.5]);
  });
});
