/** Köprünün sayfasında uygulamadan önce eşleme, uygulama açıkken kopan bağlantı (docs/ev-koprusu.md). */
import {useEffect, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {Banner} from '@astryxdesign/core/Banner';
import {Button} from '@astryxdesign/core/Button';
import {Center} from '@astryxdesign/core/Center';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {List, ListItem} from '@astryxdesign/core/List';
import {Spinner} from '@astryxdesign/core/Spinner';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {TextInput} from '@astryxdesign/core/TextInput';

import {ErrorBoundary} from './ErrorBoundary';
import type {Baglanti, Bulunan, Esleme} from './evKoprusu';
import {geriTusunuKur} from './geriTusu';
import {arayuzSec, kopruIstemcisi, parcaInmedi} from './kopruModu';
import {hideSplash} from './splash';

type Istemci = Awaited<ReturnType<typeof kopruIstemcisi>>;
type Ad = Bulunan['ad'];

const EKLER: Record<Ad, {e: string; da: string; un: string}> = {
  Telefon: {e: 'telefona', da: 'Telefonda', un: 'Telefonun'},
  Bilgisayar: {e: 'bilgisayara', da: 'Bilgisayarda', un: 'Bilgisayarın'},
};
const sure = (sn: number) => (sn >= 60 ? `${Math.ceil(sn / 60)} dakika` : `${sn} saniye`);

/** Köprünün hata kodları burada, bu cihazın diliyle anlatılır. */
export function kopruHatasi(hata: unknown): string {
  const {kod, tekrarSn = 0, kalanDeneme = 0} = (hata ?? {}) as {kod?: string; tekrarSn?: number; kalanDeneme?: number};
  const sonra = tekrarSn ? ` ${sure(tekrarSn)} sonra yeniden dene.` : ' Biraz sonra yeniden dene.';
  switch (kod) {
    case 'kod_yanlis': return 'Kod yanlış.' + (kalanDeneme ? ` ${kalanDeneme} deneme hakkın kaldı.` : ' Yeni kod iste.');
    case 'deneme_bitti': case 'esleme_kilitli': return 'Kod çok kez yanlış yazıldı.' + sonra;
    case 'kod_suresi_doldu': case 'esleme_yok': return 'Kodun süresi doldu. Yeni kod iste.';
    case 'esleme_kapali': return 'Öteki cihazda Ayarlar > Televizyonlar açık değil. Açıp yeniden kod iste.';
    case 'esleme_mesgul': return 'Şu an başka bir cihaz bağlanıyor.' + sonra;
    case 'tv_siniri': return 'En çok 10 cihaz bağlanabilir. Öteki cihazda Ayarlar > Televizyonlar’dan birini kaldır.';
    case 'cok_istek': return 'Çok sık denendi.' + sonra;
    default: return 'Öteki cihaza ulaşılamadı. Özgürce İzle orada açık mı, ikiniz aynı ağda mısınız?';
  }
}

function Sayfa({children}: {children: ReactNode}) {
  return (
    <VStack as="main">
      <Center minHeight="100dvh" padding={5}>
        <VStack gap={6} width="100%" maxWidth="26rem">
          <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="Özgürce İzle" width="64" height="64" />
          {children}
        </VStack>
      </Center>
    </VStack>
  );
}

function Esle({k}: {k: Istemci}) {
  const [cihaz, setCihaz] = useState<Bulunan | null>();
  const [esleme, setEsleme] = useState<Esleme & {biter: number}>();
  const [kod, setKod] = useState('');
  const [hata, setHata] = useState<string | null>(k.baskasiCikardi() ? 'Bu cihazın bağlantısı kaldırılmış. Yeniden eşle.' : null);
  const [suruyor, setSuruyor] = useState(false);
  const [simdi, setSimdi] = useState(Date.now);
  const acik = useRef<{ip: string; istek: string}>(undefined);

  const ara = async (iptal?: AbortSignal) => {
    setCihaz(undefined);
    const bulunan = await k.sayfaKoprusu(iptal);
    if (!iptal?.aborted) setCihaz(bulunan);
  };
  useEffect(() => {
    hideSplash();
    const dur = new AbortController();
    void ara(dur.signal);
    return () => {
      dur.abort();
      // Yarıda bırakılan kod öteki cihazın ekranında asılı kalmasın.
      if (acik.current && k.kopruDurumu() !== 'bagli') k.esleIptal(acik.current.ip, acik.current.istek);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const birak = (neden: string | null) => {
    acik.current = undefined;
    setEsleme(undefined);
    setKod('');
    setHata(neden);
  };
  const kalan = esleme ? Math.max(0, Math.ceil((esleme.biter - simdi) / 1000)) : 0;
  useEffect(() => {
    if (!esleme) return undefined;
    const saat = window.setInterval(() => setSimdi(Date.now()), 1000);
    return () => window.clearInterval(saat);
  }, [esleme]);
  useEffect(() => {
    if (esleme && kalan === 0 && !suruyor) birak('Kodun süresi doldu. Yeni kod iste.');
  }, [esleme, kalan, suruyor]);

  const iste = async () => {
    if (!cihaz || suruyor) return;
    setSuruyor(true);
    setHata(null);
    try {
      const yeni = await k.esleBasla(cihaz.ip);
      acik.current = {ip: cihaz.ip, istek: yeni.istek};
      setSimdi(Date.now());
      setKod('');
      setEsleme({...yeni, biter: Date.now() + yeni.sureSn * 1000});
    } catch (e) {
      setHata(kopruHatasi(e));
    }
    setSuruyor(false);
  };
  const gonder = async (yazilan: string) => {
    if (!cihaz || !esleme || suruyor || yazilan.length !== esleme.hane) return;
    setSuruyor(true);
    setHata(null);
    try {
      // Başarılı olunca durum `bagli` olur ve bu ekran kalkar.
      const {istek} = esleme;
      await k.esleBitir(cihaz, istek, yazilan);
      acik.current = undefined;
    } catch (e) {
      const {kod: neden, kalanDeneme} = e as {kod?: string; kalanDeneme?: number};
      if (neden === 'kod_yanlis' && kalanDeneme) {
        setKod('');
        setHata(kopruHatasi(e));
      } else if (neden === 'ag' || neden === 'sure') setHata(kopruHatasi(e));
      else birak(kopruHatasi(e));
      setSuruyor(false);
    }
  };

  const ek = EKLER[cihaz?.ad ?? 'Bilgisayar'];
  const uyari = hata && <Banner role="alert" status="error" title={hata} collapsible={false} />;
  const icerik = () => {
    if (cihaz === undefined) return <Spinner label="Öteki cihaza bağlanılıyor" />;
    if (cihaz === null) return (
      <>
        <VStack gap={2}>
          <Heading level={1}>Öteki cihaza ulaşılamıyor</Heading>
          <Text color="secondary">
            Bu sayfayı açan bilgisayarda ya da telefonda Özgürce İzle açık olmalı ve aynı ağda bulunmalısınız. Adresi değiştiyse
            Ayarlar{'\u00a0>\u00a0'}Televizyonlar’da yazan yeni adresi aç.
          </Text>
        </VStack>
        <HStack><Button label="Tekrar dene" variant="primary" size="lg" onClick={() => void ara()} /></HStack>
      </>
    );
    if (cihaz.uyumsuz) return (
      <VStack gap={2}>
        <Heading level={1}>Sürümler uyuşmuyor</Heading>
        <Text color="secondary">{ek.da} Özgürce İzle’yi güncelle, sonra bu sayfayı yenile.</Text>
      </VStack>
    );
    if (esleme) return (
      <>
        <VStack gap={2}>
          <Heading level={1}>Kodu yaz</Heading>
          <Text color="secondary">{ek.un} ekranında {esleme.hane} haneli bir kod görünüyor.</Text>
        </VStack>
        {uyari}
        <TextInput
          label="Kod"
          size="lg"
          width="100%"
          inputMode="numeric"
          autoComplete="one-time-code"
          enterKeyHint="done"
          hasAutoFocus
          value={kod}
          isReadOnly={suruyor}
          isLoading={suruyor}
          onChange={deger => {
            const rakamlar = deger.replace(/\D/g, '').slice(0, esleme.hane);
            setKod(rakamlar);
            void gonder(rakamlar);
          }}
          onEnter={() => void gonder(kod)}
        />
        <HStack gap={3} vAlign="center" justify="between" wrap="wrap">
          <Button
            label="Vazgeç"
            variant="secondary"
            isDisabled={suruyor}
            onClick={() => {
              k.esleIptal(cihaz.ip, esleme.istek);
              birak(null);
            }}
          />
          <Text type="supporting" color="secondary" hasTabularNumbers>
            {`${Math.floor(kalan / 60)}:${String(kalan % 60).padStart(2, '0')} kaldı`}
          </Text>
        </HStack>
      </>
    );
    return (
      <>
        <VStack gap={2}>
          <Heading level={1}>Bu cihazı {ek.e} bağla</Heading>
          <Text color="secondary">Film ve diziler oradan gelir. Bunu bir kez yaparsın.</Text>
        </VStack>
        {uyari}
        <List listStyle="decimal">
          <ListItem label={<Text>{ek.da} Özgürce İzle’yi aç</Text>} />
          <ListItem label={<Text>{'Ayarlar\u00a0>\u00a0Televizyonlar’a gir ve o ekranda kal'}</Text>} />
          <ListItem label={<Text>Buradan kod iste, orada görünen kodu yaz</Text>} />
        </List>
        <VStack gap={2}>
          <Button label="Kod iste" variant="primary" size="lg" isLoading={suruyor} onClick={() => void iste()} />
          <Button label="Kumandayla kullanacağım" variant="ghost" onClick={() => arayuzSec('tv')} />
        </VStack>
      </>
    );
  };
  return (
    <Sayfa>{icerik()}</Sayfa>
  );
}

/** Kısa kopmalar söylenmez; oynayan video kendi önbelleğiyle sürdükçe üstüne pencere açılmaz. */
const SABIR_MS = 4_000;
const oynuyor = () => [...document.querySelectorAll('video')].some(v => !v.paused && !v.ended && v.readyState > 2);

/** Yenilenen sayfada parça yine inmezse yenileme bu aralıktan sık yinelenmez. */
const YENILEME_MS = 30_000;
const YENILENDI = 'ozgurceizle.kopru.parca';
const acilis = Date.now();
const sonYenileme = () => {
  try { return Number(sessionStorage.getItem(YENILENDI)); } catch { return acilis; }
};

/**
 * Ekranların parçaları da köprüden iner. Köprü o an yoksa ya da uygulama güncellenip eski parça kalktıysa `lazy`
 * hatayı saklar, o ekran sayfa yenilenmeden açılmaz: köprü yanıt verince sayfa yeniden açılır. Oynayan video beklenir.
 */
export function parcalariIzle(
  k: Pick<Istemci, 'yokla' | 'kopruDurumu' | 'kopruyuDinle'>, inmedi: () => void, yenile = () => window.location.reload(),
): () => void {
  let eksik = false;
  let saat: number | undefined;
  const dur = () => {
    window.clearInterval(saat);
    saat = undefined;
  };
  const dene = () => {
    if (!eksik || saat !== undefined || k.kopruDurumu() !== 'bagli') return;
    saat = window.setInterval(() => {
      if (k.kopruDurumu() !== 'bagli') return dur();
      if (oynuyor() || Date.now() - sonYenileme() < YENILEME_MS) return;
      dur();
      try { sessionStorage.setItem(YENILENDI, String(Date.now())); } catch { /* depolama kapalı: açılış anına bakılır */ }
      yenile();
    }, 500);
  };
  const hata = () => {
    eksik = true;
    parcaInmedi();
    inmedi();
    void k.yokla().then(dene);
  };
  window.addEventListener('vite:preloadError', hata);
  const birak = k.kopruyuDinle(dene);
  return () => {
    window.removeEventListener('vite:preloadError', hata);
    birak();
    dur();
  };
}

/** `hemen`: kullanıcı bir ekranı açamadı, nedeni beklemeden söylenir. */
function Koptu({k, hemen}: {k: Istemci; hemen: boolean}) {
  const [acik, setAcik] = useState(hemen);
  useEffect(() => { if (hemen) setAcik(true); }, [hemen]);
  const [suruyor, setSuruyor] = useState(false);
  useEffect(() => {
    const basladi = Date.now();
    const saat = window.setInterval(() => {
      if (Date.now() - basladi < SABIR_MS || document.hidden || oynuyor()) return;
      window.clearInterval(saat);
      setAcik(true);
    }, 500);
    return () => window.clearInterval(saat);
  }, []);
  const ad = k.kopruKaydi()?.ad ?? 'Bilgisayar';
  if (!acik) return null;
  return (
    <Dialog isOpen width={440} onOpenChange={setAcik}>
      <Layout
        header={<DialogHeader title={`${ad} yanıt vermiyor`} onOpenChange={setAcik} />}
        content={
          <LayoutContent padding={4}>
            <VStack gap={3}>
              <Text>
                {ad === 'Telefon'
                  ? 'Telefonda Özgürce İzle’yi aç ve ekranda açık tut. Aynı Wi‑Fi’da olmalısınız.'
                  : 'Bilgisayar açık ve Özgürce İzle çalışıyor olmalı. Aynı ağda olmalısınız.'}
              </Text>
              <Text color="secondary">
                {hemen ? 'Bağlantı gelince sayfa yenilenir.' : 'Bağlantı gelince kaldığın yerden sürer.'} Gelmiyorsa adres değişmiş olabilir: orada Ayarlar{'\u00a0>\u00a0'}Televizyonlar’da
                yazan adresi aç ve yeniden eşle.
              </Text>
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label="Kapat" variant="secondary" onClick={() => setAcik(false)} />
              <Button
                label="Şimdi dene"
                variant="primary"
                isLoading={suruyor}
                onClick={() => {
                  setSuruyor(true);
                  void k.simdiDene().finally(() => setSuruyor(false));
                }}
              />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}

/**
 * Eşlenmeden çocuklar çizilmez: eşleme kayıtlı afiş adreslerini değiştirir, onları okuyan modüller sonra yüklenmeli.
 */
export function KopruKapisi({children}: {children: () => ReactNode}) {
  const [k, setK] = useState<Istemci>();
  const [inemedi, setInemedi] = useState(false);
  const [durum, setDurum] = useState<Baglanti>();
  const [eksik, setEksik] = useState(false);
  const goruldu = useRef(false);

  useEffect(() => geriTusunuKur(), []);
  useEffect(() => {
    if (inemedi) return undefined;
    let birak: (() => void) | undefined;
    let bitti = false;
    // Uygulama bir kez açıldıysa modüller eski adresleri bellekte tutar: yeniden eşlenince sayfa baştan açılır.
    let bastan = false;
    void kopruIstemcisi().then(istemci => {
      if (bitti) return;
      const oku = () => {
        const yeni = istemci.kopruDurumu();
        if (yeni === 'eslesmemis') bastan = goruldu.current;
        else if (bastan) return window.location.reload();
        else goruldu.current = true;
        setDurum(yeni);
      };
      birak = istemci.kopruyuDinle(oku);
      oku();
      setK(istemci);
    }, () => {
      if (bitti) return;
      hideSplash();
      setInemedi(true);
    });
    return () => {
      bitti = true;
      birak?.();
    };
  }, [inemedi]);
  useEffect(() => k && parcalariIzle(k, () => setEksik(true)), [k]);

  if (inemedi) return (
    <Sayfa>
      <VStack gap={2}>
        <Heading level={1}>Sayfa tam açılamadı</Heading>
        <Text color="secondary">Öteki cihazda Özgürce İzle açık olmalı ve aynı ağda bulunmalısınız.</Text>
      </VStack>
      <HStack><Button label="Tekrar dene" variant="primary" size="lg" onClick={() => setInemedi(false)} /></HStack>
    </Sayfa>
  );
  if (!k || !durum) return null;
  if (durum === 'eslesmemis') return <Esle k={k} />;
  return (
    <>
      {/* Uygulamanın kendi parçası inmese de bağlantı penceresi ve yenileme yerinde kalsın. */}
      <ErrorBoundary isWhole>{children()}</ErrorBoundary>
      {durum === 'kopuk' && <Koptu k={k} hemen={eksik} />}
    </>
  );
}
