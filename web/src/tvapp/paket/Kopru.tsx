/** @jsxImportSource solid-js */
/**
 * Ev köprüsü ekranları: cihazı bul, kodu yaz, bağlantı kopunca bekle. Samsung ve LG paketi cihazı ağda arar.
 * Köprünün tarayıcıda açılan sayfasında cihaz bellidir: adres sorulmaz, ağ taranmaz, kod ekranı kendiliğinden gelir.
 */
import {createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack} from 'solid-js';
import {
  baskasiCikardi, esleBasla, esleBitir, esleIptal, kim, kopruDurumu, kopruKaydi, kopruyuDinle, KopruHatasi, sayfaKoprusu, simdiDene, tara,
  taranacaklar, tvAdresleri, yerelIpMi, type Baglanti, type Bulunan,
} from '../../evKoprusu';
import {kopruModu} from '../../kopruModu';
import {hideSplash} from '../../splash';
import {focused, isFocused, pushScreen, setFocus, type Screen} from '../core/focus';
import {rakam} from './cihaz';
import {dokunmatigeGec, kapat as uygulamayiKapat} from './istemci';
import '../screens/account.css';
import '../screens/profile.css';
import './kopru.css';

type Dugme = [ad: string, is: () => void];
type Adim =
  | {ad: 'ara'}
  | {ad: 'adres'}
  | {ad: 'kod'; cihaz: Bulunan; istek: string; hane: number; biter: number}
  | {ad: 'kopuk'}
  | {ad: 'cik'; geri: Adim};

const sayfada = kopruModu();
const CIKARILDI = (sayfada ? 'Bu cihazın' : 'Bu TV’nin') + ' bağlantısı kaldırılmış. Yeniden bağla.';
const BU = sayfada ? 'bu cihazla' : 'TV ile';
const YENI_ADRES = sayfada ? '\nOrada başka bir adres yazıyorsa tarayıcıda onu aç.' : '';
const TARAMA_ARASI_MS = 3_000;
const ADRES_MS = 4_000;
const KOD_TUSLARI = ['123', '456', '789'].map(s => [...s]).concat([['Sil', '0', 'Temizle']]);
const ADRES_TUSLARI = ['123', '456', '789'].map(s => [...s]).concat([['Sil', '0', '.']]);
/** Cihazın adı cümlede: "Telefonuna bağlan", "Bilgisayarında aç". */
const EKLER = {
  Telefon: {e: 'telefona', i: 'telefonun', de: 'Telefonunda', e2: 'Telefonuna'},
  Bilgisayar: {e: 'bilgisayara', i: 'bilgisayarın', de: 'Bilgisayarında', e2: 'Bilgisayarına'},
};
const sure = (sn: number) => sn >= 60 ? `${Math.ceil(sn / 60)} dk` : `${sn} sn`;

function metin(hata: unknown): string {
  if (!(hata instanceof KopruHatasi)) return 'Bağlanılamadı. Yeniden dene.';
  const sonra = hata.tekrarSn ? ` ${sure(hata.tekrarSn)} sonra yeniden dene.` : '';
  switch (hata.kod) {
    case 'kod_yanlis': return 'Kod yanlış.' + (hata.kalanDeneme ? ` ${hata.kalanDeneme} deneme kaldı.` : '');
    case 'deneme_bitti': case 'esleme_kilitli': return 'Kod çok kez yanlış yazıldı.' + sonra;
    case 'kod_suresi_doldu': case 'esleme_yok': return 'Kodun süresi doldu. Yeniden bağlan, yeni kod gösterilir.';
    case 'esleme_kapali': return 'Öteki cihazda Ayarlar > Televizyonlar’ı aç, sonra yeniden bağlan.';
    case 'esleme_mesgul': return 'Şu an başka bir cihaz bağlanıyor.' + sonra;
    case 'tv_siniri': return 'En çok 10 cihaz bağlanabilir. Öteki cihazda Ayarlar > Televizyonlar’dan birini kaldır.';
    case 'cok_istek': return 'Çok sık denendi.' + sonra;
    case 'ag': case 'sure': case 'kopru_kapali': return 'Cihaza ulaşılamadı. Özgürce İzle orada ekranda açık mı?';
    default: return hata.message;
  }
}

