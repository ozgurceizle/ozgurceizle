/**
 * Eşitlenen kayıtların bu cihazdaki kopyası ve sunucuyla karşılaştırılması
 * (docs/esitleme-protokolu.md §4, §6, §8). Önce buraya yazılır; sunucu yoksa değişiklik bekler.
 */
import {SunucuHatasi, tamSayi, yanitSart} from './ag';
import {ayniDurum, birlestirDurum, durumOku, enYeniDamga, Saat, type Deger, type Durum} from './birlesim';
import type {Hesap} from './hesap';
import {EN_BUYUK_KAYIT, type Anahtarlik, type KapaliKayit} from './sifre';
import {utf8} from './kod';

export interface Satir {
  tur: string;
  profil: string;
  anahtar: string;
  durum: Durum;
  /** Sunucudaki son bilinen sürüm; hiç gönderilmediyse 0. */
  surum: number;
  kirli: boolean;
}

/** Sunucudaki akışta nerede kalındığı. */
export interface Konum {
  /** Buraya kadar olan kayıtlar okundu. */
  imlec: number;
  /** Sunucunun bildirdiği en ileri sıra: daha gerisini söylerse eski yedeğe dönmüştür. */
  enSira: number;
  /** Bütünüyle okunmuş son dönem: daha eskisiyle gelen yeni kayıt, çıkarılmış cihazın uydurmasıdır. */
  donem: number;
}

/** Kalıcı kayıt. `yaz` satırları ve konumu birlikte, ya hep ya hiç yazar. */
export interface Depo {
  oku(): Promise<{satirlar: Satir[]; konum?: Konum}>;
  yaz(satirlar: Satir[], konum: Konum): Promise<void>;
}

interface UzakKayit extends KapaliKayit {
  cihaz: string;
  sira: number;
}

const SAYFA = 200;
const PAKET_KAYIT = 100;
const PAKET_HARF = 1_500_000;
const TUR_SINIRI = 6;
/** Paket biçimi ve dolgu boyu için ayrılan pay. */
const EN_BUYUK_SATIR = EN_BUYUK_KAYIT - 4;

const adi = (tur: string, profil: string, anahtar: string) => JSON.stringify([tur, profil, anahtar]);

export class Defter {
  readonly #satirlar = new Map<string, Satir>();
  /** Diske henüz yazılmamış satırlar. */
  readonly #bekleyen = new Set<string>();
  #konum: Konum = {imlec: 0, enSira: 0, donem: 0};
  /** Bu eşitlemede sunucu bir kez geri dönmüş sayıldı; ikincisi oyundur. */
  #geriDondu = false;
  #calisan: Promise<Satir[]> | undefined;
  #yazan: Promise<void> = Promise.resolve();

  private constructor(readonly depo: Depo, readonly saat: Saat) {}

  static async ac(depo: Depo, cihaz: string, simdi: () => number): Promise<Defter> {
    const {satirlar, konum} = await depo.oku();
    const defter = new Defter(depo, new Saat(cihaz, simdi));
    if (konum) defter.#konum = konum;
    for (const satir of satirlar) {
      defter.#satirlar.set(adi(satir.tur, satir.profil, satir.anahtar), satir);
      const son = enYeniDamga(satir.durum);
      if (son) defter.saat.gor(son);
    }
    return defter;
  }

  satirlar(): Satir[] {
    return [...this.#satirlar.values()];
  }

  al(tur: string, profil: string, anahtar: string): Durum | undefined {
    return this.#satirlar.get(adi(tur, profil, anahtar))?.durum;
  }

  /** Verilen alanları yazar; `null` alanı siler. `tarih`, eşitlemeden önceki kaydın kendi zamanıdır. */
  koy(tur: string, profil: string, anahtar: string, alanlar: Record<string, Deger>, tarih?: number) {
    const damga = tarih === undefined ? this.saat.yeni() : this.saat.gecmis(tarih);
    this.#isle(tur, profil, anahtar, {a: Object.fromEntries(Object.entries(alanlar).map(([ad, deger]) => [ad, [damga, deger]]))});
  }

  /** Kullanıcının sildiği kayıt. Yer açmak için atılan kayıt buraya gelmez, yoksa öteki cihazlardan da silinir. */
  sil(tur: string, profil: string, anahtar: string) {
    this.#isle(tur, profil, anahtar, {d: this.saat.yeni(), a: {}});
  }

  #isle(tur: string, profil: string, anahtar: string, degisen: Durum) {
    const ad = adi(tur, profil, anahtar);
    const eski = this.#satirlar.get(ad);
    const durum = eski ? birlestirDurum(eski.durum, degisen) : degisen;
    if (eski && ayniDurum(eski.durum, durum)) return;
    this.#yerlestir({tur, profil, anahtar, durum, surum: eski?.surum ?? 0, kirli: true});
  }

