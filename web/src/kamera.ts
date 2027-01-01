/**
 * Cihaz ekleme ekranının kamerası. Kareler yalnız `kare`ye verilir: saklanmaz, cihazdan çıkmaz.
 * İzin burada, kullanıcı kamerayı açınca istenir; sayfa gizlenince ya da ekran kapanınca kamera kapanır.
 */
export class KameraHatasi extends Error {
  /** `izin`: reddedildi. `yok`: kamera yok. `mesgul`: başka uygulamada ya da açılamadı. `iptal`: ekran kapandı. */
  constructor(readonly kod: 'izin' | 'yok' | 'mesgul' | 'iptal') {
    super(`kamera: ${kod}`);
  }
}

export interface KameraAyari {
  /** Gri kare ve çekildiği an. Dizi yeniden kullanılır: iş (dönen söz) bitince içeriği değişir. */
  kare(gri: Uint8ClampedArray, en: number, boy: number, tMs: number): void | Promise<void>;
  /** Ekran kapanınca iptal edilir; kamerayı kapatmanın tek yolu budur. */
  iptal: AbortSignal;
  /** Açıldıktan sonra kamera kaybedildi. */
  kapandi?(hata: KameraHatasi): void;
}

const KISA_KENAR = 480;
const ISTEK: MediaStreamConstraints = {
  audio: false,
  video: {facingMode: {ideal: 'environment'}, width: {ideal: 640}, height: {ideal: 480}, frameRate: {ideal: 30}},
};

/** Android'de izin kapısı (KameraKapisi.kt): kapalıyken sayfanın kamera isteği reddedilir. */
const kapi = () => (window as {OzgurceizleKamera?: {ac(): void; kapat(): void}}).OzgurceizleKamera;

export function kareBoyu(en: number, boy: number): [number, number] {
  const oran = Math.min(1, KISA_KENAR / Math.min(en, boy));
  return [Math.floor((en * oran) / 2) * 2, Math.floor((boy * oran) / 2) * 2];
}

export function griYap(rgba: Uint8ClampedArray, gri: Uint8ClampedArray): void {
  for (let i = 0, p = 0; i < gri.length; i++, p += 4) gri[i] = (rgba[p]! * 77 + rgba[p + 1]! * 150 + rgba[p + 2]! * 29) >> 8;
}

function hataCevir(neden: unknown): KameraHatasi {
  if (neden instanceof KameraHatasi) return neden;
  const ad = (neden as Error | undefined)?.name;
  return new KameraHatasi(ad === 'NotAllowedError' || ad === 'SecurityError' ? 'izin'
    : ad === 'NotReadableError' || ad === 'AbortError' ? 'mesgul' : 'yok');
}

async function akisIste(): Promise<MediaStream> {
  // Eski WebView'de ve güvenli olmayan sayfada bulunmaz.
  const aygit = navigator.mediaDevices as MediaDevices | undefined;
  if (!aygit?.getUserMedia) throw new KameraHatasi('yok');
  kapi()?.ac();
  try {
    return await aygit.getUserMedia(ISTEK);
  } finally {
    kapi()?.kapat();
  }
}

/** Kamera görüntüsü gelince döner. Sayfa gizlenince kamera kapanır, geri gelince kendiliğinden açılır. */
export function kameraAc(video: HTMLVideoElement, {kare, iptal, kapandi}: KameraAyari): Promise<void> {
  return new Promise((tamam, hata) => {
    if (iptal.aborted) return hata(new KameraHatasi('iptal'));
    const tuval = document.createElement('canvas');
    const cizim = tuval.getContext('2d', {willReadFrequently: true});
    let gri = new Uint8ClampedArray();
    let akis: MediaStream | undefined;
    let isteniyor = false;
    let acildi = false;
    let bitti = false;
    /** Her açılışta artar: kapatılan kameranın yolda kalan karesi işlenmez. */
    let tur = 0;

    const birak = (a?: MediaStream) => a?.getTracks().forEach(iz => iz.stop());
    const kapat = () => {
      tur++;
      birak(akis);
      akis = undefined;
      video.srcObject = null;
    };
    const bitir = (neden: KameraHatasi) => {
      if (bitti) return;
      bitti = true;
      kapat();
      iptal.removeEventListener('abort', vazgec);
      document.removeEventListener('visibilitychange', bak);
      window.removeEventListener('pagehide', kapat);
      if (!acildi) hata(neden);
      else if (neden.kod !== 'iptal') kapandi?.(neden);
    };
    const vazgec = () => bitir(new KameraHatasi('iptal'));
    const bak = () => {
      // Android'in izin penceresi de sayfayı gizler: süren istek düşürülmez.
      if (document.hidden) kapat();
      else void ac();
    };

    async function ac() {
      if (bitti || akis || isteniyor || document.hidden) return;
      isteniyor = true;
      try {
        if (!cizim) throw new KameraHatasi('yok');
        const gelen = await akisIste();
        // Gizliyken gelen kamera tutulmaz; görünür olunca yeniden istenir.
        if (bitti || document.hidden) return birak(gelen);
        const bu = ++tur;
        akis = gelen;
        gelen.getVideoTracks()[0]?.addEventListener('ended', () => akis === gelen && bitir(new KameraHatasi('mesgul')));
        video.muted = true;
        video.playsInline = true;
        video.srcObject = gelen;
        // Açılırken gizlenen sayfada yalnız oynatma düşer, kamera bozuk değildir.
        await video.play().catch(neden => {
          if (bu === tur) throw neden;
        });
        if (bu !== tur) return;
        acildi = true;
        tamam();
        dongu(bu);
      } catch (neden) {
        bitir(hataCevir(neden));
      } finally {
        isteniyor = false;
        // Açılırken gizlenip geri gelmiş olabilir.
        if (!akis) void ac();
      }
    }

    function dongu(bu: number) {
      let sonAn = -1;
      let sonKonum = -1;
      let bosta = 0;
      const siradaki = () => {
        if (bu !== tur) return;
        if (video.requestVideoFrameCallback) video.requestVideoFrameCallback((simdi, bilgi) => void isle(bilgi.captureTime ?? simdi));
        else requestAnimationFrame(simdi => {
          const yeni = video.currentTime !== sonKonum;
          sonKonum = video.currentTime;
          if (yeni) void isle(simdi);
          else siradaki();
        });
      };
      const isle = async (an: number) => {
        if (bu !== tur) return;
        const bas = performance.now();
        // İş ne kadar sürdüyse arayüze de o kadar süre kalır; aradaki kareler atlanır.
        if (an > sonAn && bas >= bosta && video.videoWidth) {
          sonAn = an;
          const [en, boy] = kareBoyu(video.videoWidth, video.videoHeight);
          if (tuval.width !== en || tuval.height !== boy) {
            tuval.width = en;
            tuval.height = boy;
            gri = new Uint8ClampedArray(en * boy);
          }
          try {
            cizim!.drawImage(video, 0, 0, en, boy);
            griYap(cizim!.getImageData(0, 0, en, boy).data, gri);
            await kare(gri, en, boy, an);
          } catch (neden) {
            console.warn('kamera karesi:', neden);
          }
          const son = performance.now();
          bosta = son + (son - bas);
        }
        siradaki();
      };
      siradaki();
    }

    iptal.addEventListener('abort', vazgec);
    document.addEventListener('visibilitychange', bak);
    window.addEventListener('pagehide', kapat);
    void ac();
  });
}
