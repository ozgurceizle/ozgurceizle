import {ara, harita, ornekle, suzgec, type Kare} from './dalga';
import {bilesik, BIRIM, geri, hazirla, hizala, yarila, type Durus, type Kat} from './hizala';
import {hucreleriOku} from './hucre';
import {incelt, oturt, tasi, type Oturus} from './oturt';

/** Saniye: tutulan geçmiş, ilk denemeden önceki en az süre, hizalamanın başvurduğu karenin ömrü. */
const PENCERE = 2.3, EN_AZ = 0.42, ANAHTAR = 0.5;

/**
 * Kamera karelerinden bulutu okur. Kareler önce birbirine hizalanır (el hareketi + pozlama), sonra her noktanın
 * ışığı iki sıklıkta süzülür: durağan oda ve yansıma düşer, kılavuz dalga duruşu, veri dalgası bitleri verir.
 * Aramanın adımları ayrı karelere dağılır ki orta telefonda tek kare uzamasın.
 */
export class BulutOkuyucu {
  /** 0..1: arayüzün ilerleme göstergesi. */
  kilit = 0;
  private en = 0;
  private boy = 0;
  private dizi: Kare[] = [];
  /** Pencereden düşen karelerin belleği yeniden kullanılır. */
  private havuz: Uint16Array[] = [];
  private anahtar: {t: number; d: Durus; orta: Kat; kaba: Kat} | null = null;
  private hiz = {x: 0, y: 0};
  private aday: {P: Float32Array; liste: Oturus[] | null; d: Durus} | null = null;
  private otur: {h: Oturus; d: Durus} | null = null;
  private zayif = 0;

  sifirla(): void {
    this.havuz.push(...this.dizi.map((k) => k.yari));
    this.dizi = [];
    this.anahtar = this.aday = this.otur = null;
    this.hiz = {x: 0, y: 0};
    this.kilit = this.zayif = 0;
  }

  /** `tMs`: karenin çekildiği an. Okununca 16 bayt, yoksa null. */
  kare(gri: Uint8ClampedArray | Uint8Array, en: number, boy: number, tMs: number): Uint8Array | null {
    // Zamansız kare (tarayıcı çekim anını vermemiş) geçmişi bozar, bellek de boşalmaz olurdu.
    if (!Number.isFinite(tMs)) return null;
    const t = tMs / 1000, son = this.dizi[this.dizi.length - 1];
    if (en !== this.en || boy !== this.boy) {
      this.sifirla();
      this.havuz = [];
      this.en = en;
      this.boy = boy;
    } else if (son && (t < son.t || t - son.t > 0.7)) this.sifirla();
    else if (son && t - son.t < 0.008) return null;
    const w = en >> 1, h = boy >> 1, W = w >> 1, H = h >> 1, yari = this.havuz.pop() ?? new Uint16Array(w * h), im = new Float32Array(W * H);
    for (let y = 0, o = 0; y < h; y++) for (let x = 0, p = 2 * y * en; x < w; x++, p += 2) yari[o++] = gri[p]! + gri[p + 1]! + gri[p + en]! + gri[p + en + 1]!;
    for (let y = 0, o = 0; y < H; y++) for (let x = 0, p = 2 * y * w; x < W; x++, p += 2) im[o++] = (yari[p]! + yari[p + 1]! + yari[p + w]! + yari[p + w + 1]!) / 16;
    const orta: Kat = {en: W, boy: H, kat: 2, im}, kaba = yarila(orta), d = this.izle(orta, kaba, t);
    if (!this.anahtar || t - this.anahtar.t > ANAHTAR) {
      hazirla(orta);
      hazirla(kaba);
      this.anahtar = {t, d, orta, kaba};
    }
    this.dizi.push({t, yari, kucuk: kaba.im, d});
    while (this.dizi[0]!.t < t - PENCERE) this.havuz.push(this.dizi.shift()!.yari);
    const sure = t - this.dizi[0]!.t;
    if (sure < EN_AZ || this.dizi.length < 8) {
      this.ilerle(0.15 * (sure / EN_AZ));
      return null;
    }
    return this.dene(t, kaba.en, kaba.boy);
  }

  private ilerle(x: number): void {
    this.kilit += 0.35 * (Math.min(1, x) - this.kilit);
  }

  /** Yeni karenin evrensel düzlemdeki duruşu. Sahne değiştiyse ya da el savrulduysa eski kareler bırakılır. */
  private izle(orta: Kat, kaba: Kat, t: number): Durus {
    const A = this.anahtar, son = this.dizi[this.dizi.length - 1];
    if (!A || !son) return BIRIM;
    const q = bilesik(son.d, geri(A.d)), dt = t - son.t;
    q.bx += this.hiz.x * dt;
    q.by += this.hiz.y * dt;
    hizala(A.kaba, kaba.im, q, 8);
    const kalan = hizala(A.orta, orta.im, q, 4);
    if (kalan > 40 || Math.hypot(q.ar - 1, q.ai) > 0.4 || !(q.g > 0.15 && q.g < 7)) {
      this.sifirla();
      return BIRIM;
    }
    const d = bilesik(q, A.d);
    this.hiz = {x: (0.7 * (d.bx - son.d.bx)) / dt, y: (0.7 * (d.by - son.d.by)) / dt};
    return d;
  }

  private dene(t: number, W: number, H: number): Uint8Array | null {
    const D = this.dizi, d = D[D.length - 1]!.d, agir = suzgec(D, t);
    if (!agir) return null;
    const son = geri(d), bag = D.map((k) => bilesik(k.d, son)), h = this.otur ? tasi(this.otur.h, bilesik(d, geri(this.otur.d))) : this.bul(D, bag, agir, d, W, H);
    if (!h) {
      this.ilerle(0.2);
      return null;
    }
    const o = ornekle(D, bag, agir, h, this.en >> 1, this.boy >> 1), a = incelt(o.k, h), c = a.puan > 0.3 ? hucreleriOku(o.z, o.k, a.faz) : null;
    this.ilerle(0.2 + 0.75 * a.puan * Math.min(1, t - D[0]!.t));
    this.zayif = a.puan < 0.3 ? this.zayif + 1 : 0;
    const kacik = Math.hypot(a.h[3]!, a.h[4]!) > 0.5 || Math.hypot(a.h[5]!, a.h[6]!) > 0.6;
    this.otur = this.zayif > 2 || kacik ? null : {h: a.h, d};
    if (c) this.kilit = 1;
    return c;
  }

  /** Bulutu arar: bir karede harita, sonrakinde adaylar, sonrakinde duruş. */
  private bul(D: Kare[], bag: Durus[], agir: Float32Array, d: Durus, W: number, H: number): Oturus | null {
    const A = this.aday;
    if (!A) this.aday = {P: harita(D, bag, agir, W, H), liste: null, d};
    else if (!A.liste) A.liste = ara(A.P, W, H);
    else {
      this.aday = null;
      const en = A.liste.map((h) => oturt(A.P, W, H, h, 10)).reduce((a, b) => (b.puan > a.puan ? b : a), {puan: 0.35, h: null as Oturus | null});
      if (en.h) this.zayif = 0;
      return en.h && tasi(en.h, bilesik(d, geri(A.d)));
    }
    return null;
  }
}
