/**
 * Eşitlenen kayıtların bu cihazdaki kopyası ve sunucuyla karşılaştırılması
 * (docs/esitleme-protokolu.md §4, §6, §8). Önce buraya yazılır; sunucu yoksa değişiklik bekler.
 */
import {SunucuHatasi, tamSayi, yanitSart} from './ag';
import {
  alanlar as canliAlanlar, alanUygun, ayniDurum, birlestirDurum, damgaAni, damgalar, durumOku, enYeniDamga, kayitUygun, Saat,
  type Damga, type Deger, type Durum,
} from './birlesim';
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
  /** Burada en son ne zaman değiştiği, cihazın kendi saatiyle: geç işlenen silme bundan eskiyse onu ezmez. */
  an: number;
}

/** Sunucudaki akışta nerede kalındığı. */
export interface Konum {
  /** Buraya kadar olan kayıtlar okundu. */
  imlec: number;
  /** Sunucunun bildirdiği en ileri sıra: daha gerisini söylerse eski yedeğe dönmüştür. */
  enSira: number;
  /** Bütünüyle okunmuş son dönem: daha eskisiyle gelen yeni kayıt, çıkarılmış cihazın uydurmasıdır. */
  donem: number;
  /** Sunucuyla alınıp verilmiş en ileri damganın anı. */
  damga: number;
}

/** Kalıcı kayıt. `yaz` satırları ve konumu birlikte, ya hep ya hiç ve yalnız `cihaz`ın hesabı açıksa yazar. */
export interface Depo {
  oku(): Promise<{satirlar: Satir[]; konum?: Konum}>;
  yaz(satirlar: Satir[], konum: Konum, cihaz: string): Promise<void>;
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
  #konum: Konum = {imlec: 0, enSira: 0, donem: 0, damga: 0};
  /** Bu eşitlemede sunucu bir kez geri dönmüş sayıldı; ikincisi oyundur. */
  #geriDondu = false;
  #calisan: Promise<Satir[]> | undefined;
  #yazan: Promise<void> = Promise.resolve();
  #sigmayan = 0;
  #kapali = false;
  /** Süren ağ işini beklemeyi bırakır. */
  #durdur: (() => void) | undefined;

  private constructor(readonly depo: Depo, readonly saat: Saat) {}

  static async ac(depo: Depo, cihaz: string, simdi: () => number): Promise<Defter> {
    const {satirlar, konum} = await depo.oku();
    const defter = new Defter(depo, new Saat(cihaz, simdi));
    if (konum) defter.#konum = {...defter.#konum, ...konum};
    for (const satir of satirlar) {
      if (!durumOku(satir.durum) || !kayitUygun(satir)) continue;
      defter.#satirlar.set(adi(satir.tur, satir.profil, satir.anahtar), satir);
      const son = enYeniDamga(satir.durum);
      if (son) defter.saat.gor(son);
    }
    return defter;
  }

  satirlar(): Satir[] {
    return [...this.#satirlar.values()];
  }

  /** Son eşitlemede boyu aştığı için gönderilmeyen satır sayısı. */
  get sigmayan(): number {
    return this.#sigmayan;
  }

  al(tur: string, profil: string, anahtar: string): Durum | undefined {
    return this.#satirlar.get(adi(tur, profil, anahtar))?.durum;
  }

  /** Verilen alanları yazar; `null` alanı siler. `tarih`, eşitlemeden önceki kaydın kendi zamanıdır. */
  koy(tur: string, profil: string, anahtar: string, alanlar: Record<string, Deger>, tarih?: number) {
    this.koyTarihli(tur, profil, anahtar, Object.entries(alanlar).map(([ad, deger]) => [ad, deger, tarih]));
  }

  /** Her alan kendi tarihiyle, tarihsizler şimdiki anla. Kayıt bir kez birleştirilir: uzun dizide binlerce bölüm vardır. */
  koyTarihli(tur: string, profil: string, anahtar: string, alanlar: [ad: string, deger: Deger, tarih: number | undefined][]) {
    let simdi: Damga | undefined;
    // Bozuk tek alan, öteki cihazların bütün kaydı atmasına yol açmasın.
    const uygun = alanlar.filter(([ad, deger]) => alanUygun(tur, ad, deger)).map(([ad, deger, tarih]): [string, [Damga, Deger]] =>
      [ad, [tarih === undefined ? simdi ??= this.saat.yeni() : this.saat.gecmis(tarih), deger]]);
    this.#isle(tur, profil, anahtar, {a: Object.fromEntries(uygun)});
  }

  /**
   * Kullanıcının sildiği kayıt. Yer açmak için atılan kayıt buraya gelmez, yoksa öteki cihazlardan da silinir.
   * `an` (cihaz saatiyle) silmenin yapıldığı andır: o an görülen hali siler, sonraki değişikliği ezmez.
   */
  sil(tur: string, profil: string, anahtar: string, an?: number) {
    let d: Damga;
    if (an === undefined) d = this.saat.yeni();
    else {
      d = this.saat.gecmis(an + this.saat.simdi() - Date.now());
      const satir = this.#satirlar.get(adi(tur, profil, anahtar));
      const gorulen = satir && satir.an <= an ? enYeniDamga(satir.durum) : undefined;
      if (gorulen && gorulen > d) d = gorulen;
    }
    this.#isle(tur, profil, anahtar, {d, a: {}});
  }

  #isle(tur: string, profil: string, anahtar: string, degisen: Durum) {
    const ad = adi(tur, profil, anahtar);
    const eski = this.#satirlar.get(ad);
    const durum = eski ? birlestirDurum(eski.durum, degisen) : degisen;
    if (eski && ayniDurum(eski.durum, durum)) return;
    const satir = {tur, profil, anahtar, durum, surum: eski?.surum ?? 0, kirli: true, an: Date.now()};
    if (kayitUygun(satir)) this.#yerlestir(satir);
  }

