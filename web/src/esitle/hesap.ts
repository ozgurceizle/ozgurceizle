/** Eşitleme hesabı: açma, cihaz ekleme ve çıkarma, kurtarma (docs/esitleme-protokolu.md §2, §3, §6). */
import {Sunucu, SunucuHatasi, tamSayi, yanitSart} from './ag';
import {rastgele, type Baytlar} from './kod';
import {
  Anahtarlik, cihazUret, eskiyiAc, eskiyiKapat, kurtarmaAc, kurtarmaUret, kurtarmaYeriBul, sar, sarmaAc, taahhut,
  type AcikAnahtarlar, type Kimlik,
} from './sifre';
import {etkinCihazlar, girisIsle, girisYaz, ilkGiris, KURTARMA, zinciriIsle, ZincirHatasi, type Giris, type Zincir} from './zincir';

/** Cihazda saklanan her şey. İçerik anahtarları saklanmaz, her açılışta sunucudaki sarmadan açılır. */
export interface HesapKaydi {
  kim: Kimlik;
  zincir: Zincir;
}

const DENEME = 4;

export class Hesap {
  #anahtarlik: Anahtarlik | undefined;

  private constructor(readonly sunucu: Sunucu, readonly kim: Kimlik, public zincir: Zincir) {}

  static ac(sunucu: Sunucu, kayit: HesapKaydi) {
    return new Hesap(sunucu, kayit.kim, kayit.zincir);
  }

  get no() {
    return this.zincir.hesap;
  }

  kayit(): HesapKaydi {
    return {kim: this.kim, zincir: this.zincir};
  }

  istek<T>(yontem: string, yol: string, veri?: unknown): Promise<T> {
    return this.sunucu.istek<T>(yontem, yol, veri, {kim: this.kim, hesap: this.no});
  }

  /** Yeni hesap. `kod` yalnız burada görünür: bir daha gösterilemez, yenisi üretilebilir. */
  static async olustur(sunucu: Sunucu): Promise<{hesap: Hesap; kod: string}> {
    const [kim, kurtarma] = await Promise.all([cihazUret(), kurtarmaUret()]);
    const icerik = rastgele(32);
    const giris = await ilkGiris(kim, kurtarma.acik, await taahhut(icerik, 1));
    const zincir = await girisIsle(null, giris);
    const hesap = new Hesap(sunucu, kim, zincir);
    await hesap.istek('POST', '/v1/hesap', {
      giris, sarmalar: await herkeseSar(zincir, icerik), kurtarma: await kurtarma.kutula(zincir.hesap),
    });
    return {hesap, kod: kurtarma.kod};
  }

  /** Eşleştirmede numarası öğrenilen hesaba bu cihazla bağlanır; `ekleyen` hâlâ yetkili olmalı. */
  static async baglan(sunucu: Sunucu, kim: Kimlik, no: string, ekleyen?: string): Promise<Hesap> {
    const {girisler} = await sunucu.istek<{girisler: Giris[]}>('GET', '/v1/zincir?sonra=-1', undefined, {kim, hesap: no});
    const zincir = await zinciriIsle(null, girisler);
    const etkin = etkinCihazlar(zincir);
    if (zincir.hesap !== no) throw new ZincirHatasi('başka bir hesabın zinciri');
    if (kim.ad !== KURTARMA && !etkin.includes(kim.ad)) throw new ZincirHatasi('bu cihaz eklenmemiş');
    if (ekleyen && !etkin.includes(ekleyen)) throw new ZincirHatasi('onaylayan cihaz hesapta değil');
    return new Hesap(sunucu, kim, zincir);
  }

  /** Bütün cihazlar kaybolduysa: koddan hesabı bulur, bu cihazı ekler. Kod yanlışsa null. */
  static async kurtar(sunucu: Sunucu, kod: string): Promise<Hesap | null> {
    const bulunan = await kurtarmaYeriBul(kod);
    if (!bulunan) return null;
    let yanit: {hesap: string; kutu: string};
    try {
      yanit = await sunucu.istek('POST', '/v1/kurtarma', {yer: bulunan.yer});
    } catch (hata) {
      if (hata instanceof SunucuHatasi && hata.kod === 'yok') return null;
      throw hata;
    }
    const acilan = await kurtarmaAc(bulunan.S, yanit.kutu);
    // Açık anahtarlar zincirden gelir; gizli yarısı kutudan çıkanla uyuşmazsa sarma açılmaz.
    const gecici = await Hesap.baglan(sunucu, {ad: KURTARMA, imza: '', degisim: '', ...acilan}, acilan.hesap);
    const kurtarma = new Hesap(sunucu, {...gecici.kim, ...gecici.zincir.kurtarma}, gecici.zincir);
    const kim = await cihazUret();
    await kurtarma.ekle(kim);
    return new Hesap(sunucu, kim, kurtarma.zincir);
  }

