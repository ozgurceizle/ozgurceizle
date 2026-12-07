// Açılış ekranı (index.html'deki #boot-splash) uygulama hazır olunca kalkar.
// "Hazır": profil seçme ekranı göründü ya da vitrinin ilk içerikleri geldi.
// Logo animasyonu yarıda kesilmesin diye en az SPLASH_MIN_MS bekler; bir şey
// takılırsa SPLASH_MAX_MS sonra yine de kalkar.

const SPLASH_MIN_MS = 2400; // scripts/brand/build.mjs: SPLASH_DONE_MS
const SPLASH_MAX_MS = 30000;
const FADE_MS = 450;

let isHidden = false;

export function hideSplash() {
  if (isHidden) return;
  isHidden = true;
  const el = document.getElementById('boot-splash');
  if (!el) return;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wait = reduce ? 0 : Math.max(0, SPLASH_MIN_MS - performance.now());
  window.setTimeout(() => {
    el.classList.add('is-done');
    window.setTimeout(() => el.remove(), FADE_MS + 50);
  }, wait);
}

window.setTimeout(hideSplash, SPLASH_MAX_MS);