  #yerlestir(satir: Satir) {
    const ad = adi(satir.tur, satir.profil, satir.anahtar);
    this.#satirlar.set(ad, satir);
    this.#bekleyen.add(ad);
  }

  /** Değişiklikleri diske yazar. Yazılamazsa satırlar bekler, sonraki çağrıda yeniden denenir. */
  kaydet(): Promise<void> {
    const is = async () => {
      if (this.#kapali) return;
      const adlar = [...this.#bekleyen];
      const satirlar = adlar.map(ad => this.#satirlar.get(ad)!);
      this.#bekleyen.clear();
      try {
        await this.depo.yaz(satirlar, {...this.#konum}, this.saat.cihaz);
      } catch (hata) {
        adlar.forEach(ad => this.#bekleyen.add(ad));
        throw hata;
      }
    };
    const sonuc = this.#yazan.then(is);
    this.#yazan = sonuc.catch(() => undefined);
    return sonuc;
  }

  /** Süren eşitlemeyi durdurur; döndükten sonra diske hiçbir şey yazılmaz. */
  async kapat(): Promise<void> {
    this.#kapali = true;
    this.#durdur?.();
    await this.#calisan?.catch(() => undefined);
    await this.#yazan;
  }

  /** Ağ işini, defter kapanana dek bekler. Aynı anda yalnız bir iş sürer. */
  #agda<T>(is: () => Promise<T>): Promise<T> {
    return new Promise((tamam, hata) => {
      this.#durdur = () => hata(new Error('defter kapandı'));
      if (this.#kapali) this.#durdur();
      else is().then(tamam, hata);
    });
  }

  /** Alır, birleştirir, gönderir. Başka cihazdan gelip burada değişen satırları döndürür. */
  esitle(hesap: Hesap): Promise<Satir[]> {
    return this.#calisan ??= this.#esitle(hesap).finally(() => { this.#calisan = undefined; });
  }

  async #esitle(hesap: Hesap): Promise<Satir[]> {
    const degisen = new Map<string, Satir>();
    this.#geriDondu = false;
    try {
      const once = this.saat.simdi();
      await this.#agda(() => Promise.all([hesap.guncelle(), hesap.sunucu.saatiOlc()]));
      this.#saatiDuzelt(once - this.saat.simdi());
      for (let tur = 0; tur < TUR_SINIRI; tur++) {
        await this.#al(hesap, degisen);
        if (await this.#gonder(hesap, degisen)) break;
      }
    } finally {
      await this.kaydet();
    }
    return [...degisen.keys()].map(ad => this.#satirlar.get(ad)!);
  }

  /**
   * Sunucu saati bilinmeden ileri kalmış cihaz saatiyle atılan damgalar `ileri` kadar geri alınır. Henüz
   * gönderilmediler; sıraları korunur, görülmüş damgaların altına inmezler.
   */
  #saatiDuzelt(ileri: number) {
    const sinir = Math.max(this.saat.simdi(), this.#konum.damga);
    if (this.saat.son <= sinir) return;
    const hepsi = new Set(this.satirlar().flatMap(satir => damgalar(satir.durum)));
    const ileride = [...hepsi].filter(damga => damgaAni(damga) > sinir).sort();
    this.saat.sifirla(this.#konum.damga);
    for (const damga of hepsi) if (damgaAni(damga) <= sinir) this.saat.gor(damga);
    const yeni = new Map(ileride.map(damga => [damga, this.saat.yeni(damgaAni(damga) - ileri)]));
    const cevir = (damga: Damga) => yeni.get(damga) ?? damga;
    for (const satir of this.satirlar()) {
      const {d, a} = satir.durum;
      if (!damgalar(satir.durum).some(damga => yeni.has(damga))) continue;
      const durum: Durum = {a: Object.fromEntries(Object.entries(a).map(([ad, [damga, deger]]) => [ad, [cevir(damga), deger]]))};
      if (d) durum.d = cevir(d);
      this.#yerlestir({...satir, durum, kirli: true});
    }
  }

  /** Kayıtları açacak anahtarlar. Zincir kayıtlardan eskiyse önce o tazelenir: yeni cihazın yazdığı uydurma sanılmasın. */
  async #tazele(hesap: Hesap, kayitlar: UzakKayit[]): Promise<Anahtarlik> {
    const {cihazlar, donem} = hesap.zincir;
    if (kayitlar.some(k => !Object.hasOwn(cihazlar, k.cihaz) || k.donem > donem)) await this.#agda(() => hesap.guncelle());
    return this.#agda(() => hesap.anahtarlik());
  }

  async #al(hesap: Hesap, degisen: Map<string, Satir>) {
    let donem = 0;
    for (let devam = true; devam;) {
      // İstekten önceki dönem: sayfa yoldayken açılan dönemin öncesinden kayıt hâlâ gelebilir.
      ({donem} = hesap.zincir);
      const sayfa = await this.#agda(() => hesap.istek<{kayitlar: UzakKayit[]; bas: number; devam: boolean}>(
        'GET', `/v1/kayitlar?sonra=${this.#konum.imlec}&adet=${SAYFA}`));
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
      const anahtarlik = await this.#tazele(hesap, kayitlar);
      for (const kayit of kayitlar) await this.#gelen(hesap, anahtarlik, kayit, degisen);
      const {imlec} = this.#konum;
      const son = Math.min(bas, kayitlar.at(-1)?.sira ?? imlec);
      devam = sayfa.devam === true && son > imlec;
      this.#konum = {...this.#konum, imlec: Math.max(imlec, son), enSira: bas};
      if (kayitlar.length) await this.kaydet();
    }
    this.#konum.donem = Math.max(this.#konum.donem, donem);
  }

  /** Kaydı birleştirir; kayıt uydurmaysa false. `giden`: kayıt, bunu gönderirken çakışma olarak geldi. */
  async #gelen(hesap: Hesap, anahtarlik: Anahtarlik, kayit: UzakKayit, degisen: Map<string, Satir>, giden?: Satir): Promise<boolean> {
    const acilan = await this.#coz(hesap, anahtarlik, kayit);
    if (!acilan) return false;
    const {uzak} = acilan;
    if (!uzak) {
      // Yazan hesabın cihazı ama içerik alınamaz: üstüne buradakinin yazılabilmesi için yalnız sürümü öğrenilir.
      const simdiki = giden && this.#satirlar.get(adi(giden.tur, giden.profil, giden.anahtar));
      if (simdiki) this.#yerlestir({...simdiki, surum: kayit.surum, kirli: true});
      return true;
    }
    const {tur, profil, anahtar, durum} = uzak;
    const ad = adi(tur, profil, anahtar);
    const eski = this.#satirlar.get(ad);
    let yeni = eski ? birlestirDurum(eski.durum, durum) : durum;
    const son = enYeniDamga(durum);
    if (son) this.#goruldu(son);
    if (eski && !ayniDurum(yeni, durum) && canliAlanlar(yeni).size) {
      // Başka cihaz sildi, burada sonra değişti: kayıt yaşıyor, silmenin düşürdüğü alanlar olmadan kurulamaz.
      const dusen = [...canliAlanlar(eski.durum)].filter(([alan]) => !Object.hasOwn(yeni.a, alan));
      if (dusen.length) {
        const an = yeni.d && this.saat.ardi(yeni.d);
        const damga = an ? this.saat.gecmis(an) : this.saat.yeni();
        yeni = birlestirDurum(yeni, {a: Object.fromEntries(dusen.map(([alan, deger]) => [alan, [damga, deger]]))});
      }
    }
    const degisti = !eski || !ayniDurum(eski.durum, yeni);
    this.#yerlestir({
      tur, profil, anahtar, durum: yeni, surum: kayit.surum, kirli: !ayniDurum(yeni, durum), an: degisti ? Date.now() : eski.an,
    });
    if (degisti) degisen.set(ad, this.#satirlar.get(ad)!);
    return true;
  }

  #goruldu(damga: Damga) {
    this.saat.gor(damga);
    this.#konum.damga = Math.max(this.#konum.damga, damgaAni(damga));
  }

  /** Uydurma kayıtta null; hesabın bir cihazı yazmış ama içerik alınamıyorsa `uzak` yoktur. */
  async #coz(hesap: Hesap, anahtarlik: Anahtarlik, kayit: UzakKayit): Promise<{uzak?: Pick<Satir, 'tur' | 'profil' | 'anahtar' | 'durum'>} | null> {
    const {cihazlar} = hesap.zincir;
    const yazan = Object.hasOwn(cihazlar, kayit.cihaz) ? cihazlar[kayit.cihaz]! : undefined;
    if (!yazan || (yazan.cikti !== undefined && kayit.donem >= yazan.cikti) || !tamSayi(kayit.surum + 1)) return null;
    let metin: string;
    try {
      metin = await anahtarlik.ac(kayit, yazan.imza);
    } catch {
      return null;
    }
    try {
      const {t, p, k, s} = JSON.parse(metin);
      const durum = durumOku(s);
      const uzak = durum && {tur: t, profil: p, anahtar: k, durum};
      if (uzak && kayit.donem >= this.#konum.donem && kayitUygun(uzak) && await anahtarlik.kayitId(t, p, k) === kayit.id) return {uzak};
    } catch {
      /* biçimi bozuk */
    }
    return {};
  }

  /** Gönderilecek bir şey kalmadıysa true. */
  async #gonder(hesap: Hesap, degisen: Map<string, Satir>): Promise<boolean> {
    const kirli = this.satirlar().filter(satir => satir.kirli)
      .map(satir => ({satir, metin: JSON.stringify({t: satir.tur, p: satir.profil, k: satir.anahtar, s: satir.durum})}));
    // Sığmayan tek kayıt ötekilerin eşitlenmesini durdurmasın; cihazda kalır.
    const giden = kirli.filter(({metin}) => utf8(metin).length <= EN_BUYUK_SATIR);
    this.#sigmayan = kirli.length - giden.length;
    if (!giden.length) return true;
    await this.#agda(() => hesap.anahtariGuvenle());
    // Anahtar beklenirken açılan dönem burada görülmez; sunucu o paketi geri çevirir.
    const {donem} = hesap.zincir;
    const anahtarlik = await this.#agda(() => hesap.anahtarlik());
    let temiz = true;
    let uydurma = false;
    for (let i = 0; i < giden.length;) {
      const paket = new Map<string, {satir: Satir; kapali: KapaliKayit}>();
      for (let boy = 0; i < giden.length && paket.size < PAKET_KAYIT; i++) {
        const {satir, metin} = giden[i]!;
        const id = await anahtarlik.kayitId(satir.tur, satir.profil, satir.anahtar);
        const kapali = await anahtarlik.kapat(hesap.kim, id, satir.surum + 1, donem, metin);
        if (paket.size && boy + kapali.kutu.length > PAKET_HARF) break;
        boy += kapali.kutu.length;
        paket.set(id, {satir, kapali});
        this.#goruldu(enYeniDamga(satir.durum)!);
      }
      let yanit: {sonuc: {id: string; sira?: number; cakisma?: UzakKayit | null}[]; bas: number};
      try {
        yanit = await this.#agda(() => hesap.istek('POST', '/v1/kayitlar', {kayitlar: [...paket.values()].map(p => p.kapali)}));
      } catch (hata) {
        if (!(hata instanceof SunucuHatasi) || hata.kod !== 'donem-eski') throw hata;
        await this.#agda(() => hesap.guncelle());
        return false;
      }
      const {sonuc, bas} = yanit;
      yanitSart(tamSayi(bas) && Array.isArray(sonuc) && sonuc.length === paket.size && new Set(sonuc.map(s => s?.id)).size === paket.size &&
        sonuc.every(s => !!s && paket.has(s.id) && (!s.cakisma || tamSayi(s.cakisma.surum))));
      this.#konum.enSira = Math.max(this.#konum.enSira, bas);
      const acan = await this.#tazele(hesap, sonuc.flatMap(s => s.cakisma ?? []));
      for (const {id, cakisma} of sonuc) {
        const {satir, kapali} = paket.get(id)!;
        if (cakisma) {
          temiz = false;
          // Sürüm de kayıtla birlikte doğrulanır: uydurması bu kaydı bir daha gönderilemez yapardı.
          if (cakisma.id !== id || !await this.#gelen(hesap, acan, cakisma, degisen, satir)) uydurma = true;
          continue;
        }
        const simdiki = this.#satirlar.get(adi(satir.tur, satir.profil, satir.anahtar))!;
        // Gönderilirken yerelde yeniden değiştiyse yine gönderilecek.
        const bitti = cakisma === undefined && simdiki.durum === satir.durum;
        this.#yerlestir({...simdiki, surum: cakisma === undefined ? kapali.surum : 0, kirli: !bitti});
        temiz &&= bitti;
      }
      await this.kaydet();
    }
    yanitSart(!uydurma);
    return temiz;
  }
}
