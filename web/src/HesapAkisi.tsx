/** Hesap ekranlarının ortak parçaları: ilk açılış (IlkAcilis) ve Ayarlar > Hesap (HesapBolumu) kullanır. */
import {createContext, useContext, useEffect, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {Banner} from '@astryxdesign/core/Banner';
import {Button, type ButtonProps} from '@astryxdesign/core/Button';
import {Center} from '@astryxdesign/core/Center';
import {RadioList, RadioListItem} from '@astryxdesign/core/RadioList';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {TextInput} from '@astryxdesign/core/TextInput';

import type {Cizim} from './bulut';
import {SunucuHatasi} from './esitle/ag';
import {EslemeHatasi} from './esitle/esle';
import {baglantiKodu, hataMetni, koduYazdim, kurtar} from './esitle/esitleme';
import {sayiMetni} from './esitle/kod';
import {yerelVeriVar} from './esitle/kopru';
import {prefersStill} from './hafif';
import {blockPhoneInput} from './remoteControl';
import styles from './hesap.module.css';

/** Hesabı açık cihazdaki yol; satır sonunda bölünmez. */
export const EKLEME_YOLU = 'Ayarlar\u00a0>\u00a0Hesap\u00a0>\u00a0Cihaz\u00a0ekle’yi';

/** Tam ekran akışta (ilk açılış) başlık ve düğmeler büyür. */
export const Buyuk = createContext(false);

/** Ekrandan çıkılınca işlemi iptal eden işaret. */
export function useIptal() {
  const [iptal] = useState(() => ({simdiki: new AbortController()}));
  useEffect(() => {
    // Geliştirme modunda etki iki kez çalışır; iptal edilmiş olan yeniden kullanılmasın.
    if (iptal.simdiki.signal.aborted) iptal.simdiki = new AbortController();
    return () => iptal.simdiki.abort();
  }, [iptal]);
  return iptal;
}

/** Bir işlemin sürme ve hata hali; aynı anda ikinci kez başlamaz. */
export function useIslem() {
  const [suruyor, setSuruyor] = useState(false);
  const [hata, setHata] = useState<unknown>(null);
  const calistir = async (yap: () => Promise<unknown>) => {
    if (suruyor) return;
    setSuruyor(true);
    setHata(null);
    try {
      await yap();
    } catch (e) {
      setHata(e);
    } finally {
      setSuruyor(false);
    }
  };
  return {suruyor, calistir, hata, hataKutusu: hata != null && <Banner role="alert" status="error" title={hataMetni(hata)} />};
}

/**
 * Basılan düğme ekranıyla birlikte gittiyse odak yeni ekrana gelir: klavye başa dönmez, ekran okuyucu yeniyi okur.
 * TV düzeninde kumanda için ilk düğmeye gelir.
 */
export function useOdakGelsin(ekran = '') {
  const yer = useRef<HTMLElement>(null);
  useEffect(() => {
    if (document.activeElement && document.activeElement !== document.body) return;
    const ilk = document.documentElement.dataset.tv === undefined ? null : yer.current?.querySelector<HTMLElement>('input, button');
    (ilk ?? yer.current)?.focus({preventScroll: true, ...(ilk && {focusVisible: true})} as FocusOptions);
  }, [ekran]);
  return {ref: yer, tabIndex: -1, className: styles.odak};
}

export function Dugme(props: ButtonProps) {
  const buyuk = useContext(Buyuk);
  return <Button {...props} size={buyuk ? 'lg' : 'md'} width={buyuk ? '100%' : undefined} />;
}

/** Alt alta (tam ekranda) ya da yan yana düğmeler. */
export function Dugmeler({children}: {children: ReactNode}) {
  return useContext(Buyuk)
    ? <VStack gap={2} width="100%" className={styles.dugmeler}>{children}</VStack>
    : <HStack gap={2} wrap="wrap">{children}</HStack>;
}

export function Adim({baslik, aciklama, onBack, geri = 'Vazgeç', children}: {
  baslik: string; aciklama?: ReactNode; onBack?: () => void; geri?: string; children?: ReactNode;
}) {
  const buyuk = useContext(Buyuk);
  const {className, ...odak} = useOdakGelsin(baslik);
  return (
    <VStack {...odak} gap={buyuk ? 5 : 4} hAlign="start" width="100%" className={`${styles.adim} ${className}`}>
      <VStack gap={buyuk ? 2 : 1}>
        {buyuk
          ? <Heading level={1} type="display-3" textWrap="balance" className={styles.baslik}>{baslik}</Heading>
          : <Heading level={3}>{baslik}</Heading>}
        {aciklama && <Text color="secondary" type={buyuk ? 'large' : 'body'} textWrap="pretty">{aciklama}</Text>}
      </VStack>
      {children}
      {onBack && <Dugme label={geri} variant="ghost" onClick={onBack} />}
    </VStack>
  );
}

/** Başka bir ekrandakiyle karşılaştırılacak ya da oraya yazılacak metin. */
export function Sayi({children}: {children: string}) {
  return <Text type="display-3" hasTabularNumbers className={styles.sayi}>{children}</Text>;
}

/* ------------------------------------------------------------- bulut */

const EN_COK_PIKSEL = 800;

/**
 * Bilet simgesi; `bulut` gelince canlı buluta döner, `bitti` olunca bulut yeniden bilete toplanır.
 * Ekranda değilken çizilmez.
 */
export function Sahne({bulut, bitti = false}: {bulut?: Uint8Array; bitti?: boolean}) {
  const yer = useRef<HTMLElement>(null);
  const cizim = useRef<Cizim>(undefined);
  const biten = useRef(bitti);
  const [gorunur, setGorunur] = useState(true);
  const [canli, setCanli] = useState(false);

  useEffect(() => {
    if (!('IntersectionObserver' in window) || !yer.current) return;
    const bak = new IntersectionObserver(girdiler => setGorunur(girdiler.at(-1)!.isIntersecting));
    bak.observe(yer.current);
    return () => bak.disconnect();
  }, []);
  /** Toz bilete toplanınca yerini simgenin kendisi alır. */
  const bitir = async (c: Cizim) => {
    await c.tamam();
    setCanli(false);
  };
  useEffect(() => {
    biten.current = bitti;
    if (bitti && cizim.current) void bitir(cizim.current);
  }, [bitti]);
  useEffect(() => {
    if (!bulut || !gorunur) return;
    let birakildi = false;
    let birak = () => undefined as void;
    void import('./bulut').then(({bulutCiz, kodla}) => {
      if (birakildi || !yer.current) return;
      // Durdurulan tuval yeniden kullanılamaz: her bulutun kendi tuvali olur.
      const tuval = document.createElement('canvas');
      tuval.className = styles.tuval!;
      tuval.width = tuval.height = Math.min(EN_COK_PIKSEL, Math.round(yer.current.clientWidth * window.devicePixelRatio));
      yer.current.append(tuval);
      const c = bulutCiz(tuval, kodla(bulut), {azHareket: prefersStill()});
      birak = () => {
        c.dur();
        tuval.remove();
        cizim.current = undefined;
        setCanli(false);
      };
      if (!c.calisir) return birak();
      cizim.current = c;
      setCanli(true);
      if (biten.current) void bitir(c);
    }).catch(hata => console.warn('bulut:', hata));
    return () => {
      birakildi = true;
      birak();
    };
  }, [bulut, gorunur]);

  return (
    <Center ref={yer as React.Ref<HTMLDivElement>} className={styles.sahne} data-canli={canli || undefined}>
      <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" className={styles.bilet} />
    </Center>
  );
}

/* ------------------------------------------- bu cihazı hesaba bağlama */

type Oda = Awaited<ReturnType<typeof baglantiKodu>>;
type Katilan = Awaited<ReturnType<Oda['katilim']>>;
interface BaglantiHali {
  oda?: Oda;
  katilan?: Katilan;
  hata?: unknown;
}
export interface Baglanti extends BaglantiHali {
  /** Her yeni denemede değişir. */
  tur: number;
  yenile(): void;
}

const YENIDEN_DENEME = 10_000;
const KOPMA_ARASI = 2_000;
/** Bundan önce biten oda süresi dolduğu için bitmemiştir: kendiliğinden yenisi istenmez. */
const EN_AZ_OMUR = 60_000;
/** Sayfa gizliyken sunucudan boşuna kod istenmez. */
const gorununce = (iptal: AbortSignal) => new Promise<void>(tamam => {
  const bak = () => {
    if (document.hidden && !iptal.aborted) return;
    document.removeEventListener('visibilitychange', bak);
    iptal.removeEventListener('abort', bak);
    tamam();
  };
  document.addEventListener('visibilitychange', bak);
  iptal.addEventListener('abort', bak);
  bak();
});
const agYok = (e: unknown) => e instanceof SunucuHatasi && e.kod === 'ag';
const suresiDoldu = (e: unknown) => (e instanceof EslemeHatasi && e.kod === 'sure') || (e instanceof SunucuHatasi && e.kod === 'yok');

/** Beklerken bir an kopan bağlantı kodu düşürmesin. */
async function katilimBekle(oda: Oda): Promise<Katilan> {
  for (let kopma = 1; ; kopma++) {
    try {
      return await oda.katilim();
    } catch (e) {
      if (!agYok(e) || kopma > 3) throw e;
      await new Promise(tamam => setTimeout(tamam, KOPMA_ARASI));
    }
  }
}

/** `acik` iken bu cihazın bulutunu ve kodunu hazır tutar; süresi dolan kendiliğinden yenilenir. */
export function useBaglanti(acik = true): Baglanti {
  const [tur, setTur] = useState(0);
  const [hal, setHal] = useState<BaglantiHali>({});
  useEffect(() => {
    if (!acik) return setHal({});
    const iptal = new AbortController();
    let sayac: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      try {
        for (;;) {
          await gorununce(iptal.signal);
          if (iptal.signal.aborted) return;
          const oda = await baglantiKodu(iptal.signal);
          if (iptal.signal.aborted) return;
          setHal({oda});
          const bas = Date.now();
          try {
            const katilan = await katilimBekle(oda);
            if (!iptal.signal.aborted) setHal({oda, katilan});
            return;
          } catch (e) {
            if (iptal.signal.aborted || !suresiDoldu(e) || Date.now() - bas < EN_AZ_OMUR) throw e;
          }
        }
      } catch (e) {
        if (iptal.signal.aborted) return;
        setHal({hata: e});
        // Bağlantı gelince kullanıcı bir şeye basmadan sürsün.
        if (agYok(e)) sayac = setTimeout(() => setTur(n => n + 1), YENIDEN_DENEME);
      }
    })();
    return () => {
      clearTimeout(sayac);
      iptal.abort();
    };
  }, [acik, tur]);
  return {...hal, tur, yenile: () => setTur(n => n + 1)};
}

