/**
 * Görüntü yerleşimi: 21:9 (ultra geniş) ekranlarda filmler tam ekran görünsün.
 *
 * Sitelerdeki filmlerin çoğu sinema oranında (2.39:1) çekilip 16:9 dosyaya üstte
 * ve altta siyah bantla gömülür. 21:9 ekranda "sığdır" (contain) bu 16:9 kareyi
 * ortalar: yanlarda da siyah kalır, film pencere içinde pencere gibi görünür.
 *
 * - `smart` (varsayılan): kareden siyah bantları ölçer, yalnız bantları kesecek
 *   kadar yakınlaştırır. Bandı olmayan 16:9 dizi ya da 21:9 olmayan ekranda hiçbir
 *   şey kesilmez.
 * - `fit`: tam kare, kesme yok.
 * - `fill`: ekranı doldurur, taşan kısım kesilir.
 *
 * Altyazılar ayrı katmanda çizildiği için yakınlaştırmadan etkilenmez.
 */
import {useEffect, useState} from 'react';
import type {CSSProperties} from 'react';

export type VideoFit = 'smart' | 'fit' | 'fill';

export const VIDEO_FIT_OPTIONS: Array<{value: VideoFit; label: string; description: string}> = [
  {value: 'smart', label: 'Akıllı', description: 'Siyah bantları keser, ekranı doldurur (21:9 ekranlar için)'},
  {value: 'fit', label: 'Sığdır', description: 'Görüntünün tamamı, kesme yok'},
  {value: 'fill', label: 'Doldur', description: 'Ekranı doldurur, kenarlar kesilir'},
];

const SAMPLE_W = 96;
const SAMPLE_H = 54;
/** Bu parlaklığın altındaki satırlar bant sayılır (0–255). */
const DARK = 28;
const SAMPLE_MS = 2500;

/**
 * Karedeki içerik oranı (siyah bantlar hariç). Ölçülemezse (kare karanlık,
 * okunamıyor) null.
 */
export function measureContentAspect(video: HTMLVideoElement, canvas: HTMLCanvasElement): number | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || video.readyState < 2) return null;
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  if (!ctx) return null;
  canvas.width = SAMPLE_W;
  canvas.height = SAMPLE_H;
  let data: Uint8ClampedArray;
  try {
    ctx.drawImage(video, 0, 0, SAMPLE_W, SAMPLE_H);
    data = ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;
  } catch {
    return null; // başka kökenli, okunamayan kare
  }
  const rowMax = (y: number) => {
    let max = 0;
    for (let x = 2; x < SAMPLE_W - 2; x++) {
      const i = (y * SAMPLE_W + x) * 4;
      const l = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
      if (l > max) max = l;
    }
    return max;
  };
  let top = 0;
  while (top < SAMPLE_H / 2 && rowMax(top) < DARK) top++;
  let bottom = 0;
  while (bottom < SAMPLE_H / 2 && rowMax(SAMPLE_H - 1 - bottom) < DARK) bottom++;
  // Kare baştan sona karanlıksa (geçiş, gece sahnesi) karar verme.
  if (top + bottom >= SAMPLE_H - 4) return null;
  // Bantlar simetrik değilse (alt yazı, karanlık zemin) güvenme.
  if (Math.abs(top - bottom) > 2) return vw / vh;
  const bars = Math.min(top, bottom);
  const contentRows = SAMPLE_H - 2 * bars;
  return vw / ((vh * contentRows) / SAMPLE_H);
}

/** İçerik oranını, kesmeden yalnız bantları atacak ölçeğe çevirir. */
export function smartScale(boxW: number, boxH: number, videoAspect: number, contentAspect: number): number {
  if (!boxW || !boxH || !videoAspect || !contentAspect) return 1;
  // contain ile çizilen karenin boyu
  const boxAspect = boxW / boxH;
  const dw = boxAspect > videoAspect ? boxH * videoAspect : boxW;
  const dh = dw / videoAspect;
  // İçerik (bantsız) bölgesinin boyu
  const cw = contentAspect >= videoAspect ? dw : dh * contentAspect;
  const ch = contentAspect >= videoAspect ? dw / contentAspect : dh;
  const scale = Math.min(boxW / cw, boxH / ch);
  // Küçük farklar için titreşme olmasın; aşırı yakınlaştırma da olmasın.
  return scale < 1.02 ? 1 : Math.min(scale, 1.6);
}

/**
 * `<video>` (ve büyütme tuvali) için stil: smart modda ölçek, fill modda cover.
 * Ölçüm birkaç saniyede bir yenilenir; aynı sonuç iki kez gelmeden ölçek değişmez.
 */
export function useVideoFitStyle(video: HTMLVideoElement | null, mode: VideoFit): CSSProperties {
  const [scale, setScale] = useState(1);
  // Yeni bölüm/kaynak: eski ölçek taşınmasın.
  useEffect(() => {
    if (!video) return;
    const reset = () => setScale(1);
    video.addEventListener('loadedmetadata', reset);
    return () => video.removeEventListener('loadedmetadata', reset);
  }, [video]);

  useEffect(() => {
    if (mode !== 'smart' || !video) {
      setScale(1);
      return;
    }
    const canvas = document.createElement('canvas');
    let last: number | null = null;
    let cancelled = false;
    const tick = () => {
      if (cancelled || video.paused || document.hidden) return;
      const aspect = measureContentAspect(video, canvas);
      if (aspect == null) return;
      const rounded = Math.round(aspect * 20) / 20;
      // İki ölçüm aynıysa uygula (tek karelik karanlık sahne ölçeği oynatmasın).
      if (last !== null && Math.abs(last - rounded) < 0.06) {
        setScale(smartScale(video.clientWidth, video.clientHeight, video.videoWidth / video.videoHeight, rounded));
      }
      last = rounded;
    };
    const timer = window.setInterval(tick, SAMPLE_MS);
    const onResize = () => {
      last = null;
    };
    window.addEventListener('resize', onResize);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('resize', onResize);
    };
  }, [video, mode]);

  if (mode === 'fill') return {objectFit: 'cover'};
  if (mode === 'smart' && scale !== 1) return {transform: `scale(${scale})`, transition: 'transform 600ms ease'};
  return {};
}