  /** Öteki cihazların yaptığı ekleme ve çıkarmaları alır. */
  async guncelle(): Promise<void> {
    const {girisler, bas} = await this.istek<{girisler: Giris[]; bas: number}>('GET', `/v1/zincir?sonra=${this.zincir.sira}`);
    yanitSart(tamSayi(bas));
    if (bas < this.zincir.sira) throw new ZincirHatasi('sunucudaki cihaz listesi geriye gitmiş');
    if (girisler.length) this.#gec(await zinciriIsle(this.zincir, girisler));
  }

  #gec(zincir: Zincir) {
    if (zincir.donem !== this.zincir.donem) this.#anahtarlik = undefined;
    this.zincir = zincir;
  }

  /** Bütün dönemlerin anahtarları; her biri zincirdeki taahhütle denetlenir. */
  async anahtarlik(): Promise<Anahtarlik> {
    if (this.#anahtarlik) return this.#anahtarlik;
    const {donem, sarma, eskiler} = await this.istek<{donem: number; sarma: string; eskiler: Record<string, string>}>('GET', '/v1/anahtar');
    yanitSart(tamSayi(donem) && !!eskiler);
    if (donem !== this.zincir.donem) await this.guncelle();
    const {taahhutler} = this.zincir;
    if (donem !== this.zincir.donem) throw new ZincirHatasi('anahtar dönemi zincire uymuyor');
    let icerik: Baytlar = await sarmaAc(sarma, donem, this.kim, taahhutler[donem]!);
    const donemler = new Map([[donem, icerik]]);
    for (let d = donem; d > 1; d--) {
      icerik = await eskiyiAc(icerik, d, eskiler[d]!, taahhutler[d - 1]!);
      donemler.set(d - 1, icerik);
    }
    return this.#anahtarlik = new Anahtarlik(this.no, donemler);
  }

  /** Zincire giriş ekler; başka cihaz araya girdiyse güncel zincirle yeniden kurar. */
  async #ilerlet(kur: () => Promise<{giris: Giris} & Record<string, unknown>>) {
    for (let i = 1; ; i++) {
      const paket = await kur();
      const zincir = await girisIsle(this.zincir, paket.giris);
      try {
        await this.istek('POST', '/v1/zincir', paket);
        this.#gec(zincir);
        return;
      } catch (hata) {
        const kod = hata instanceof SunucuHatasi ? hata.kod : '';
        // "ag": giriş yazılmış ama yanıtı kaybolmuş olabilir; güncel zincir gerçeği söyler.
        if (!['zincir-eski', 'ag'].includes(kod) || i === DENEME) throw hata;
        await this.guncelle();
        if (this.zincir.son === zincir.son) return;
      }
    }
  }

  async ekle(yeni: AcikAnahtarlar & {ad: string}) {
    await this.#ilerlet(async () => {
      const {donem} = this.zincir;
      const icerik = (await this.anahtarlik()).icerik(donem);
      const cihaz = {id: yeni.ad, imza: yeni.imza, degisim: yeni.degisim};
      return {
        giris: await girisYaz(this.zincir, this.kim, {tur: 'ekle', cihaz}),
        sarmalar: {[yeni.ad]: await sar(icerik, donem, yeni.ad, yeni.degisim)},
      };
    });
  }

  /** Cihazı çıkarır ve içerik anahtarını yeniler: çıkan cihaz sonraki kayıtları okuyamaz. */
  async cikar(ad: string) {
    await this.#ilerlet(async () => {
      const {icerik, eski, ozet} = await this.#yeniDonem();
      const giris = await girisYaz(this.zincir, this.kim, {tur: 'cikar', cikan: ad, taahhut: ozet});
      return {giris, eski, sarmalar: await herkeseSar(await girisIsle(this.zincir, giris), icerik)};
    });
  }

  /** Yeni kurtarma kodu; eskisi geçersiz olur. */
  async kurtarmayiYenile(): Promise<string> {
    const kurtarma = await kurtarmaUret();
    await this.#ilerlet(async () => {
      const {icerik, eski, ozet} = await this.#yeniDonem();
      const giris = await girisYaz(this.zincir, this.kim, {tur: 'kurtarma', kurtarma: kurtarma.acik, taahhut: ozet});
      return {
        giris, eski, sarmalar: await herkeseSar(await girisIsle(this.zincir, giris), icerik), kurtarma: await kurtarma.kutula(this.no),
      };
    });
    return kurtarma.kod;
  }

  async #yeniDonem() {
    const donem = this.zincir.donem + 1;
    const onceki = (await this.anahtarlik()).icerik(donem - 1);
    const icerik = rastgele(32);
    return {icerik, eski: await eskiyiKapat(icerik, donem, onceki), ozet: await taahhut(icerik, donem)};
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
