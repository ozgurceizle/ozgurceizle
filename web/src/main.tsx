import {prepareEngine} from './eski/motor';
import {kopruArayuzu, kopruModu} from './kopruModu';
import {isTvForced} from './tv';

function useTvEdition() {
  if (kopruModu()) return kopruArayuzu() === 'tv';
  try {
    // Read only the device flag. Loading the store would initialize profiles
    // before the chosen edition can consume the one-shot profile switch.
    // Menü çubuğu indirme paneli (tray.rs) her zaman masaüstü girişinden çizilir.
    if (new URLSearchParams(window.location.search).get('panel') === 'downloads') return false;
    // v2: 3.0.x TV'de güncelleyici yalnız klasik arayüzdeydi; güncellemek için oraya geçenler yeni arayüze dönsün.
    if (localStorage.getItem('ozgurceizle.tvClassic.v2') === '1') return false;
    return isTvForced || JSON.parse(localStorage.getItem('ozgurceizle.settings.v1') ?? '{}')?.tvLayout === true;
  } catch {
    return isTvForced;
  }
}

async function start() {
  const tv = useTvEdition();
  // Eski motorlarda önce eksikler tamamlanır (bkz. eski/motor.ts); güncel motorda beklemeden geçer.
  await prepareEngine(tv);
  // Düz tarayıcıda geliştirme (`npm run dev`): sahte arka uç. Sürüm paketine girmez.
  if (import.meta.env.DEV && !('__TAURI_INTERNALS__' in window)) (await import('./devMock')).installDevMock();
  // Ayrı satırlar: tek ifadede yazılınca Vite TV girişinin stil dosyasını önyüklemiyor.
  if (tv) await import('./tvapp/boot');
  else await import('./desktopMain');
}

void start();
