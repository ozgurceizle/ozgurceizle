/** İlk açılışta bir kez görünen hesap ekranı. Gösterim koşulu hesapSor.ts'te. */
import {useEffect, useRef, useState, useSyncExternalStore} from 'react';
import type {KeyboardEvent} from 'react';
import {VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';

import {anlik, basla, dinle, esitle, hataMetni, hesapAc} from './esitle/esitleme';
import {Adim, BulutKodu, Buyuk, Dugme, Dugmeler, EKLEME_YOLU, Eslesme, Kurtar, KurtarmaKodu, Sahne, useBaglanti, useIptal, useIslem} from './HesapAkisi';
import {hesapSoruldu} from './hesapSor';
import {hideSplash} from './splash';
import styles from './hesap.module.css';

/** Bağlanınca ilk kayıtların gelmesi en çok bu kadar beklenir. */
const KAYIT_BEKLEME = 6_000;
/** Bulutun bilete dönüştüğü görülsün. */
const BILET_SURESI = 1_200;
const uyu = (ms: number) => new Promise(tamam => setTimeout(tamam, ms));

type AdimAdi = '' | 'aciliyor' | 'bagla' | 'kurtar' | 'kod' | 'bagli' | 'kurtarildi';

/** Basılı tutulan OK, ekran değişince altına gelen düğmeye basmasın. */
function tekrariYut(e: KeyboardEvent) {
  if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
}

/** `baglandi`: cihaz var olan bir hesaba girdi, profiller değişmiş olabilir. */
export function IlkAcilis({onDone}: {onDone: (baglandi: boolean) => void}) {
  const tv = document.documentElement.dataset.tv !== undefined;
  const {durum, bekleyenKod} = useSyncExternalStore(dinle, anlik);
  const [adim, setAdim] = useState<AdimAdi>('');
  // TV'de bulut baştan ekrandadır: hesabı olan hiçbir şeye basmadan telefonunu tutar.
  const baglanti = useBaglanti(adim === 'bagla' || adim === 'bagli' || (tv && adim === ''));
  const {suruyor, calistir, hataKutusu} = useIslem();
  const iptal = useIptal();
  const metin = useRef<HTMLElement>(null);
  const bitti = useRef(false);
  const eslesiyor = !!baglanti.katilan && (adim === '' || adim === 'bagla');

  const bitir = (baglandi = false) => {
    if (bitti.current) return;
    bitti.current = true;
    hesapSoruldu();
    onDone(baglandi);
  };
  const geri = () => {
    setAdim('');
    if (tv) baglanti.yenile();
  };

  useEffect(() => {
    hideSplash();
    void basla();
  }, []);
  useEffect(() => {
    if (adim !== '' || eslesiyor) return;
    // Hesabı varmış, ya da öteki pencere açıkken burada hesap açılamaz: o zaman sonraki açılışta sorulur.
    if (durum === 'acik') bitir();
    else if (durum === 'mesgul') onDone(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [durum]);
  useEffect(() => {
    if (adim !== 'bagli') return;
    void Promise.all([uyu(BILET_SURESI), Promise.race([esitle(), uyu(KAYIT_BEKLEME)])]).then(() => bitir(true));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adim]);

  // Android'in ve kumandanın Geri tuşu bir adım geri götürür; ilk adımda uygulamaya kalır.
  const gerisi = adim === 'bagla' || adim === 'kurtar' || eslesiyor ? geri : undefined;
  const sonGeri = useRef(gerisi);
  sonGeri.current = gerisi;
  useEffect(() => {
    const tus = (e: globalThis.KeyboardEvent) => {
      if (!['Escape', 'GoBack', 'BrowserBack'].includes(e.key) || !sonGeri.current) return;
      e.preventDefault();
      sonGeri.current();
    };
    window.addEventListener('keydown', tus);
    return () => window.removeEventListener('keydown', tus);
  }, []);

  // Adım değişince odak boşta kalmaz: kumandada ilk düğmeye, ötekilerde metne gelir.
  const ekran = eslesiyor ? 'sayi' : adim === 'aciliyor' ? '' : adim;
  useEffect(() => {
    const odakla = () => {
      const alan = metin.current;
      if (!alan || (alan.contains(document.activeElement) && document.activeElement !== alan)) return;
      if (tv) alan.querySelector<HTMLElement>('input, button')?.focus({preventScroll: true, focusVisible: true} as FocusOptions);
      else if (ekran) alan.focus({preventScroll: true});
    };
    odakla();
    window.addEventListener('oz-splash-done', odakla);
    window.addEventListener('focus', odakla);
    return () => {
      window.removeEventListener('oz-splash-done', odakla);
      window.removeEventListener('focus', odakla);
    };
  }, [ekran, tv]);

  const ac = () => void calistir(async () => {
    const {signal} = iptal.simdiki;
    await basla();
    if (signal.aborted) return;
    if (anlik().hata != null) throw anlik().hata;
    setAdim('aciliyor');
    try {
      // Beklerken "Şimdi değil" denirse hesap açılmaz.
      await hesapAc(signal);
      setAdim('kod');
    } catch (hata) {
      setAdim('');
      throw hata;
    }
  });

  const icerik = () => {
    if (eslesiyor || (adim === 'bagla' && baglanti.hata != null)) {
      return <Eslesme key={baglanti.tur} baglanti={baglanti} onBack={geri} onDone={() => setAdim('bagli')} />;
    }
    switch (adim) {
      case 'bagla': return (
        <Adim
          baslik="Hesabına bağlan"
          aciklama={`Hesabının açık olduğu cihazda ${EKLEME_YOLU} aç. Kamerasını buluta tut ya da kodu yaz.`}
          geri="Geri"
          onBack={geri}>
          <Dugme label="Kurtarma kodum var" onClick={() => setAdim('kurtar')} />
        </Adim>
      );
      case 'kurtar': return <Kurtar onBack={geri} onDone={() => setAdim('kurtarildi')} />;
      case 'kod': return bekleyenKod
        ? <KurtarmaKodu kod={bekleyenKod} onDone={() => bitir()} onSonra={() => bitir()} />
        : <Adim baslik="Hesabın hazır"><Dugme label="Devam" variant="primary" onClick={() => bitir()} /></Adim>;
      case 'bagli': return (
        <Adim baslik="Bağlandı" aciklama="Kayıtların geliyor.">
          <Dugme label="Beklemeden devam et" onClick={() => bitir(true)} />
        </Adim>
      );
      case 'kurtarildi': return (
        <Adim baslik="Hesabına girdin" aciklama="Ayarlar > Hesap’taki listede tanımadığın bir cihaz varsa çıkar, ardından yeni kurtarma kodu al.">
          <Dugme label="Devam" variant="primary" onClick={() => bitir(true)} />
        </Adim>
      );
      default: return (
        <Adim
          baslik="Kaldığın yer her cihazında"
          aciklama={tv
            ? `Hesabın varsa telefonunda ${EKLEME_YOLU} açıp bu bulutu okut. Yoksa tek tuşla aç. E‑posta ve şifre yok.`
            : 'Listelerin ve izlediklerin telefonunda, bilgisayarında ve televizyonunda aynı kalsın. E‑posta ve şifre yok.'}>
          {hataKutusu}
          <Dugmeler>
            <Dugme label="Yeni hesap aç" variant="primary" isLoading={suruyor} onClick={ac} />
            {tv
              ? <Dugme label="Kurtarma kodum var" isDisabled={suruyor} onClick={() => setAdim('kurtar')} />
              : <Dugme label="Hesabım var" isDisabled={suruyor} onClick={() => setAdim('bagla')} />}
            <Dugme label="Şimdi değil" variant="ghost" onClick={() => bitir()} />
          </Dugmeler>
        </Adim>
      );
    }
  };

  return (
    <Buyuk value>
      <VStack as="main" className={styles.koyu} onKeyDownCapture={tekrariYut}>
        <VStack className={styles.acilis} data-adim={ekran}>
          <VStack hAlign="center" gap={2} className={styles.acilisSahne}>
            <Sahne bulut={baglanti.oda?.bulut} bitti={!!baglanti.katilan} />
            {(tv || adim === 'bagla') && <BulutKodu baglanti={baglanti} />}
            {tv && adim === '' && baglanti.hata != null && <Text color="secondary" role="status">{hataMetni(baglanti.hata)}</Text>}
          </VStack>
          <VStack ref={metin} tabIndex={-1} key={ekran} className={styles.acilisMetin}>{icerik()}</VStack>
        </VStack>
      </VStack>
    </Buyuk>
  );
}
