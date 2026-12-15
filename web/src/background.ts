/**
 * Arka plan işlerinin (katalog bilgisi taraması, yaş işaretleri) duraklatılması.
 * Android'de video yerel oynatıcıda oynarken sayfa arkada çalışmaya devam eder;
 * zayıf TV kutularında bu işler video çözücüyle aynı işlemciyi paylaşır ve
 * görüntü takılır. Oynatma sürerken taramalar bekler, bitince kaldığı yerden sürer.
 */
let isPaused = false;
let idleAfter = 0;

/** Kumanda basılıyken yeni tarama başlatma. Her basışta zamanlayıcı oluşturma. */
export function deferBackgroundWork() {
  idleAfter = Date.now() + 1200;
}

export function setBackgroundPaused(paused: boolean) {
  isPaused = paused;
}

/** Arka plan işi bir sonraki adımından önce bunu bekler. */
export async function backgroundTurn(): Promise<void> {
  while (isPaused || document.hidden || Date.now() < idleAfter) {
    const delay = isPaused || document.hidden ? 2000 : Math.max(1, idleAfter - Date.now());
    await new Promise(resolve => window.setTimeout(resolve, delay));
  }
}
