/** Eşitleme sunucusuna imzalı istekler (docs/esitleme-protokolu.md §5, §6). */
import {b64, etiket, rastgele, utf8} from './kod';
import {imzala, ozet, type Kimlik} from './sifre';

/** `kod` sunucunun hata kodudur; bağlantı kurulamadıysa "ag". */
export class SunucuHatasi extends Error {
  constructor(readonly kod: string, readonly durum = 0, readonly ayrinti: Record<string, unknown> = {}) {
    super(`eşitleme sunucusu: ${kod}`);
  }
}

const ZAMAN_ASIMI = 20_000;
/** Kayıtların sırası bu saate dayanır: sunucu saati uydurup onları kalıcı bozamasın (2025–2100). */
const saatOlabilir = (ms: unknown): ms is number => Number.isSafeInteger(ms) && Number(ms) > 1.735e12 && Number(ms) < 4.102e12;

export class Sunucu {
  readonly adres: string;
  /** İmzaya giren ad: başka bir sunucuya verilen imza burada geçmez. */
  readonly alan: string;
  #fark = 0;

  constructor(adres: string, readonly getir: typeof fetch = (...a) => fetch(...a), alan?: string) {
    const url = new URL(adres);
    const yerel = ['localhost', '127.0.0.1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !yerel) throw new Error('eşitleme sunucusu https olmalı');
    this.adres = url.origin;
    this.alan = alan ?? url.host;
  }

  /** Sunucu saatine göre şimdi: TV'nin saati yanlış olabilir. */
  simdi = () => Date.now() + this.#fark;

  async istek<T>(yontem: string, yol: string, veri?: unknown, imza?: {kim: Kimlik; hesap: string}, iptal?: AbortSignal): Promise<T> {
    try {
      return await this.#dene<T>(yontem, yol, veri, imza, iptal);
    } catch (hata) {
      if (!(hata instanceof SunucuHatasi) || hata.kod !== 'saat' || !saatOlabilir(hata.ayrinti.simdi)) throw hata;
      this.#fark = hata.ayrinti.simdi - Date.now();
      return this.#dene<T>(yontem, yol, veri, imza, iptal);
    }
  }

  async #dene<T>(yontem: string, yol: string, veri?: unknown, imza?: {kim: Kimlik; hesap: string}, iptal?: AbortSignal): Promise<T> {
    const govde = veri === undefined ? '' : JSON.stringify(veri);
    const basliklar: Record<string, string> = govde ? {'Content-Type': 'application/json'} : {};
    if (imza) {
      const zaman = String(this.simdi());
      const tek = b64(rastgele(16));
      const imzalanan = etiket('istek', this.alan, yontem, yol, b64(await ozet(utf8(govde))), imza.hesap, imza.kim.ad, zaman, tek);
      Object.assign(basliklar, {
        'X-Oz-Hesap': imza.hesap, 'X-Oz-Cihaz': imza.kim.ad, 'X-Oz-Zaman': zaman, 'X-Oz-Tek': tek,
        'X-Oz-Imza': await imzala(imza.kim, imzalanan),
      });
    }
    const durdur = new AbortController();
    const birak = () => durdur.abort();
    const sure = setTimeout(birak, ZAMAN_ASIMI);
    if (iptal?.aborted) birak();
    iptal?.addEventListener('abort', birak);
    try {
      const yanit = await this.getir(this.adres + yol, {
        method: yontem, headers: basliklar, body: govde || undefined, signal: durdur.signal,
        credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
      });
      const sonuc = await yanit.json();
      if (!yanit.ok) throw new SunucuHatasi(String(sonuc?.hata ?? 'ic'), yanit.status, sonuc ?? {});
      return sonuc as T;
    } catch (hata) {
      throw hata instanceof SunucuHatasi ? hata : new SunucuHatasi('ag');
    } finally {
      clearTimeout(sure);
      iptal?.removeEventListener('abort', birak);
    }
  }
}