function YerelSoru({onSec, onBack, suruyor, children}: {onSec: (ayri: boolean) => void; onBack: () => void; suruyor?: boolean; children?: ReactNode}) {
  const [secim, setSecim] = useState('birlestir');
  return (
    <Adim baslik="Bu cihazda izlediklerin ne olsun?" onBack={onBack}>
      <RadioList label="Bu cihazdaki kayıtlar" isLabelHidden value={secim} onChange={setSecim}>
        <RadioListItem value="birlestir" label="Hesapla birleştir" description="Bu cihazı da sen kullanıyorsan" />
        <RadioListItem value="ayri" label="Ayrı profil olarak ekle" description="Bu cihazı başkası kullanıyorsa kayıtlar karışmaz" />
      </RadioList>
      {children}
      <Dugme label="Devam" variant="primary" isLoading={suruyor} onClick={() => onSec(secim === 'ayri')} />
    </Adim>
  );
}

/** Öteki cihaz katıldıktan sonrası: sayı karşılaştırma, gerekirse birleştirme sorusu, bağlanma. */
export function Eslesme({baglanti: {katilan, hata, yenile}, onBack, onDone}: {baglanti: Baglanti; onBack: () => void; onDone?: () => void}) {
  const [soru, setSoru] = useState(false);
  const islem = useIslem();
  const sorun = hata ?? islem.hata;
  const bagla = (ayri: boolean) => void islem.calistir(async () => {
    await katilan!.onayla(ayri);
    onDone?.();
  });
  if (sorun != null) return (
    <Adim baslik="Bağlanamadı" onBack={onBack}>
      <Banner role="alert" status="error" title={hataMetni(sorun)} />
      <Dugme label="Yeni kod al" variant="primary" onClick={yenile} />
    </Adim>
  );
  if (!katilan) return null;
  const bekle = islem.suruyor && <Text color="secondary" role="status">Öteki cihazda da onayla.</Text>;
  if (soru) return <YerelSoru onSec={bagla} onBack={onBack} suruyor={islem.suruyor}>{bekle}</YerelSoru>;
  return (
    <Adim baslik="İki ekranda da aynı sayı mı?" aciklama="Farklıysa vazgeç: araya başka bir cihaz girmiş olabilir." onBack={onBack}>
      <Sayi>{sayiMetni(katilan.sayi)}</Sayi>
      {bekle}
      <Dugme label="Sayılar aynı" variant="primary" isLoading={islem.suruyor} onClick={() => (yerelVeriVar() ? setSoru(true) : bagla(false))} />
    </Adim>
  );
}

