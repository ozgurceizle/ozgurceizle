/** Hesabı açık cihazda yeni cihaz ekleme: telefonda doğrudan kamera, yedeği 8 haneli kodu yazmak. */
import {useEffect, useRef, useState} from 'react';
import {X} from '@phosphor-icons/react';
import {Banner} from '@astryxdesign/core/Banner';
import {Button} from '@astryxdesign/core/Button';
import {Dialog} from '@astryxdesign/core/Dialog';
import {Icon} from '@astryxdesign/core/Icon';
import {IconButton} from '@astryxdesign/core/IconButton';
import {VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {TextInput} from '@astryxdesign/core/TextInput';

import type {BulutOkuyucu} from './bulut';
import {cihazEkle, esitle, hataMetni} from './esitle/esitleme';
import {sayiMetni} from './esitle/kod';
import {Adim, Dugmeler, Sayi, useIptal, useIslem} from './HesapAkisi';
import {kameraAc, KameraHatasi} from './kamera';
import styles from './hesap.module.css';

const telefonda = () => /Android|iPhone|iPad/i.test(navigator.userAgent) && document.documentElement.dataset.tv === undefined;
/** Mac uygulamasında kamera izni kapalıdır, TV'de kamera yoktur. */
const kameraOlur = () => !!navigator.mediaDevices?.getUserMedia && document.documentElement.dataset.tv === undefined
  && !/Macintosh/.test(navigator.userAgent);

const ADI_GELIR = 5_000;

const KAMERA_NOTU: Record<KameraHatasi['kod'], string> = {
  izin: 'Kamera izni kapalı. Kodu yaz ya da cihazın ayarlarından izin ver.',
  yok: 'Bu cihazda kamera bulunamadı. Kodu yaz.',
  mesgul: 'Kamera açılamadı, başka bir uygulama kullanıyor olabilir. Kodu yaz.',
  iptal: '',
};

export function CihazEkle({onDone}: {onDone: () => void}) {
  const [kamerada, setKamerada] = useState(() => telefonda() && kameraOlur());
  const [not, setNot] = useState('');
  const [kod, setKod] = useState('');
  const [katilan, setKatilan] = useState<{sayi: string; onayla(): Promise<void>}>();
  const iptal = useIptal();
  const {suruyor, calistir, hata, hataKutusu} = useIslem();
  const gonder = (gelen: string | Uint8Array) => void calistir(async () => setKatilan(await cihazEkle(gelen, iptal.simdiki.signal)));

  if (katilan) return (
    <Adim
      baslik="İki ekranda da aynı sayı mı?"
      aciklama="Farklıysa vazgeç: araya başka bir cihaz girmiş olabilir. Eklenen cihaz bütün kayıtlarını görür."
      onBack={onDone}>
      <Sayi>{sayiMetni(katilan.sayi)}</Sayi>
      {hataKutusu}
      <Button label="Sayılar aynı, cihazı ekle" variant="primary" isLoading={suruyor} onClick={() => void calistir(async () => {
        await katilan.onayla();
        // Yeni cihaz adını ilk eşitlemesinde yazar; listede "Yeni cihaz" diye kalmasın.
        setTimeout(() => void esitle(), ADI_GELIR);
        onDone();
      })} />
    </Adim>
  );
  if (kamerada) return (
    <KameraEkrani
      hata={hata}
      onOku={gonder}
      onClose={onDone}
      onElle={neden => {
        setNot(neden ? KAMERA_NOTU[neden.kod] : '');
        setKamerada(false);
      }}
    />
  );
  return (
    <Adim
      baslik="Cihaz ekle"
      aciklama={'Eklenecek cihazda Ayarlar\u00a0> Hesap\u00a0> Hesabıma bağlan’ı seç, ekrandaki kodu buraya yaz. Yalnız yanındaki cihazı ekle: eklenen cihaz bütün kayıtlarını görür.'}
      onBack={onDone}>
      {not && <Banner status="info" title={not} />}
      <TextInput
        label="8 karakterlik kod"
        value={kod}
        onChange={yeni => setKod(yeni.toLocaleUpperCase('en'))}
        onEnter={() => gonder(kod)}
        placeholder="XXXX-XXXX"
        autoComplete="off"
        autoCapitalize="characters"
        hasAutoCorrect={false}
        hasSpellCheck={false}
        hasAutoFocus
      />
      {/* Kameranın hatası boş alanın altında kalmasın. */}
      {kod && hataKutusu}
      <Dugmeler>
        <Button label="Devam" variant="primary" isLoading={suruyor} isDisabled={!kod.trim()} onClick={() => gonder(kod)} />
        {kameraOlur() && <Button label="Kamerayla okut" isDisabled={suruyor} onClick={() => setKamerada(true)} />}
      </Dugmeler>
    </Adim>
  );
}

/** Logodaki gibi yanları çentikli bilet; buluta yer kalsın diye kareye yakın. */
const BILET = 'M30 0H270Q300 0 300 30V124A36 36 0 0 0 300 196V290Q300 320 270 320H30Q0 320 0 290V196A36 36 0 0 0 0 124V30Q0 0 30 0Z';
/** Logodaki iki eğik çizgi. */
const CIZGILER = 'M138 120L102 200M198 120L162 200';
/** Bu kadar süre okunmadıysa yol gösterilir. */
const YARDIM_SURESI = 8_000;

function KameraEkrani({hata, onOku, onClose, onElle}: {
  hata: unknown; onOku: (veri: Uint8Array) => void; onClose: () => void; onElle: (neden?: KameraHatasi) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const cerceve = useRef<SVGSVGElement>(null);
  const [okundu, setOkundu] = useState(false);
  const [acildi, setAcildi] = useState(false);
  const [ayna, setAyna] = useState(false);
  const [yardim, setYardim] = useState(false);
  const geri = useRef({onOku, onElle});
  geri.current = {onOku, onElle};

  useEffect(() => {
    if (okundu) return;
    const iptal = new AbortController();
    let okuyucu: BulutOkuyucu | undefined;
    const vazgec = (neden: unknown) => {
      if (iptal.signal.aborted) return;
      geri.current.onElle(neden instanceof KameraHatasi ? neden : new KameraHatasi('mesgul'));
    };
    const ilerle = (kilit: number) => cerceve.current?.style.setProperty('--kilit', kilit.toFixed(3));
    void import('./bulut').then(m => {
      okuyucu = new m.BulutOkuyucu();
    }).catch(vazgec);
    kameraAc(video.current!, {
      iptal: iptal.signal,
      kapandi: vazgec,
      kare(gri, en, boy, an) {
        if (!okuyucu || iptal.signal.aborted) return;
        const veri = okuyucu.kare(gri, en, boy, an);
        ilerle(okuyucu.kilit);
        if (!veri) return;
        ilerle(1);
        iptal.abort();
        navigator.vibrate?.(30);
        setOkundu(true);
        geri.current.onOku(veri);
      },
    }).then(() => {
      const yon = (video.current?.srcObject as MediaStream | null)?.getVideoTracks()[0]?.getSettings().facingMode;
      // Kullanıcıya bakan kamerada ayna görüntüsüyle hizalamak kolaydır; okuyucu asıl görüntüyü alır.
      setAyna(yon === 'user' || (!yon && !telefonda()));
      setAcildi(true);
    }, vazgec);
    const sayac = setTimeout(() => setYardim(true), YARDIM_SURESI);
    return () => {
      clearTimeout(sayac);
      iptal.abort();
      ilerle(0);
    };
  }, [okundu]);

  const sorun = okundu && hata != null;
  return (
    <Dialog isOpen variant="fullscreen" padding={0} aria-label="Kamerayla cihaz ekle" onOpenChange={acik => !acik && onClose()}>
      <VStack className={styles.kamera} data-okundu={(okundu && !sorun) || undefined}>
        <VStack className={styles.vizor}>
          <video ref={video} muted playsInline aria-hidden="true" data-acik={(acildi && !okundu) || undefined} data-ayna={ayna || undefined} />
          <svg ref={cerceve} viewBox="0 0 300 320" aria-hidden="true">
            <path className={styles.karartma} fillRule="evenodd" d={`M-3000-3000H3000V3000H-3000Z${BILET}`} />
            <path className={styles.dolgu} d={BILET} />
            <path className={styles.cizgiler} d={CIZGILER} />
            <path className={styles.kenar} d={BILET} />
            <path className={styles.kilit} d={BILET} pathLength={1} />
          </svg>
        </VStack>
        <IconButton label="Kapat" variant="ghost" size="lg" icon={<Icon icon={X} />} className={styles.kapat} onClick={onClose} />
        <VStack gap={4} hAlign="center" className={styles.kameraAlt}>
          <VStack gap={1} hAlign="center" role="status">
            <Heading level={2} justify="center">{sorun ? 'Bağlanamadı' : okundu ? 'Bağlanıyor…' : 'Bulutu çerçeveye al'}</Heading>
            <Text color="secondary" justify="center" textWrap="balance">
              {sorun ? hataMetni(hata)
                : okundu ? 'Birazdan iki ekranda da aynı sayı çıkacak.'
                  : yardim ? 'Bulut görünmüyorsa o cihazda Ayarlar\u00a0> Hesap\u00a0> Hesabıma bağlan’ı aç.'
                    : 'Eklemek istediğin cihazın ekranında dönüyor.'}
            </Text>
          </VStack>
          {sorun && <Button label="Yeniden okut" variant="primary" size="lg" onClick={() => setOkundu(false)} />}
          {(!okundu || sorun) && <Button label="Kodu elle yaz" variant={sorun ? 'ghost' : 'secondary'} size="lg" onClick={() => onElle()} />}
        </VStack>
      </VStack>
    </Dialog>
  );
}
