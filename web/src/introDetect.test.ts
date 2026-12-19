import {beforeEach, describe, expect, it} from 'vitest';
import {
  FPS,
  findTemplateStart,
  forgetTemplate,
  introTemplate,
  learnFromEpisode,
  longestCommon,
  newPrint,
} from './introDetect';

const STORE_KEY = 'ozgurceizle.introPrints.v1';

/** Tekrarlanabilir rastgele kareler (0 olmayan). */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s || 1;
  };
}

function randomPrint(length: number, seed: number): Uint32Array {
  const next = rng(seed);
  const out = new Uint32Array(length);
  for (let i = 0; i < length; i += 1) out[i] = next();
  return out;
}

/** Aynı jenerik (intro) iki farklı bölümde farklı yerlerde. */
function withIntro(base: Uint32Array, intro: Uint32Array, at: number): Uint32Array {
  const out = base.slice();
  out.set(intro, at);
  return out;
}

beforeEach(() => {
  window.localStorage.clear();
});

describe('longestCommon', () => {
  it('seyrek eşleşme kümelerini tek bir uzun jeneriğe dönüştürmez', () => {
    const a = randomPrint(400, 47);
    const b = a.map((frame, i) => i % 8 < 3 ? frame : ~frame);
    expect(longestCommon(a, b, 0)).toBeNull();
  });

  it('sınırdaki tekil eşleşmeleri jeneriğe dahil etmez', () => {
    const a = randomPrint(300, 49);
    const b = a.map((frame, i) => (i >= 50 && i < 200) || i === 45 || i === 204 ? frame : ~frame);
    expect(longestCommon(a, b, 0)).toEqual({aStart: 50, bStart: 50, length: 150});
  });

  it('iki izde ortak jeneriği kaymasıyla birlikte bulur', () => {
    const intro = randomPrint(30 * FPS, 7);
    const a = withIntro(randomPrint(1200, 1), intro, 100);
    const b = withIntro(randomPrint(1200, 2), intro, 400);
    const match = longestCommon(a, b, 500);
    expect(match).toEqual({aStart: 100, bStart: 400, length: 30 * FPS});
  });

  it('birkaç bitlik gürültüyü ve kısa kopuklukları tolere eder', () => {
    const intro = randomPrint(30 * FPS, 9);
    const noisy = intro.slice();
    for (let i = 0; i < noisy.length; i += 1) noisy[i] ^= 0b111; // 3 bit fark
    noisy.fill(0, 100, 105); // 5 karelik sessizlik
    const a = withIntro(randomPrint(800, 3), intro, 50);
    const b = withIntro(randomPrint(800, 4), noisy, 50);
    const match = longestCommon(a, b, 10);
    expect(match?.aStart).toBe(50);
    expect(match?.length).toBe(30 * FPS);
  });

  it('15 saniyeden kısa ortak bölümü jenerik saymaz', () => {
    const short = randomPrint(14 * FPS, 11);
    const a = withIntro(randomPrint(800, 5), short, 10);
    const b = withIntro(randomPrint(800, 6), short, 10);
    expect(longestCommon(a, b, 20)).toBeNull();
  });

  it('sessiz (0) kareleri eşleşme saymaz', () => {
    const silent = new Uint32Array(600);
    expect(longestCommon(silent, silent, 5)).toBeNull();
  });

  it('boş izlerde null döner', () => {
    expect(longestCommon(new Uint32Array(0), new Uint32Array(0), 5)).toBeNull();
  });
});

describe('findTemplateStart', () => {
  it('şablonun duyulduğu kareyi döndürür', () => {
    const template = randomPrint(20 * FPS, 21);
    const print = withIntro(randomPrint(2000, 22), template, 700);
    // Şablonun ilk 5 saniyesi (50 kare) yeni duyuldu.
    expect(findTemplateStart(print, template, 700 + 5 * FPS + 10)).toBe(700);
  });

  it('şablon henüz duyulmadıysa ya da iz sessizse null döner', () => {
    const template = randomPrint(20 * FPS, 23);
    expect(findTemplateStart(randomPrint(2000, 24), template, 900)).toBeNull();
    expect(findTemplateStart(new Uint32Array(2000), template, 900)).toBeNull();
  });

  it('izin başından önceye taşmaz', () => {
    const template = randomPrint(20 * FPS, 25);
    expect(findTemplateStart(randomPrint(100, 26), template, 10)).toBeNull();
  });
});

describe('learnFromEpisode', () => {
  it('yeterince dinlenmemiş izi saklamaz', () => {
    expect(learnFromEpisode('dizi', 's1e1', newPrint())).toBe(false);
    expect(window.localStorage.getItem(STORE_KEY)).toBeNull();
  });

  it('ikinci bölümde şablonu çıkarır, saklar ve unutabilir', () => {
    const intro = randomPrint(40 * FPS, 31);
    const ep1 = newPrint();
    ep1.set(randomPrint(ep1.length, 32));
    ep1.set(intro, 300);
    const ep2 = newPrint();
    ep2.set(randomPrint(ep2.length, 33));
    ep2.set(intro, 900);

    expect(learnFromEpisode('Kuruluş Osman', 's1e1', ep1)).toBe(false);
    expect(introTemplate('Kuruluş Osman')).toBeNull();
    expect(learnFromEpisode('Kuruluş Osman', 's1e2', ep2)).toBe(true);

    const template = introTemplate('Kuruluş Osman');
    expect(template).not.toBeNull();
    expect(Array.from(template!)).toEqual(Array.from(intro));
    // Şablon çıkınca bölüm izleri silinir.
    const stored = JSON.parse(window.localStorage.getItem(STORE_KEY)!);
    expect(stored['Kuruluş Osman'].episodes).toEqual({});

    forgetTemplate('Kuruluş Osman');
    expect(introTemplate('Kuruluş Osman')).toBeNull();
  });

  it('şablon yoksa en fazla 3 bölüm izi tutar', () => {
    for (let n = 1; n <= 5; n += 1) {
      const print = newPrint();
      print.set(randomPrint(print.length, 100 + n));
      learnFromEpisode('dizi', `s1e${n}`, print);
    }
    const stored = JSON.parse(window.localStorage.getItem(STORE_KEY)!);
    expect(Object.keys(stored.dizi.episodes)).toEqual(['s1e3', 's1e4', 's1e5']);
  });
});

describe('bozuk kayıt', () => {
  it.each(['{bozuk', 'null', '[]', '42'])('"%s" kaydında çökmez', raw => {
    window.localStorage.setItem(STORE_KEY, raw);
    expect(introTemplate('dizi')).toBeNull();
    expect(() => forgetTemplate('dizi')).not.toThrow();
  });
});