/** Bağlantı varken hiçbir şey çizmez; koptuğunda ne açıksa onun üstüne gelir. */
export function Kopru() {
  const [durum, degis] = createSignal<Baglanti>(kopruDurumu());
  onCleanup(kopruyuDinle(() => degis(kopruDurumu())));
  onMount(hideSplash);
  // Adresi yeni yazan kullanıcı bir de Bağlan'a basmasın. Bağlantı sonradan kaldırıldıysa kendiliğinden başlamaz.
  let otomatik = sayfada && kopruDurumu() === 'eslesmemis';
  const ilk = () => otomatik && !(otomatik = false);
  return <Show when={durum() !== 'bagli'}><Ekran durum={durum()} otomatik={ilk}/></Show>;
}

function Ekran(props: {durum: Baglanti; otomatik: () => boolean}) {
  const ilk = (): Adim => ({ad: untrack(() => props.durum) === 'kopuk' ? 'kopuk' : 'ara'});
  const [adim, gec] = createSignal<Adim>(ilk());
  const [bulunan, setBulunan] = createSignal<Bulunan[]>([]);
  const [adressiz, setAdressiz] = createSignal(false);
  const [arandi, setArandi] = createSignal(false);
  const [yazilan, yaz] = createSignal('');
  const [hata, bildir] = createSignal(untrack(() => props.durum) === 'eslesmemis' && baskasiCikardi() ? CIKARILDI : '');
  const [mesgul, setMesgul] = createSignal(false);
  const [kalan, setKalan] = createSignal(0);
  const kapanis = new AbortController();
  let onek = '';
  onCleanup(() => { kapanis.abort(); birak(); });

  const kod = () => { const a = adim(); return a.ad === 'kod' ? a : undefined; };
  const yaziyor = () => adim().ad === 'kod' || adim().ad === 'adres';
  const tuslar = () => adim().ad === 'kod' ? KOD_TUSLARI : ADRES_TUSLARI;
  const uyumlu = () => bulunan().filter(b => !b.uyumsuz);

  /** Kod ekranından çıkılınca öteki cihazdaki kod da kapanır. */
  function birak() {
    const a = untrack(kod);
    if (a && kopruDurumu() !== 'bagli') esleIptal(a.cihaz.ip, a.istek);
  }
  function ac(yeni: Adim, neden = '') {
    birak();
    gec(yeni);
    bildir(neden);
    yaz(yeni.ad === 'adres' ? onek : '');
    setFocus(yeni.ad === 'kod' || yeni.ad === 'adres' ? 'tus0' : 'dugme', 0);
  }
  const basa = (neden = '') => ac({ad: 'ara'}, neden);

  // Bağlantı ekranı açıkken TV listeden çıkarılırsa ya da tersi.
  createEffect(() => {
    const {durum} = props;
    untrack(() => {
      if (durum === 'kopuk' && adim().ad === 'ara' && !bulunan().length) ac({ad: 'kopuk'});
      if (durum === 'eslesmemis' && adim().ad === 'kopuk') basa(baskasiCikardi() ? CIKARILDI : '');
    });
  });

  // Arama, öteki cihazda anahtar açılana dek sürer.
  createEffect(() => {
    if (adim().ad !== 'ara') return;
    const dur = new AbortController();
    onCleanup(() => dur.abort());
    void (async () => {
      while (sayfada && !dur.signal.aborted) {
        const b = document.hidden ? undefined : await sayfaKoprusu(dur.signal);
        if (dur.signal.aborted) return;
        if (b !== undefined) {
          setArandi(true);
          // Aynı cihazın düğmesi her yoklamada baştan kurulmasın.
          setBulunan(eski => b && eski[0]?.ad === b.ad && eski[0].uyumsuz === b.uyumsuz ? eski : b ? [b] : []);
          if (b && !b.uyumsuz && props.otomatik()) bagla(b);
        }
        await new Promise(tamam => setTimeout(tamam, TARAMA_ARASI_MS));
      }
      while (!dur.signal.aborted) {
        const benim = await tvAdresleri();
        if (benim[0]) onek = benim[0].slice(0, benim[0].lastIndexOf('.') + 1);
        setAdressiz(!benim.length);
        const gorulen = new Set<string>();
        if (!document.hidden) await tara(taranacaklar(benim, kopruKaydi()?.ip), b => {
          gorulen.add(b.ip);
          setBulunan(eski => [...eski.filter(x => x.ip !== b.ip), b].sort((x, y) => x.ip.localeCompare(y.ip)));
        }, dur.signal);
        if (dur.signal.aborted) return;
        // Kapanan cihazın düğmesi kalmasın.
        if (!document.hidden) setBulunan(eski => eski.every(b => gorulen.has(b.ip)) ? eski : eski.filter(b => gorulen.has(b.ip)));
        await new Promise(tamam => setTimeout(tamam, TARAMA_ARASI_MS));
      }
    })();
  });

  // Kodun kalan süresi.
  createEffect(() => {
    const a = kod();
    if (!a) return;
    const say = () => {
      const sn = Math.max(0, Math.ceil((a.biter - Date.now()) / 1000));
      setKalan(sn);
      if (!sn && !untrack(mesgul)) basa('Kodun süresi doldu. Yeniden bağlan, yeni kod gösterilir.');
    };
    say();
    const sayac = setInterval(say, 500);
    onCleanup(() => clearInterval(sayac));
  });

  async function calis(is: () => Promise<void>) {
    if (mesgul()) return;
    setMesgul(true);
    bildir('');
    try { await is(); }
    catch (neden) { if (!kapanis.signal.aborted) bildir(metin(neden)); }
    finally { setMesgul(false); }
  }

  const bagla = (cihaz: Bulunan) => void calis(async () => {
    const onceki = adim();
    const e = await esleBasla(cihaz.ip, kapanis.signal);
    // Beklerken Geri'ye basıldıysa kod ekranda kalmasın.
    if (kapanis.signal.aborted || adim() !== onceki) return esleIptal(cihaz.ip, e.istek);
    ac({ad: 'kod', cihaz, istek: e.istek, hane: e.hane, biter: Date.now() + e.sureSn * 1000});
  });

  const koduGonder = () => void calis(async () => {
    const a = kod();
    if (!a) return;
    try { await esleBitir(a.cihaz, a.istek, yazilan()); }
    catch (neden) {
      if (adim() !== a) return;
      yaz('');
      // Yalnız yanlış kodda aynı kod yeniden denenebilir.
      if (neden instanceof KopruHatasi && ['kod_yanlis', 'ag', 'sure', 'cok_istek'].includes(neden.kod)) {
        setFocus('tus0', 0);
        throw neden;
      }
      basa(metin(neden));
    }
  });

  const adresiDene = () => void calis(async () => {
    const ip = yazilan();
    if (!yerelIpMi(ip)) throw new KopruHatasi('adres', 'Bu bir ev ağı adresi değil. Örnek: 192.168.1.20');
    const onceki = adim();
    const cihaz = await kim(ip, ADRES_MS, kapanis.signal);
    if (adim() !== onceki) return;
    if (!cihaz) throw new KopruHatasi('adres', 'Bu adreste Özgürce İzle bulunamadı. Adresi ve öteki cihazın ekranını kontrol et.');
    if (cihaz.uyumsuz) throw new KopruHatasi('surum', 'İki uygulamanın sürümü uyuşmuyor. İkisini de güncelle.');
    setMesgul(false);
    bagla(cihaz);
  });

  function tusla(tus: string) {
    if (mesgul()) return;
    bildir('');
    if (tus === 'Temizle') return yaz('');
    if (tus === 'Sil') return yaz(yazilan().slice(0, -1));
    const a = kod();
    yaz((yazilan() + tus).slice(0, a ? a.hane : 15));
    if (a && yazilan().length === a.hane) koduGonder();
  }

  const dugmeler = createMemo((): Dugme[] => {
    const a = adim();
    switch (a.ad) {
      case 'ara': return [
        ...uyumlu().map((b): Dugme => [uyumlu().length > 1 ? `${b.ad} · ${b.ip}` : sayfada ? 'Bağlan' : `${EKLER[b.ad].e2} bağlan`, () => bagla(b)]),
        sayfada ? ['Dokunmatik görünüm', dokunmatigeGec] : ['Adresi elle yaz', () => ac({ad: 'adres'})],
        ...(kopruKaydi() ? [['Vazgeç', () => ac({ad: 'kopuk'})] as Dugme] : []),
      ];
      case 'adres': return [['Bağlan', adresiDene], ['Vazgeç', () => basa()]];
      case 'kod': return [['Vazgeç', () => basa()]];
      case 'kopuk': return [
        ['Şimdi dene', () => void calis(async () => { await simdiDene(); })],
        ...(sayfada ? [] : [['Başka cihaza bağlan', () => basa()] as Dugme]),
      ];
      case 'cik': return [['Vazgeç', () => ac(a.geri)], ['Çık', () => uygulamayiKapat(() => ac(a.geri, 'Çıkmak için tarayıcıyı kapat.'))]];
    }
  });
  // Yeni cihaz bulununca düğmeler kayar: seçim yazıda kalmaz, ilk cihaza gelir.
  createEffect((once: number) => {
    const sayi = uyumlu().length;
    if (sayi && !once && untrack(() => adim().ad) === 'ara') untrack(() => setFocus('dugme', 0));
    return sayi;
  }, 0);

  const rows = () => [
    ...(yaziyor() ? tuslar().map((satir, i) => ({id: 'tus' + i, size: () => satir.length, sameColumn: true})) : []),
    {id: 'dugme', size: () => dugmeler().length},
  ];
  const screen: Screen = {
    id: 'kopru', rows,
    onSelect: (row, i) => row === 'dugme' ? dugmeler()[i]?.[1]() : tusla(tuslar()[Number(row.slice(3))]![i]!),
    onBack() {
      const a = adim();
      if (a.ad === 'cik') ac(a.geri);
      else if (yaziyor()) basa();
      else if (a.ad === 'ara' && kopruKaydi()) ac({ad: 'kopuk'});
      else ac({ad: 'cik', geri: a});
      return true;
    },
  };
  // Alttaki sayfa bu sırada yeni ekran açabilir ya da kapatabilir; kumanda hep bu ekranda kalır.
  let kapat: (() => void) | undefined;
  let yer = {row: '', index: 0};
  createEffect(() => {
    const f = focused();
    if (f.screen === 'kopru') { yer = f; return; }
    untrack(() => { kapat?.(); kapat = pushScreen(screen, yer); });
  });
  onCleanup(() => kapat?.());
  onMount(() => {
    const rakamlar = (e: KeyboardEvent) => {
      const n = yaziyor() && !e.repeat ? rakam(e) : '';
      if (!n) return;
      e.preventDefault();
      tusla(n);
    };
    window.addEventListener('keydown', rakamlar);
    onCleanup(() => window.removeEventListener('keydown', rakamlar));
  });

  const ad = () => kopruKaydi()?.ad ?? 'Bilgisayar';
  const baslik = () => {
    switch (adim().ad) {
      case 'ara': return sayfada && uyumlu().length ? `${EKLER[uyumlu()[0]!.ad].e2} bağlan` : 'Telefonunu ya da bilgisayarını bağla';
      case 'adres': return 'Öteki cihazın adresini yaz';
      case 'kod': return `${EKLER[kod()!.cihaz.ad].de} görünen kodu yaz`;
      case 'kopuk': return `${EKLER[ad()].e2} ulaşılamıyor`;
      case 'cik': return 'Çıkmak istiyor musun?';
    }
  };
  const aciklama = () => {
    switch (adim().ad) {
      case 'ara': return sayfada ? 'Filmler ve diziler evindeki telefondan ya da bilgisayardan gelir. Bir kez bağlaman yeter.' : 'Bu TV’de filmler ve diziler evindeki telefondan ya da bilgisayardan gelir. TV ile aynı ağda olmaları yeter.';
      case 'adres': return 'Adres, öteki cihazda Ayarlar > Televizyonlar bölümünde yazar. İki nokta ve sonrasını yazma.';
      case 'kod': return `Kod ${Math.floor(kalan() / 60)}:${String(kalan() % 60).padStart(2, '0')} daha geçerli.`;
      case 'kopuk': return ad() === 'Telefon'
        ? `Telefonunda Özgürce İzle’yi aç ve izlerken ekranda açık tut. Telefon, ${BU} aynı Wi‑Fi’da olmalı.${YENI_ADRES}`
        : `Bilgisayarının açık olduğundan ve Özgürce İzle’nin çalıştığından emin ol. Bilgisayar, ${BU} aynı ağda olmalı.${YENI_ADRES}`;
      case 'cik': return '';
    }
  };
  const bilgi = () => {
    if (adim().ad === 'kopuk') return 'Kendiliğinden yeniden deneniyor…';
    if (adim().ad !== 'ara') return '';
    if (sayfada) return uyumlu().length || !arandi() ? '' : bulunan().length ? 'Bu sayfa eski kalmış. Tarayıcıda yenile.' : 'Öteki cihaza ulaşılamıyor. Özgürce İzle orada açık mı?';
    if (uyumlu().length) return uyumlu().length > 1 ? 'Hangisine bağlanılsın?' : `${uyumlu()[0]!.ad} bulundu.`;
    if (bulunan().length) return 'Bulunan cihazdaki sürüm bu TV’yle uyuşmuyor. İki uygulamayı da güncelle.';
    return adressiz() ? 'TV’nin ağ adresi okunamadı. Öteki cihazın adresini elle yaz.' : 'Ağında aranıyor…';
  };

  return <section class="tv-account tv-kopru" data-adim={adim().ad} role="dialog" aria-label={baslik()}>
    <section>
      <h1>{baslik()}</h1>
      <Show when={yaziyor()}><p class="account-code" data-long={adim().ad === 'adres' ? '' : undefined}>
        {adim().ad === 'kod' ? yazilan().padEnd(kod()!.hane, '·').replace(/^(.{3})(?=.)/, '$1 ') : yazilan() || '···'}</p></Show>
      <Show when={aciklama()}><p>{aciklama()}</p></Show>
      <Show when={bilgi()}><p class="kopru-bilgi" role="status">{bilgi()}</p></Show>
      <Show when={hata()}><p class="account-error" role="alert">{hata()}</p></Show>
      <footer><For each={dugmeler()}>{([yazi, is], i) =>
        <button data-focused={isFocused('dugme', i())()} onClick={is}>{mesgul() && !i() && adim().ad !== 'kod' ? 'Bekleniyor…' : yazi}</button>}
      </For></footer>
    </section>
    <Show when={yaziyor()}><aside class="account-keys profile-pad"><For each={tuslar()}>{(satir, n) => <For each={satir}>{(tus, i) =>
      <button data-focused={isFocused('tus' + n(), i())()} onClick={() => tusla(tus)}>{tus}</button>}
    </For>}</For></aside></Show>
    <Show when={adim().ad === 'ara'}><aside class="kopru-adimlar">
      <h2>Öteki cihazda</h2>
      <ol>
        <li><b>1</b>Özgürce İzle’yi aç.</li>
        <li><b>2</b>Ayarlar &gt; Televizyonlar’da {sayfada ? 'anahtarı aç' : 'TV’lere izin ver'}, o ekranda kal.</li>
        <li><b>3</b>Sonra da uygulama ekranda açık kalsın.</li>
      </ol>
    </aside></Show>
  </section>;
}
