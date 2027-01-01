/** Eşitleme hesabı: açma, cihaz ekleme ve çıkarma, kurtarma (docs/esitleme-protokolu.md §2, §3, §6). */
import {iptalSart, Sunucu, SunucuHatasi, tamSayi, yanitSart} from './ag';
import {rastgele, type Baytlar} from './kod';
import {
  Anahtarlik, cihazUret, eskiyiAc, eskiyiKapat, kurtarmaAc, kurtarmaUret, kurtarmaYeriBul, sar, sarmaAc, taahhut,
  type AcikAnahtarlar, type Kimlik, type KurtarmaKutusu,
} from './sifre';
import {
  etkinCihazlar, girisIsle, girisOzeti, girisYaz, ilkGiris, KURTARMA, zinciriIsle, ZincirHatasi, type Giris, type Zincir,
} from './zincir';

/** Cihazda saklanan her şey. İçerik anahtarları saklanmaz, her açılışta sunucudaki sarmadan açılır. */
export interface HesapKaydi {
  kim: Kimlik;
  zincir: Zincir;
  /** Kullanıcının henüz "yazdım" demediği ya da yenilemesi yarıda kalan kurtarma kodu. */
  bekleyenKod?: BekleyenKod;
}

/** Kod ve ait olduğu açık anahtarlar: geçerli olup olmadığını zincir söyler. */
export interface BekleyenKod extends AcikAnahtarlar {
  kod: string;
  /** Yarıda kalan yenileme aynı kodla yeniden denenir. */
  kutu: KurtarmaKutusu;
}

/** Vazgeçildi ama `ad` cihazı hesaba eklenmiş olabilir. */
export class VazgecmeHatasi extends Error {
  override name = 'VazgecmeHatasi';
  constructor(readonly ad: string) {
    super('iptal edildi, cihaz hesapta kalmış olabilir');
  }
}

type Paket = {giris: Giris} & Record<string, unknown>;

const DENEME = 4;
/** Vazgeçen cihazın hesaptan çıkmayı yeniden deneme aralıkları: imzalı istek beş dakika daha geçebilir. */
const CIKMA_ARASI = [5_000, 30_000, 120_000, 300_000];
const CIKMA_BEKLEME = 3_000;
const uyu = (ms: number) => new Promise<false>(tamam => setTimeout(tamam, ms, false));

export class Hesap {
  #anahtarlik: Anahtarlik | undefined;
  /** Sunucudan alınan girişlerin özetleri. */
  readonly #alinan = new Set<string>();
  #sira: Promise<unknown> = Promise.resolve();
  /** Son ekleme sunucuya gönderildi: yanıtı ne olursa olsun geçmiş olabilir. */
  #gonderildi = false;

  private constructor(readonly sunucu: Sunucu, readonly kim: Kimlik, public zincir: Zincir, public bekleyenKod?: BekleyenKod) {}

  static ac(sunucu: Sunucu, kayit: HesapKaydi) {
    return new Hesap(sunucu, kayit.kim, kayit.zincir, kayit.bekleyenKod);
  }

  get no() {
    return this.zincir.hesap;
  }

  kayit(): HesapKaydi {
    return {kim: this.kim, zincir: this.zincir, bekleyenKod: this.bekleyenKod};
  }

  /**
   * Bekleyen kod hesabın güncel kurtarma kodu mu? Zincirde görünmemesi hiç geçmeyeceğini göstermez:
   * yolda kalan yenileme sonradan ulaşabilir, o yüzden kod durur.
   */
  get bekleyenGecerli(): boolean {
    const {kurtarma} = this.zincir;
    return this.bekleyenKod?.imza === kurtarma.imza && this.bekleyenKod.degisim === kurtarma.degisim;
  }

  /** Kullanıcı kodu yazdı; çağıran yeni kaydı saklar. */
  koduUnut() {
    this.bekleyenKod = undefined;
  }

