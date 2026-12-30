/** Eşitleme verisinin cihazdaki yeri: IndexedDB. Gizli anahtarlar dışarı verilemez halde durur. */
import type {Depo, Satir} from './defter';
import type {HesapKaydi} from './hesap';

const AD = 'ozgurceizle.esitleme';
const HESAP = 'hesap';
const IMLEC = 'imlec';

const bekle = <T>(istek: IDBRequest<T>) => new Promise<T>((tamam, hata) => {
  istek.onsuccess = () => tamam(istek.result);
  istek.onerror = () => hata(istek.error);
});

function veritabani(): Promise<IDBDatabase> {
  const istek = indexedDB.open(AD, 1);
  istek.onupgradeneeded = () => {
    istek.result.createObjectStore('ayar');
    istek.result.createObjectStore('kayitlar');
  };
  return bekle(istek);
}

export class CihazDeposu implements Depo {
  private constructor(readonly db: IDBDatabase) {}

  static async ac() {
    return new CihazDeposu(await veritabani());
  }

  #islem(yap: (ayar: IDBObjectStore, kayitlar: IDBObjectStore) => void): Promise<void> {
    return new Promise((tamam, hata) => {
      const islem = this.db.transaction(['ayar', 'kayitlar'], 'readwrite');
      islem.oncomplete = () => tamam();
      islem.onerror = islem.onabort = () => hata(islem.error);
      yap(islem.objectStore('ayar'), islem.objectStore('kayitlar'));
    });
  }

  async oku() {
    const islem = this.db.transaction(['ayar', 'kayitlar']);
    const [satirlar, imlec] = await Promise.all([
      bekle<Satir[]>(islem.objectStore('kayitlar').getAll()),
      bekle<number | undefined>(islem.objectStore('ayar').get(IMLEC)),
    ]);
    return {satirlar, imlec: imlec ?? 0};
  }

  yaz(satirlar: Satir[], imlec: number) {
    return this.#islem((ayar, kayitlar) => {
      for (const satir of satirlar) kayitlar.put(satir, JSON.stringify([satir.tur, satir.profil, satir.anahtar]));
      ayar.put(imlec, IMLEC);
    });
  }

  hesapOku(): Promise<HesapKaydi | undefined> {
    return bekle(this.db.transaction('ayar').objectStore('ayar').get(HESAP));
  }

  hesapYaz(kayit: HesapKaydi) {
    return this.#islem(ayar => void ayar.put(kayit, HESAP));
  }

  /** Eşitleme kapatılınca anahtarlar ve kopya silinir; geçmiş ve listeler yerinde kalır. */
  temizle() {
    return this.#islem((ayar, kayitlar) => {
      ayar.clear();
      kayitlar.clear();
    });
  }
}
