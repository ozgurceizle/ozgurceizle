/**
 * Arka plan işlerinin (katalog bilgisi taraması, yaş işaretleri) duraklatılması.
 * Android'de video yerel oynatıcıda oynarken sayfa arkada çalışmaya devam eder;
 * zayıf TV kutularında bu işler video çözücüyle aynı işlemciyi paylaşır ve
 * görüntü takılır. Oynatma sürerken taramalar bekler, bitince kaldığı yerden sürer.
 */
let isPaused = false;

export function setBackgroundPaused(paused: boolean) {
  isPaused = paused;
}

/** Arka plan işi bir sonraki adımından önce bunu bekler. */
export async function backgroundTurn(): Promise<void> {
  while (isPaused) await new Promise(resolve => window.setTimeout(resolve, 2000));
}
