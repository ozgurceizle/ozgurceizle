import {isTvForced} from './tv';

function useTvEdition() {
  try {
    // Read only the device flag. Loading the store would initialize profiles
    // before the chosen edition can consume the one-shot profile switch.
    // Menü çubuğu indirme paneli (tray.rs) her zaman masaüstü girişinden çizilir.
    if (new URLSearchParams(window.location.search).get('panel') === 'downloads') return false;
    if (localStorage.getItem('ozgurceizle.tvClassic') === '1') return false;
    return isTvForced || JSON.parse(localStorage.getItem('ozgurceizle.settings.v1') ?? '{}')?.tvLayout === true;
  } catch {
    return isTvForced;
  }
}

if (useTvEdition()) void import('./tvapp/boot');
else void import('./desktopMain');
