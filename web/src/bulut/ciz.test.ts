import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {kodla} from './kod';

const kod = kodla(new Uint8Array(16).fill(1));

/** Çağrıları sayan sahte WebGL; sabitler ve tanınmayan işlevler kendiliğinden vardır. */
function sahteGl(baglanir: boolean) {
  const say: Record<string, number> = {}, kaybet = vi.fn();
  const g = new Proxy({} as Record<string, unknown>, {
    get: (_, ad: string) => /^[A-Z_]+$/.test(ad) ? ad : (..._a: unknown[]) => {
      say[ad] = (say[ad] ?? 0) + 1;
      if (ad === 'isContextLost') return false;
      if (ad === 'getProgramParameter') return baglanir;
      return ad === 'getExtension' ? {loseContext: kaybet} : {};
    },
  });
  return {g, say, kaybet};
}

let simdi = 0, bekleyen = new Map<number, FrameRequestCallback>(), no = 0, gizli = false;
const ilerlet = (ms: number, adim = 1000 / 60) => {
  for (const son = simdi + ms; simdi < son; ) {
    simdi += adim;
    const l = [...bekleyen.values()];
    bekleyen.clear();
    l.forEach((f) => f(simdi));
  }
};
const gizle = (g: boolean) => ((gizli = g), document.dispatchEvent(new Event('visibilitychange')));

/** Modül yeterliliği bir kez sorup saklar; her denemede yeniden yüklenir. */
async function kur(tur: 'gl' | 'baglanmaz' | 'yok', secenek = {}) {
  vi.resetModules();
  const l: ReturnType<typeof sahteGl>[] = [], koy = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((ad: string) => {
    if (tur === 'yok') return null;
    if (ad === '2d') return {createImageData: (w: number, h: number) => ({data: new Uint8ClampedArray(w * h * 4)}), putImageData: koy};
    l.push(sahteGl(tur === 'gl'));
    return l[l.length - 1]!.g;
  }) as never);
  const tuval = document.createElement('canvas'), ekle = vi.spyOn(tuval, 'addEventListener'), cikar = vi.spyOn(tuval, 'removeEventListener');
  tuval.width = tuval.height = 800;
  const {bulutCiz} = await import('./ciz');
  return {c: bulutCiz(tuval, kod, secenek), tuval, l, koy, ekle, cikar};
}

beforeEach(() => {
  simdi = 1000;
  gizli = false;
  bekleyen = new Map();
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => (bekleyen.set(++no, f), no));
  vi.stubGlobal('cancelAnimationFrame', (n: number) => bekleyen.delete(n));
  vi.spyOn(performance, 'now').mockImplementation(() => simdi);
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => gizli);
});
afterEach(() => vi.unstubAllGlobals());

describe('bulut çizici', () => {
  it('dur() döngüyü, dinleyicileri, belleği ve bağlamı bırakır', async () => {
    const belge = [vi.spyOn(document, 'addEventListener'), vi.spyOn(document, 'removeEventListener')] as const;
    const {c, l, ekle, cikar} = await kur('gl');
    const [deneme, asil] = l as [ReturnType<typeof sahteGl>, ReturnType<typeof sahteGl>];
    expect(deneme.kaybet).toHaveBeenCalledOnce();
    ilerlet(1000);
    expect(c.calisir).toBe(true);
    // Kare başına iki çizim: pus dörtgenleri, sonra tozun noktaları.
    expect(asil.say.drawArrays).toBeGreaterThan(50);
    expect(asil.say.drawArrays).toBeLessThan(64);
    const n = asil.say.drawArrays;
    c.dur();
    c.dur();
    ilerlet(500);
    gizle(false);
    expect(bekleyen.size).toBe(0);
    expect(asil.say).toMatchObject({drawArrays: n, deleteBuffer: 2, deleteProgram: 2});
    expect(asil.kaybet).toHaveBeenCalledOnce();
    expect(c.calisir).toBe(false);
    expect(cikar.mock.calls.map((x) => x.slice(0, 2))).toEqual(ekle.mock.calls.map((x) => x.slice(0, 2)));
    const bizim = (s: {mock: {calls: unknown[][]}}) => s.mock.calls.filter((x) => x[0] === 'visibilitychange').map((x) => x[1]);
    expect(bizim(belge[1])).toEqual(bizim(belge[0]));
  });

  it('ekran gizliyken çizmez, dönünce sürer', async () => {
    const {c, l} = await kur('gl');
    ilerlet(200);
    gizle(true);
    expect(bekleyen.size).toBe(0);
    gizle(false);
    const n = l[1]!.say.drawArrays!;
    ilerlet(200);
    expect(l[1]!.say.drawArrays).toBeGreaterThan(n);
    c.dur();
  });

  it('tamam() 900 ms içinde biter; yarıda durdurulursa asılı kalmaz', async () => {
    const {c} = await kur('gl');
    ilerlet(300);
    const bitti = vi.fn(), ilk = c.tamam();
    expect(c.tamam()).toBe(ilk);
    void ilk.then(bitti);
    ilerlet(700);
    await Promise.resolve();
    expect(bitti).not.toHaveBeenCalled();
    ilerlet(200);
    await ilk;
    expect(bekleyen.size).toBe(0);
    c.dur();
    const {c: iki} = await kur('gl');
    const soz = iki.tamam();
    iki.dur();
    await soz;
  });

  it('zayıf GPU\'da tuvali küçültür', async () => {
    const {c, tuval} = await kur('gl');
    ilerlet(3000, 100);
    expect(tuval.width).toBeLessThan(800);
    expect(tuval.width).toBeGreaterThan(350);
    c.dur();
  });

  it('gölgeleyici derlenmezse 2D yedeğe geçer, 15 fps çizer', async () => {
    const {c, koy, tuval} = await kur('baglanmaz');
    ilerlet(1000);
    expect(c.calisir).toBe(true);
    expect(koy.mock.calls.length).toBeGreaterThan(11);
    expect(koy.mock.calls.length).toBeLessThan(17);
    c.dur();
    expect(tuval.width).toBe(0);
  });

  it('hiç çizemeyen cihazda bunu söyler', async () => {
    const {c} = await kur('yok');
    expect(c.calisir).toBe(false);
    expect(bekleyen.size).toBe(0);
    await c.tamam();
    c.dur();
  });
});
