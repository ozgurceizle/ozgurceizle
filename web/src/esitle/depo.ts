/** Eşitleme verisinin cihazdaki yeri: IndexedDB. Gizli anahtarlar dışarı verilemez halde durur. */
import type {Depo, Konum, Satir} from './defter';
import type {HesapKaydi} from './hesap';

const AD = 'ozgurceizle.esitleme';
const HESAP = 'hesap';
const KONUM = 'konum';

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
      islem.onerror = islem.onabort = () => hata(islem.error ?? new Error('depo başka hesabın'));
      yap(islem.objectStore('ayar'), islem.objectStore('kayitlar'));
    });
  }

  async oku() {
    const islem = this.db.transaction(['ayar', 'kayitlar']);
    const [satirlar, konum] = await Promise.all([
      bekle<Satir[]>(islem.objectStore('kayitlar').getAll()),
      bekle<Konum | undefined>(islem.objectStore('ayar').get(KONUM)),
    ]);
    return {satirlar, konum};
  }

  /** Hesap bu arada kapanmış ya da değişmişse yazmaz: cihaz adı her hesapta başkadır. */
  yaz(satirlar: Satir[], konum: Konum, cihaz: string) {
    return this.#islem((ayar, kayitlar) => {
      const hesap: IDBRequest<HesapKaydi | undefined> = ayar.get(HESAP);
      hesap.onsuccess = () => {
        if (hesap.result?.kim.ad !== cihaz) return ayar.transaction.abort();
        for (const satir of satirlar) kayitlar.put(satir, JSON.stringify([satir.tur, satir.profil, satir.anahtar]));
        ayar.put(konum, KONUM);
      };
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
