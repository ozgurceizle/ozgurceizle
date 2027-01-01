import {glBoya, ikiBoya, webglOlur} from './boya';
import type {BulutKodu} from './kod';
import {an, fazlar, PARCACIK, VURGU, type Renk} from './toz';

export interface CizSecenek {
  /** '#rrggbb' */
  vurgu?: string;
  azHareket?: boolean;
  /** WebGL denenmez. */
  yedek?: boolean;
}
export interface Cizim {
  /** false: bu cihaz bulutu çizemiyor, yalnız 8 haneli kod gösterilmeli. */
  readonly calisir: boolean;
  dur(): void;
  /** Eşleşti: toz bilete dönüşür, bitince döner; bilet `dur`a dek ekranda kalır. */
  tamam(): Promise<void>;
}

const BILET_MS = 850, FPS = 30, YEDEK_FPS = 15, EN_AZ_FPS = 20, EN_AZ_PARCACIK = 6000;

const renkCoz = (s?: string): Renk => {
  if (!s || !/^#[0-9a-f]{6}$/i.test(s)) return VURGU;
  const n = parseInt(s.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

/**
 * Kare tuvale çizer. Piksel boyunu çağıran verir (1080p'de 800 yeter); ekrandaki boy CSS'ten gelmelidir,
 * çünkü zayıf GPU'da piksel boyu düşer. Durdurulan tuval yeniden kullanılmaz.
 */
export function bulutCiz(tuval: HTMLCanvasElement, kod: BulutKodu, {vurgu, azHareket = false, yedek = false}: CizSecenek = {}): Cizim {
  const faz = fazlar(kod), renk = renkCoz(vurgu), web = !yedek && webglOlur(), fps = web ? FPS : YEDEK_FPS;
  let boya = web ? glBoya(tuval, faz) : ikiBoya(tuval, faz);
  let kare = 0, bas = -1, son = 0, bitti = 0, n = PARCACIK, sayac = 0, sayacBas = 0, bitir: (() => void) | null = null, soz: Promise<void> | null = null, durdu = false;

  const dongu = (ms: number) => {
    kare = requestAnimationFrame(dongu);
    if (ms - son < 1000 / fps - 4) return;
    son = ms;
    if (bas < 0) bas = ms;
    // Zayıf GPU 20 kareye yetişemezse toz seyrelir ve tuval küçülür; şekil ve kod değişmez.
    if (ms - sayacBas > 1000) {
      if (sayacBas && ms - sayacBas < 1500 && sayac < EN_AZ_FPS && web && n > EN_AZ_PARCACIK) {
        n = Math.round(n * 0.7);
        tuval.width = tuval.height = Math.round(tuval.width * 0.8);
      }
      sayac = 0;
      sayacBas = ms;
    }
    sayac++;
    const b = bitti ? Math.max(0, Math.min(1, (ms - bitti) / BILET_MS)) : 0;
    boya?.ciz(an((ms - bas) / 1000, azHareket, b, renk), n);
    if (b < 1) return;
    cancelAnimationFrame(kare);
    bitir?.();
  };
  const surdur = () => {
    cancelAnimationFrame(kare);
    if (!boya) return;
    sayacBas = 0;
    if (!document.hidden) kare = requestAnimationFrame(dongu);
    else bitir?.();
  };
  const kayip = (e: Event) => {
    e.preventDefault();
    cancelAnimationFrame(kare);
    boya = null;
    bitir?.();
  };
  const geri = () => {
    boya = glBoya(tuval, faz);
    surdur();
  };
  document.addEventListener('visibilitychange', surdur);
  tuval.addEventListener('webglcontextlost', kayip);
  tuval.addEventListener('webglcontextrestored', geri);
  surdur();

  return {
    get calisir() {
      return !!boya;
    },
    dur() {
      if (durdu) return;
      durdu = true;
      cancelAnimationFrame(kare);
      document.removeEventListener('visibilitychange', surdur);
      tuval.removeEventListener('webglcontextlost', kayip);
      tuval.removeEventListener('webglcontextrestored', geri);
      boya?.birak();
      boya = null;
      bitir?.();
    },
    tamam: () =>
      (soz ??= new Promise((ok) => {
        bitti = performance.now();
        if (!boya || document.hidden) return ok();
        bitir = ok;
      })),
  };
}
