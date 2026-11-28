import { createContext, useContext } from 'react';

/**
 * Sahne (PlayerStage) ile içindeki oynatıcı ve alt kontrol çubuğu
 * (PlayerControls) arasında kontrollerin görünürlüğünü paylaşır.
 *
 * YouTube'da iframe ile kontrol çubuğu ayrı ağaçlardadır: jest katmanı
 * `toggle()` der, kontrol çubuğu oynatma durumunu `report()` ile bildirir,
 * sahne ikisine göre otomatik gizler. Sahne dışında kullanılırsa `null` döner
 * ve kontroller hep görünür kalır.
 */
export interface PlayerChrome {
  visible: boolean;
  show: () => void;
  hide: () => void;
  toggle: () => void;
  /** Kontrol çubuğu: oynatılıyor mu, menü açık mı? İkisi de gizlemeyi etkiler. */
  report: (state: { playing?: boolean; menuOpen?: boolean; scrubbing?: boolean }) => void;
}

export const PlayerChromeContext = createContext<PlayerChrome | null>(null);

export function usePlayerChrome(): PlayerChrome | null {
  return useContext(PlayerChromeContext);
}
