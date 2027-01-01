/**
 * Testlerde bir cihazdaki uygulamanın tamamı: kendi localStorage'ı, defter deposu ve yeniden yüklenen
 * modülleri vardır; gerçek sunucuyla konuşur. Öteki cihaz yalnız hesap ve defterdir.
 */
import {vi} from 'vitest';
import type {EpisodeItem, MediaItem} from '../api';
import {Sunucu} from './ag';
import {alanlar, type Deger} from './birlesim';
import {Defter, type Konum, type Satir} from './defter';
import {Hesap, type HesapKaydi} from './hesap';
import {Bellek} from './testSunucu';

export const film = (title: string, ek: Partial<MediaItem> = {}): MediaItem => ({
  title, url: `https://site.example/${title}`, poster: 'https://resim.example/a.jpg',
  mediaType: 'movie', providerId: 's', providerName: 'S', episodes: [], alternateMatches: [], ...ek,
});
export const bolum = (episode: number): EpisodeItem => ({title: `B${episode}`, url: `https://site.example/b${episode}`, season: 1, episode});
export const bekle = (ms = 5) => new Promise(t => setTimeout(t, ms));

const gercekFetch = globalThis.fetch;
// jsdom'un iptal işareti Node'un fetch'ine uymuyor.
const getir: typeof fetch = (url, ayar) => gercekFetch(url, {method: ayar?.method, headers: ayar?.headers, body: ayar?.body});

const acilanlar: (() => Promise<void>)[] = [];
/** Süren eşitlemeler, test ortamı sökülmeden biter; ölen uygulamanınki hiç bitmez. */
export const dursunlar = () => Promise.race([Promise.all(acilanlar.map(esitle => esitle().then(esitle))), bekle(2000)]);

/** Ölen uygulamanın dinleyicileri yenisinin deposuna karışmasın. */
const dinleyiciler: (() => void)[] = [];
for (const hedef of [window, document]) {
  const ekle = hedef.addEventListener.bind(hedef) as EventTarget['addEventListener'];
  hedef.addEventListener = (...x: Parameters<EventTarget['addEventListener']>) => {
    ekle(...x);
    dinleyiciler.push(() => hedef.removeEventListener(x[0], x[1] as EventListener, x[2]));
  };
}

export class SahteDepo extends Bellek {
  hesap?: HesapKaydi;
  /** Verilirse her yazım önce bunu bekler. */
  once?: () => Promise<void>;
  async yaz(satirlar: Satir[], konum: Konum, cihaz?: string) {
    await this.once?.();
    if (cihaz !== undefined && this.hesap?.kim.ad !== cihaz) throw new Error('depo başka hesabın');
    await super.yaz(satirlar, konum);
  }
  hesapOku = async () => this.hesap;
  hesapYaz = async (kayit: HesapKaydi) => void (this.hesap = kayit);
  temizle = async () => {
    this.satirlar.clear();
    this.hesap = this.konum = undefined;
  };
}

export class Cihaz {
  kayit: Record<string, string> = {};
  depo = new SahteDepo();
  /** İsteği sunucuya gitmeden önce görür; hata verirse bağlantı kurulamamış olur. */
  ag: (uc: string) => unknown = () => undefined;
  #oturum = 0;

  constructor(readonly adres: string) {}

  /** Uygulama açılır. `basla` çağrılmadıkça eşitleme yoktur. */
  async ac(profil = 'main') {
    const oturum = ++this.#oturum;
    localStorage.clear();
    sessionStorage.clear();
    for (const [k, v] of Object.entries(this.kayit)) localStorage.setItem(k, v);
    vi.resetModules();
    dinleyiciler.splice(0).forEach(birak => birak());
    const {depo, adres} = this;
    vi.doMock('./depo', () => ({CihazDeposu: {ac: async () => depo}}));
    vi.doMock('./baslat', () => ({ADRES: adres, ESITLENDI: 'ozgurceizle:esitlendi'}));
    vi.stubGlobal('fetch', async (url: string, ayar?: RequestInit) => {
      await this.ag(`${ayar?.method} ${url.slice(adres.length)}`);
      // Ölen uygulamanın işi sürmez.
      if (oturum !== this.#oturum) await new Promise(() => undefined);
      return getir(url, ayar);
    });
    const [profiller, gecmis, liste, takip, kanal, aktarim, kopru, silinen, esitleme] = await Promise.all([
      import('../profiles'), import('../history'), import('../lists'), import('../follow'), import('../liveFavorites'),
      import('../transfer'), import('./kopru'), import('./silinen'), import('./esitleme'),
    ]);
    profiller.selectProfile(profil);
    acilanlar.push(esitleme.esitle);
    return {profiller, gecmis, liste, takip, kanal, aktarim, kopru, silinen, esitleme};
  }

  /** Uygulama o anda ölür: yalnız diskte olan kalır. */
  oldur() {
    this.#oturum++;
    const {satirlar, konum, hesap} = this.depo;
    this.kayit = depodaki();
    this.depo = Object.assign(new SahteDepo(), {satirlar: new Map(satirlar), konum, hesap});
  }
}
export type Uygulama = Awaited<ReturnType<Cihaz['ac']>>;

/** Süren eşitleme biter, ardından bir tane daha yapılır. */
export async function esitlensin(m: Uygulama) {
  await m.esitleme.esitle();
  await m.esitleme.esitle();
}

export class Oteki {
  private constructor(readonly hesap: Hesap, readonly defter: Defter, readonly kod: string) {}

  static async ac(adres: string) {
    const {hesap, kod} = await Hesap.olustur(new Sunucu(adres, getir));
    return new Oteki(hesap, await Defter.ac(new Bellek(), hesap.kim.ad, hesap.sunucu.saat), kod);
  }

  async koy(tur: string, profil: string, anahtar: string, yeni: Record<string, Deger>) {
    await bekle();
    this.defter.koy(tur, profil, anahtar, yeni);
    await this.defter.esitle(this.hesap);
  }

  async sil(tur: string, profil: string, anahtar: string) {
    await bekle();
    this.defter.sil(tur, profil, anahtar);
    await this.defter.esitle(this.hesap);
  }

  /** Güncel kaydın canlı alanları; silinmişse undefined. */
  async al(tur: string, profil: string, anahtar: string): Promise<Record<string, any> | undefined> {
    await this.defter.esitle(this.hesap);
    const durum = this.defter.al(tur, profil, anahtar);
    const a = durum && alanlar(durum);
    return a?.size ? Object.fromEntries(a) : undefined;
  }

  async hepsi(tur: string) {
    await this.defter.esitle(this.hesap);
    return this.defter.satirlar().filter(s => s.tur === tur && alanlar(s.durum).size);
  }
}

/** Seçilen anahtarlara yazarken depo doludur; dönen işlev yer açar. */
export function depoDolu(hangisi: (anahtar: string) => boolean) {
  const yaz = localStorage.setItem.bind(localStorage);
  const taklit = vi.spyOn(localStorage, 'setItem').mockImplementation((anahtar, deger) => {
    if (hangisi(anahtar)) throw new DOMException('dolu', 'QuotaExceededError');
    yaz(anahtar, deger);
  });
  return () => taklit.mockRestore();
}

export const depodaki = (): Record<string, string> =>
  Object.fromEntries(Array.from({length: localStorage.length}, (_, i) => localStorage.key(i)!).map(k => [k, localStorage.getItem(k)!]));