  istek<T>(yontem: string, yol: string, veri?: unknown): Promise<T> {
    return this.sunucu.istek<T>(yontem, yol, veri, {kim: this.kim, hesap: this.no});
  }

  /** Yeni hesap. `kod`, yazıldı denene dek `bekleyenKod`da da durur. */
  static async olustur(sunucu: Sunucu): Promise<{hesap: Hesap; kod: string}> {
    const [kim, kurtarma] = await Promise.all([cihazUret(), kurtarmaUret()]);
    const icerik = rastgele(32);
    const giris = await ilkGiris(kim, kurtarma.acik, await taahhut(icerik, 1));
    const zincir = await girisIsle(null, giris);
    const kutu = await kurtarma.kutula(zincir.hesap);
    const hesap = new Hesap(sunucu, kim, zincir, {kod: kurtarma.kod, ...kurtarma.acik, kutu});
    await hesap.istek('POST', '/v1/hesap', {giris, sarmalar: await herkeseSar(zincir, icerik), kurtarma: kutu});
    return {hesap, kod: kurtarma.kod};
  }

  /** Eşleştirmede numarası öğrenilen hesaba bu cihazla bağlanır; `ekleyen` hâlâ yetkili olmalı. */
  static async baglan(sunucu: Sunucu, kim: Kimlik, no: string, ekleyen?: string, iptal?: AbortSignal): Promise<Hesap> {
    const {girisler} = await sunucu.istek<{girisler: Giris[]}>('GET', '/v1/zincir?sonra=-1', undefined, {kim, hesap: no}, iptal);
    const zincir = await zinciriIsle(null, girisler);
    const etkin = etkinCihazlar(zincir);
    if (zincir.hesap !== no) throw new ZincirHatasi('başka bir hesabın zinciri');
    if (kim.ad !== KURTARMA && !etkin.includes(kim.ad)) throw new ZincirHatasi('bu cihaz eklenmemiş');
    if (ekleyen && !etkin.includes(ekleyen)) throw new ZincirHatasi('onaylayan cihaz hesapta değil');
    const hesap = new Hesap(sunucu, kim, zincir);
    // Anahtarını açamayan cihaz hiç eşitleyemez: bağlandı denmeden önce anlaşılsın.
    if (kim.ad !== KURTARMA) await hesap.anahtarlik();
    iptalSart(iptal);
    return hesap;
  }