  #yerlestir(satir: Satir) {
    const ad = adi(satir.tur, satir.profil, satir.anahtar);
    this.#satirlar.set(ad, satir);
    this.#bekleyen.add(ad);
  }

  /** Değişiklikleri diske yazar. Yazılamazsa satırlar bekler, sonraki çağrıda yeniden denenir. */
  kaydet(): Promise<void> {
    const is = async () => {
      const adlar = [...this.#bekleyen];
      const satirlar = adlar.map(ad => this.#satirlar.get(ad)!);
      this.#bekleyen.clear();
      try {
        await this.depo.yaz(satirlar, {...this.#konum});
      } catch (hata) {
        adlar.forEach(ad => this.#bekleyen.add(ad));
        throw hata;
      }
    };
    const sonuc = this.#yazan.then(is);
    this.#yazan = sonuc.catch(() => undefined);
    return sonuc;
  }

  /** Alır, birleştirir, gönderir. Başka cihazdan gelip burada değişen satırları döndürür. */
  esitle(hesap: Hesap): Promise<Satir[]> {
    return this.#calisan ??= this.#esitle(hesap).finally(() => { this.#calisan = undefined; });
  }

  async #esitle(hesap: Hesap): Promise<Satir[]> {
    const degisen = new Map<string, Satir>();
    this.#geriDondu = false;
    try {
      await hesap.guncelle();
      for (let tur = 0; tur < TUR_SINIRI; tur++) {
        await this.#al(hesap, degisen);
        if (await this.#gonder(hesap, degisen)) break;
      }
    } finally {
      await this.kaydet();
    }
    return [...degisen.keys()].map(ad => this.#satirlar.get(ad)!);
  }

  async #al(hesap: Hesap, degisen: Map<string, Satir>) {
    const anahtarlik = await hesap.anahtarlik();
    const {donem} = hesap.zincir;
    for (let devam = true; devam;) {
      const sayfa = await hesap.istek<{kayitlar: UzakKayit[]; bas: number; devam: boolean}>(
        'GET', `/v1/kayitlar?sonra=${this.#konum.imlec}&adet=${SAYFA}`);
      const {kayitlar, bas} = sayfa;
      yanitSart(tamSayi(bas) && Array.isArray(kayitlar) && kayitlar.length <= SAYFA && kayitlar.every(k => tamSayi(k?.sira) && tamSayi(k.surum)));
      if (bas < this.#konum.enSira) {
        // Sunucu eski bir yedeğe dönmüş: baştan okunur, onda olmayan her şey yeniden gönderilir.
        yanitSart(!this.#geriDondu);
        this.#geriDondu = true;
        this.#konum = {...this.#konum, imlec: 0, enSira: 0};
        for (const satir of this.#satirlar.values()) this.#yerlestir({...satir, surum: 0, kirli: true});
        continue;
      }
      for (const kayit of kayitlar) await this.#gelen(hesap, anahtarlik, kayit, degisen);
      const {imlec} = this.#konum;
      const son = Math.min(bas, kayitlar.at(-1)?.sira ?? imlec);
      devam = sayfa.devam === true && son > imlec;
      this.#konum = {...this.#konum, imlec: Math.max(imlec, son), enSira: bas};
      if (kayitlar.length) await this.kaydet();
    }
    this.#konum.donem = donem;
  }

  async #gelen(hesap: Hesap, anahtarlik: Anahtarlik, kayit: UzakKayit, degisen: Map<string, Satir>) {
    const uzak = await this.#coz(hesap, anahtarlik, kayit);
    // Bozuk ya da uydurma kayıt atılır; aynı kaydı bilen cihaz onu zaten doğrusuyla değiştirir.
    if (!uzak) return;
    const {tur, profil, anahtar, durum} = uzak;
    const ad = adi(tur, profil, anahtar);
    const eski = this.#satirlar.get(ad);
    const yeni = eski ? birlestirDurum(eski.durum, durum) : durum;
    const son = enYeniDamga(durum);
    if (son) this.saat.gor(son);
    this.#yerlestir({tur, profil, anahtar, durum: yeni, surum: kayit.surum, kirli: !ayniDurum(yeni, durum)});
    if (!eski || !ayniDurum(eski.durum, yeni)) degisen.set(ad, this.#satirlar.get(ad)!);
  }

  async #coz(hesap: Hesap, anahtarlik: Anahtarlik, kayit: UzakKayit) {
    try {
      const {cihazlar} = hesap.zincir;
      const yazan = Object.hasOwn(cihazlar, kayit.cihaz) ? cihazlar[kayit.cihaz]! : undefined;
      if (!yazan || (yazan.cikti !== undefined && kayit.donem >= yazan.cikti) || kayit.donem < this.#konum.donem) return null;
      const {t, p, k, s} = JSON.parse(await anahtarlik.ac(kayit, yazan.imza));
      const durum = durumOku(s);
      if (!durum || ![t, p, k].every(x => typeof x === 'string') || await anahtarlik.kayitId(t, p, k) !== kayit.id) return null;
      return {tur: t as string, profil: p as string, anahtar: k as string, durum};
    } catch {
      return null;
    }
  }

  /** Gönderilecek bir şey kalmadıysa true. */
  async #gonder(hesap: Hesap, degisen: Map<string, Satir>): Promise<boolean> {
    const anahtarlik = await hesap.anahtarlik();
    const {donem} = hesap.zincir;
    const kirli = this.satirlar().filter(satir => satir.kirli);
    let temiz = true;
    for (let i = 0; i < kirli.length;) {
      const paket = new Map<string, {satir: Satir; kapali: KapaliKayit}>();
      for (let boy = 0; i < kirli.length && paket.size < PAKET_KAYIT; i++) {
        const satir = kirli[i]!;
        const {tur, profil, anahtar, durum, surum} = satir;
        const metin = JSON.stringify({t: tur, p: profil, k: anahtar, s: durum});
        // Sığmayan tek kayıt ötekilerin eşitlenmesini durdurmasın; cihazda kalır.
        if (utf8(metin).length > EN_BUYUK_SATIR) continue;
        const id = await anahtarlik.kayitId(tur, profil, anahtar);
        const kapali = await anahtarlik.kapat(hesap.kim, id, surum + 1, donem, metin);
        if (paket.size && boy + kapali.kutu.length > PAKET_HARF) break;
        boy += kapali.kutu.length;
        paket.set(id, {satir, kapali});
      }
      if (!paket.size) continue;
      let yanit: {sonuc: {id: string; sira?: number; cakisma?: UzakKayit | null}[]; bas: number};
      try {
        yanit = await hesap.istek('POST', '/v1/kayitlar', {kayitlar: [...paket.values()].map(p => p.kapali)});
      } catch (hata) {
        if (!(hata instanceof SunucuHatasi) || hata.kod !== 'donem-eski') throw hata;
        await hesap.guncelle();
        return false;
      }
      yanitSart(tamSayi(yanit.bas) && Array.isArray(yanit.sonuc) && yanit.sonuc.length <= PAKET_KAYIT &&
        yanit.sonuc.every(s => !!s && (!s.cakisma || tamSayi(s.cakisma.surum))));
      this.#konum.enSira = Math.max(this.#konum.enSira, yanit.bas);
      for (const {id, cakisma} of yanit.sonuc) {
        const giden = paket.get(id);
        if (!giden) continue;
        const ad = adi(giden.satir.tur, giden.satir.profil, giden.satir.anahtar);
        const simdiki = this.#satirlar.get(ad)!;
        if (cakisma === undefined) {
          // Gönderilirken yerelde yeniden değiştiyse yine gönderilecek.
          const bitti = simdiki.durum === giden.satir.durum;
          this.#yerlestir({...simdiki, surum: giden.kapali.surum, kirli: !bitti});
          temiz &&= bitti;
          continue;
        }
        temiz = false;
        this.#yerlestir({...simdiki, surum: cakisma?.surum ?? 0, kirli: true});
        if (cakisma) await this.#gelen(hesap, anahtarlik, cakisma, degisen);
      }
      await this.kaydet();
    }
    return temiz;
  }
}