/** Bulutun altındaki kod; öteki cihaz katılınca yerini karşılaştırılacak sayıya bırakır. */
export function BulutKodu({baglanti: {oda, katilan}}: {baglanti: Baglanti}) {
  return (
    <Center className={styles.kod} role="group" aria-label="Bu cihazın kodu" aria-hidden={!oda || !!katilan || undefined}>
      {oda && !katilan && <Sayi>{oda.kod}</Sayi>}
    </Center>
  );
}

/* ------------------------------------------------------ kurtarma kodu */

/** Cihazda kayıt varsa önce onlara ne olacağını sorar. */
export function Kurtar({onBack, onDone}: {onBack: () => void; onDone: () => void}) {
  const [ayri, setAyri] = useState<boolean | undefined>(() => (yerelVeriVar() ? undefined : false));
  return ayri === undefined
    ? <YerelSoru onSec={setAyri} onBack={onBack} />
    : <KurtarmaYaz ayri={ayri} onBack={onBack} onDone={onDone} />;
}

function KurtarmaYaz({ayri, onBack, onDone}: {ayri: boolean; onBack: () => void; onDone: () => void}) {
  const [kod, setKod] = useState('');
  const [yanlis, setYanlis] = useState(false);
  const {suruyor, calistir, hataKutusu} = useIslem();
  const iptal = useIptal();
  const buyuk = useContext(Buyuk);
  const [telefondan, setTelefondan] = useState(false);
  useEffect(() => blockPhoneInput(() => setTelefondan(true)), []);
  const gonder = () => void calistir(async () => {
    if (await kurtar(kod, ayri, iptal.simdiki.signal)) onDone();
    else setYanlis(true);
  });
  return (
    <Adim baslik="Kurtarma kodunu yaz" aciklama="Hesabı açarken not aldığın 28 karakterlik kod." onBack={onBack}>
      <TextInput
        label="Kurtarma kodu"
        size={buyuk ? 'lg' : 'md'}
        value={kod}
        onChange={yeni => {
          setKod(yeni.toLocaleUpperCase('en'));
          setYanlis(false);
        }}
        onEnter={gonder}
        placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
        status={yanlis ? {type: 'error', message: 'Bu kodla bir hesap bulunamadı. Harfleri tek tek karşılaştır.'} : undefined}
        autoComplete="off"
        autoCapitalize="characters"
        hasAutoCorrect={false}
        hasSpellCheck={false}
        width="100%"
      />
      {telefondan && <Banner status="warning" title="Kurtarma kodunu telefon kumandasından yazma" description="Telefon kumandası şifresiz bağlanır, aynı ağdaki biri kodu görebilir. Bu cihazda yaz." />}
      {hataKutusu}
      <Dugme label="Hesaba gir" variant="primary" isLoading={suruyor} isDisabled={!kod.trim()} onClick={gonder} />
    </Adim>
  );
}

export function KurtarmaKodu({kod, onDone, onSonra}: {kod: string; onDone?: () => void; onSonra: () => void}) {
  const [kopyalandi, setKopyalandi] = useState(false);
  return (
    <Adim
      baslik="Kurtarma kodunu yaz ve sakla"
      aciklama="Bütün cihazlarını kaybedersen hesabına yalnız bu kodla girersin. Gören herkes de girebilir, kimseye gönderme.">
      <Text type="large" weight="bold" hasTabularNumbers textWrap="balance" className={styles.kurtarma}>{kod}</Text>
      <Dugmeler>
        <Dugme label="Yazdım" variant="primary" onClick={() => void koduYazdim().then(onDone)} />
        <Dugme
          label={kopyalandi ? 'Kopyalandı' : 'Kopyala'}
          onClick={() => void navigator.clipboard?.writeText(kod).then(() => setKopyalandi(true), () => undefined)}
        />
        <Dugme label="Sonra" variant="ghost" onClick={onSonra} />
      </Dugmeler>
      <Text type="supporting" color="secondary">“Yazdım” dersen bir daha gösterilmez. “Sonra” dersen Ayarlar{'\u00a0>\u00a0'}Hesap’ta bekler.</Text>
    </Adim>
  );
}