  /** Bütün cihazlar kaybolduysa: koddan hesabı bulur, bu cihazı ekler. Kod yanlışsa null. */
  static async kurtar(sunucu: Sunucu, kod: string, iptal?: AbortSignal): Promise<Hesap | null> {
    const bulunan = await kurtarmaYeriBul(kod);
    if (!bulunan) return null;
    let yanit: {hesap: string; kutu: string};
    try {
      yanit = await sunucu.istek('POST', '/v1/kurtarma', {yer: bulunan.yer}, undefined, iptal);
    } catch (hata) {
      if (hata instanceof SunucuHatasi && hata.kod === 'yok') return null;
      throw hata;
    }
    const acilan = await kurtarmaAc(bulunan.S, yanit.kutu);
    // Açık anahtarlar zincirden gelir; gizli yarısı kutudan çıkanla uyuşmazsa sarma açılmaz.
    const gecici = await Hesap.baglan(sunucu, {ad: KURTARMA, imza: '', degisim: '', ...acilan}, acilan.hesap, undefined, iptal);
    const kurtarma = new Hesap(sunucu, {...gecici.kim, ...gecici.zincir.kurtarma}, gecici.zincir);
    const kim = await cihazUret();
    try {
      await kurtarma.ekle(kim, iptal);
    } catch (hata) {
      // Eklenmiş olabilir; anahtarı atılmadan hesaptan çıkar.
      if (kurtarma.#gonderildi) await Hesap.vazgec(sunucu, kim, acilan.hesap);
      throw hata;
    }
    return new Hesap(sunucu, kim, kurtarma.zincir);
  }

  /**
   * Bağlanmaktan vazgeçen cihaz kendini çıkarır ki hesapta adsız durmasın. İlk deneme (sınırlı süre)
   * beklenir, olmazsa arkada yinelenir: eklenmesi sonradan kesinleşebilir. Hata vermez.
   */
  static async vazgec(sunucu: Sunucu, kim: Kimlik, no: string): Promise<void> {
    const dene = async () => {
      try {
        await (await Hesap.baglan(sunucu, kim, no)).cikar(kim.ad);
        return true;
      } catch {
        return false;
      }
    };
    const ilk = dene();
    void ilk.then(async cikti => {
      for (const ara of CIKMA_ARASI) {
        if (cikti) return;
        await uyu(ara);
        cikti = await dene();
      }
    });
    await Promise.race([ilk, uyu(CIKMA_BEKLEME)]);
  }

  /** Öteki cihazların yaptığı ekleme ve çıkarmaları alır. */
  async guncelle(): Promise<void> {
    for (;;) {
      const z = this.zincir;
      // Bilinen son giriş de istenir: aynı boyda ama ayrılmış zincir böyle görülür.
      const {girisler, bas} = await this.istek<{girisler: Giris[]; bas: number}>('GET', `/v1/zincir?sonra=${z.sira - 1}`);
      yanitSart(tamSayi(bas) && Array.isArray(girisler));
      // Yanıt beklenirken zincir bu cihazda ilerledi: eski soruya verilen yanıt bir şey söylemez.
      if (z !== this.zincir) continue;
      const [son, ...yeniler] = girisler;
      if (bas < z.sira || await girisOzeti(String(son?.govde)) !== z.son) {
        throw new ZincirHatasi('sunucudaki cihaz listesi geriye gitmiş', 'geri');
      }
      const yeni = await zinciriIsle(z, yeniler);
      for (const giris of girisler) this.#alinan.add(await girisOzeti(giris.govde));
      return this.#gec(yeni);
    }
  }

  /** Aynı anda süren iki işlemden geride kalanı zinciri geri götüremez. */
  #gec(yeni: Zincir) {
    if (yeni.sira <= this.zincir.sira) return;
    const gecerliydi = this.bekleyenGecerli;
    this.zincir = yeni;
    // Kod başka cihazda yenilendi: bu artık hiçbir yerde geçmez, yeniden de kullanılmaz.
    if (gecerliydi && !this.bekleyenGecerli) this.koduUnut();
  }

  /** Bütün dönemlerin anahtarları; her biri zincirdeki taahhütle denetlenir. */
  async anahtarlik(): Promise<Anahtarlik> {
    for (let i = 1; !this.#anahtarlik?.donemler.has(this.zincir.donem); i++) {
      if (i > DENEME) throw new ZincirHatasi('anahtar dönemi zincire uymuyor');
      const {donem, sarma, eskiler} = await this.istek<{donem: number; sarma: string; eskiler: Record<string, string>}>('GET', '/v1/anahtar');
      yanitSart(tamSayi(donem) && !!eskiler);
      if (donem > this.zincir.donem) await this.guncelle();
      const {taahhutler} = this.zincir;
      if (donem !== this.zincir.donem) continue;
      let icerik: Baytlar = await sarmaAc(sarma, donem, this.kim, taahhutler[donem]!);
      const donemler = new Map([[donem, icerik]]);
      for (let d = donem; d > 1; d--) {
        icerik = await eskiyiAc(icerik, d, eskiler[d]!, taahhutler[d - 1]!);
        donemler.set(d - 1, icerik);
      }
      this.#anahtarlik = new Anahtarlik(this.no, donemler);
    }
    return this.#anahtarlik!;
  }

