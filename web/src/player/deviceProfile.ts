export type DeviceTier = 'mistick' | 'androidtv' | 'mobile' | 'desktop';

interface DeviceEnvironment {
  ua: string;
  deviceMemory?: number;
  cores?: number;
  tvLayout: boolean;
  coarsePointer: boolean;
  physicalWidth?: number;
}

// TV düzeni uygulama açıldıktan sonra seçilebilir. Kaynak açılırken ölç.
export function detectDeviceTier(env: DeviceEnvironment = {
  ua: navigator.userAgent,
  deviceMemory: (navigator as Navigator & {deviceMemory?: number}).deviceMemory,
  cores: navigator.hardwareConcurrency,
  tvLayout: document.documentElement.hasAttribute('data-tv'),
  coarsePointer: window.matchMedia?.('(pointer: coarse)').matches ?? false,
  physicalWidth: window.screen.width * window.devicePixelRatio,
}): DeviceTier {
  const stick = /MiTV.?Stick|Mi TV Stick/i.test(env.ua);
  if (stick || env.tvLayout || /OzgurceizleTV|Android TV|SmartTV|GoogleTV|AFT\w+|MiTV/i.test(env.ua)) {
    return stick || (env.deviceMemory ?? 8) <= 2 || (env.cores ?? 8) <= 4 ||
      (env.physicalWidth ?? Infinity) <= 1280 ? 'mistick' : 'androidtv';
  }
  if ((env.deviceMemory ?? 8) <= 2 || (env.cores ?? 8) <= 2) return 'mistick';
  return env.coarsePointer || /OzgurceizleMobile|Android|iPhone|iPad/i.test(env.ua) ||
    (env.deviceMemory ?? 8) <= 4 || (env.cores ?? 8) <= 4 ? 'mobile' : 'desktop';
}
