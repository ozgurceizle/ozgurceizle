/**
 * Hafif mod: zayıf cihazlarda animasyon, bulanıklık, otomatik fragman ve büyük görseller kapanır,
 * görünüm seçmemiş olanlara "Hafif" teması gelir. Ayarlar → Performans'tan elle de seçilir.
 *
 * Otomatikte iki yolla açılır: donanım baştan belli ediyorsa (≤ 2 GB bellek, ≤ 2 çekirdek, eski
 * motorlu Android) ya da kullanım sırasında kareler ölçülür ve sürekli takılıyorsa.
 * settings.ts bunu içe aktarır; bu dosya settings.ts'e dayanmaz.
 */
export type Performance = 'auto' | 'full' | 'light';

const SETTINGS_KEY = 'ozgurceizle.settings.v1';
const SLOW_KEY = 'ozgurceizle.yavasCihaz.v1';
/** Ölçümle alınan karar bu süre sonra unutulur: takılma cihazdan değil, o günkü yükten de olabilir. */
const SLOW_FOR_MS = 7 * 24 * 60 * 60 * 1000;
export const LIGHT_EVENT = 'ozgurceizle:hafif';

export interface Hardware {
  memory?: number;
  cores?: number;
  isTv: boolean;
  isOldAndroid: boolean;
}

/** Donanım tek başına hafif modu gerektiriyor mu? TV arayüzü zaten sade, eşiği daha düşük. */
export function isWeakHardware({memory, cores, isTv, isOldAndroid}: Hardware): boolean {
  if (isTv) return (memory ?? 8) <= 1;
  return isOldAndroid || (memory ?? 8) <= 2 || (cores ?? 8) <= 2;
}

function readHardware(): Hardware {
  const nav = navigator as Navigator & {deviceMemory?: number};
  const root = document.documentElement;
  const isTv = root.hasAttribute('data-tv') || /OzgurceizleTV/.test(nav.userAgent);
  return {memory: nav.deviceMemory, cores: nav.hardwareConcurrency, isTv, isOldAndroid: root.hasAttribute('data-ec') && /android/i.test(nav.userAgent)};
}

function choice(): Performance {
  try {
    const saved = (JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as {performance?: string} | null)?.performance;
    return saved === 'full' || saved === 'light' ? saved : 'auto';
  } catch {
    return 'auto';
  }
}

function wasSlow(): boolean {
  try {
    return Date.now() - Number(localStorage.getItem(SLOW_KEY) ?? 0) < SLOW_FOR_MS;
  } catch {
    return false;
  }
}

function decide(): boolean {
  if (typeof document === 'undefined') return false;
  const picked = choice();
  return picked === 'auto' ? isWeakHardware(readHardware()) || wasSlow() : picked === 'light';
}

let light = decide();
const mark = () => {
  if (typeof document === 'undefined') return;
  // toggleAttribute Chrome 69'da geldi; daha eskisinde de çalışsın.
  if (light) document.documentElement.setAttribute('data-hafif', '');
  else document.documentElement.removeAttribute('data-hafif');
};
mark();

export const isLight = () => light;

/** Ayar değişince (ya da ölçüm bitince) yeniden karar verir. */
export function refreshLight() {
  light = decide();
  mark();
}

/** Sistem ya da hafif mod hareketi kapatmış mı? */
export const prefersStill = () => light || (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);

const WINDOW_MS = 900;
const MAX_WINDOWS = 6;
const SLOW_WINDOWS = 3;
/** Saniyede yaklaşık 25 karenin altı. */
const SLOW_FRAME_MS = 40;

export const isSlowWindow = (frames: number[]) => {
  if (frames.length < 5) return true;
  const sorted = frames.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]! > SLOW_FRAME_MS;
};

/** Dokunma, kaydırma ve kumanda sonrası kareleri birkaç kez ölçer; çoğu takılıyorsa hafif moda geçer. */
export function watchFrames() {
  if (light || choice() !== 'auto') return;
  const {memory = 0, cores = 0} = readHardware();
  // Güçlü bilgisayarda takılma başka programdandır; görünümü değiştirme.
  if (memory >= 8 && cores >= 8) return;
  let windows = 0;
  let slow = 0;
  let isBusy = false;
  const events = ['wheel', 'touchmove', 'keydown'];
  const stop = () => events.forEach(name => window.removeEventListener(name, measure, true));
  function measure() {
    if (isBusy || document.hidden) return;
    isBusy = true;
    const frames: number[] = [];
    const began = performance.now();
    let last = began;
    const step = (now: number) => {
      frames.push(now - last);
      last = now;
      if (now - began < WINDOW_MS) return void requestAnimationFrame(step);
      isBusy = false;
      windows++;
      // İlk aralık olaydan kareye kadardır, kare süresi değildir.
      if (!document.hidden && isSlowWindow(frames.slice(1))) slow++;
      if (slow >= SLOW_WINDOWS) {
        stop();
        try {
          localStorage.setItem(SLOW_KEY, String(Date.now()));
        } catch {
          return;
        }
        refreshLight();
        window.dispatchEvent(new Event(LIGHT_EVENT));
      } else if (windows >= MAX_WINDOWS) stop();
    };
    requestAnimationFrame(step);
  }
  events.forEach(name => window.addEventListener(name, measure, {capture: true, passive: true}));
}