  /** Zinciri değiştiren işlemler bu cihazda birbirini bekler. */
  #sirayla<T>(is: () => Promise<T>): Promise<T> {
    const sonuc = this.#sira.then(is);
    this.#sira = sonuc.catch(() => undefined);
    return sonuc;
  }

  /**
   * Zincire giriş ekler; başka cihaz araya girdiyse güncel zincirle yeniden kurar.
   * `kur` yalnız kendisine verilen zinciri kullanır: dönem, taahhüt ve sarmalar hep aynı andan olmalı.
   * Yapılacak iş kalmadıysa null döndürür.
   */
  async #ilerlet(kur: (z: Zincir, icerik: Baytlar) => Promise<Paket | null>, iptal?: AbortSignal) {
    for (let i = 1; ; i++) {
      iptalSart(iptal);
      const anahtarlik = await this.anahtarlik();
      const z = this.zincir;
      const paket = await kur(z, anahtarlik.icerik(z.donem));
      if (!paket) return;
      const yeni = await girisIsle(z, paket.giris);
      iptalSart(iptal);
      this.#gonderildi = true;
      try {
        await this.istek('POST', '/v1/zincir', paket);
        return this.#gec(yeni);
      } catch (hata) {
        // "ag": giriş yazılmış ama yanıtı kaybolmuş olabilir; güncel zincir gerçeği söyler.
        if (!(hata instanceof SunucuHatasi) || !['zincir-eski', 'ag'].includes(hata.kod)) throw hata;
        await this.guncelle();
        if (this.#alinan.has(yeni.son)) return;
        if (i === DENEME) throw hata;
      }
    }
  }

  /** Giriş gönderildikten sonra vazgeçilirse geri alınır; alınamazsa `VazgecmeHatasi`. */
  ekle(yeni: AcikAnahtarlar & {ad: string}, iptal?: AbortSignal): Promise<void> {
    const cihaz = {id: yeni.ad, imza: yeni.imza, degisim: yeni.degisim};
    return this.#sirayla(async () => {
      this.#gonderildi = false;
      try {
        await this.#ilerlet(async (z, icerik) => {
          // Kopmuş görünen önceki deneme sonradan ulaşmış olabilir.
          const eklendi = z.cihazlar[yeni.ad];
          return eklendi && eklendi.cikti === undefined ? null : {
            giris: await girisYaz(z, this.kim, {tur: 'ekle', cihaz}),
            sarmalar: {[yeni.ad]: await sar(icerik, z.donem, yeni.ad, yeni.degisim)},
          };
        }, iptal);
        iptalSart(iptal);
      } catch (hata) {
        if (!this.#gonderildi || !iptal?.aborted) throw hata;
        await this.#ekleneniGeriAl(yeni.ad);
        iptalSart(iptal);
      }
    });
  }

  async #ekleneniGeriAl(ad: string) {
    // Kurtarma anahtarı çıkarma imzalayamaz; eklenen cihaz kendisi çıkar.
    if (this.kim.ad === KURTARMA) throw new VazgecmeHatasi(ad);
    try {
      await this.#ilerlet(async (z, icerik) => {
        const eklenen = z.cihazlar[ad];
        // Ekleme hâlâ yolda olabilir: zincir ilerleyince artık geçmez.
        if (!eklenen) return this.#donemAc(z, icerik, {tur: 'anahtar'});
        return eklenen.cikti === undefined ? this.#donemAc(z, icerik, {tur: 'cikar', cikan: ad}) : null;
      });
    } catch {
      throw new VazgecmeHatasi(ad);
    }
  }

  /** Cihazı çıkarır ve içerik anahtarını yeniler: çıkan cihaz sonraki kayıtları okuyamaz. */
  cikar(ad: string): Promise<void> {
    return this.#sirayla(() => this.#ilerlet(async (z, icerik) =>
      // Başka cihaz daha önce çıkarmış olabilir.
      (z.cihazlar[ad]?.cikti === undefined ? this.#donemAc(z, icerik, {tur: 'cikar', cikan: ad}) : null)));
  }

  /**
   * Kayıt yazmadan önce çağrılır. Son dönemi kendini çıkaran cihaz açtıysa anahtarı o seçmiştir;
   * yenisi açılır. Gerekmiyorsa istek atmaz.
   */
  async anahtariGuvenle(): Promise<void> {
    if (!this.zincir.kendiCikti) return;
    await this.#sirayla(() => this.#ilerlet(async (z, icerik) =>
      (z.kendiCikti ? this.#donemAc(z, icerik, {tur: 'anahtar'}) : null)));
  }

  /**
   * Yeni kurtarma kodu; eskisi geçersiz olur. Kod sunucuya gitmeden önce `sakla`nır: yanıt kaybolursa
   * eski kod ölmüş, yenisi görülmemiş kalmaz. Yarıda kalan yenileme hep aynı kodla sürer; böylece geciken
   * istek ne zaman ulaşırsa ulaşsın geçerli olan kod eldekidir.
   */
  kurtarmayiYenile(sakla: (k: HesapKaydi) => Promise<void>): Promise<string> {
    return this.#sirayla(async () => {
      if (this.bekleyenKod) await this.guncelle();
      const onceki = this.bekleyenKod;
      if (onceki && this.bekleyenGecerli) return onceki.kod;
      const bekleyen = onceki ?? await this.#kodUret();
      this.bekleyenKod = bekleyen;
      try {
        await sakla(this.kayit());
      } catch (hata) {
        this.bekleyenKod = onceki;
        throw hata;
      }
      const {kod, imza, degisim, kutu} = bekleyen;
      await this.#ilerlet(async (z, icerik) => (this.bekleyenKod !== bekleyen || z.kurtarma.imza === imza ? null
        : {...await this.#donemAc(z, icerik, {tur: 'kurtarma', kurtarma: {imza, degisim}}), kurtarma: kutu}));
      // Ardından başka cihaz da yenilediyse geçerli kod onun gösterdiğidir.
      if (!this.bekleyenGecerli) throw new SunucuHatasi('zincir-eski');
      return kod;
    });
  }

  async #kodUret(): Promise<BekleyenKod> {
    const {kod, acik, kutula} = await kurtarmaUret();
    return {kod, ...acik, kutu: await kutula(this.no)};
  }

  /** Dönemi ilerleten giriş ve yeni anahtarın sarmaları. */
  async #donemAc(z: Zincir, onceki: Baytlar, eylem: {tur: 'cikar'; cikan: string} | {tur: 'kurtarma'; kurtarma: AcikAnahtarlar} | {tur: 'anahtar'}) {
    const donem = z.donem + 1;
    const icerik = rastgele(32);
    const giris = await girisYaz(z, this.kim, {...eylem, taahhut: await taahhut(icerik, donem)});
    const yeni = await girisIsle(z, giris);
    const eski = await eskiyiKapat(icerik, donem, onceki);
    // Sunucu bunları denetleyemez; yanlışı bütün cihazları kalıcı olarak kilitler.
    if (await taahhut(icerik, yeni.donem) !== yeni.taahhutler[yeni.donem]) throw new ZincirHatasi('yeni dönem zincire uymuyor');
    await eskiyiAc(icerik, yeni.donem, eski, z.taahhutler[z.donem]!);
    return {giris, eski, sarmalar: await herkeseSar(yeni, icerik)};
  }

  /** Hesabı ve sunucudaki bütün kayıtları siler. */
  async sil() {
    await this.istek('DELETE', '/v1/hesap');
  }
}

async function herkeseSar(z: Zincir, icerik: Baytlar): Promise<Record<string, string>> {
  const alicilar: [string, string][] = [
    ...etkinCihazlar(z).map((ad): [string, string] => [ad, z.cihazlar[ad]!.degisim]),
    [KURTARMA, z.kurtarma.degisim],
  ];
  return Object.fromEntries(await Promise.all(alicilar.map(async ([ad, acik]) => [ad, await sar(icerik, z.donem, ad, acik)])));
}
