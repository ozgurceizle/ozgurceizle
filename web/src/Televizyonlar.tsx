import {useEffect, useRef, useState} from 'react';
import {DeviceMobile, DeviceTablet, GameController, Globe, Laptop, Television} from '@phosphor-icons/react';
import type {Icon as PhosphorIcon} from '@phosphor-icons/react';
import {AlertDialog} from '@astryxdesign/core/AlertDialog';
import {Banner} from '@astryxdesign/core/Banner';
import {Button} from '@astryxdesign/core/Button';
import {Icon} from '@astryxdesign/core/Icon';
import {List, ListItem} from '@astryxdesign/core/List';
import {Spinner} from '@astryxdesign/core/Spinner';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Switch} from '@astryxdesign/core/Switch';
import {Heading, Text} from '@astryxdesign/core/Text';
import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';

import {errorText} from './api';
import {QrCodeSvg} from './TransferDialog';
import {isAndroid} from './tv';

/** Köprü yeni cihazı yalnız bu ekran açıkken kabul eder; ekran bunu düzenli yineler (en çok 90 sn geçerli). */
const EKRAN_MS = 25_000;

interface BagliTv {
  id: string;
  ad: string;
  eklendi: number;
  sonGorulme: number;
}

/** Ev köprüsünün durumu; sözleşme: docs/ev-koprusu.md. */
interface KopruDurumu {
  acik: boolean;
  calisiyor: boolean;
  adres: string | null;
  kod: {kod: string; ad: string; kalanSn: number} | null;
  tvler: BagliTv[];
  hata: string | null;
}

/** Adları köprü verir (src-tauri/src/kopru.rs, `cihaz_adi`). */
function cihazSimgesi(ad: string): PhosphorIcon {
  if (/^(iPhone|Android telefon)$/.test(ad)) return DeviceMobile;
  if (/^(iPad|Android cihaz|Amazon cihazı)$/.test(ad)) return DeviceTablet;
  if (/^(Xbox|PlayStation|Nintendo)$/.test(ad)) return GameController;
  if (/bilgisayar$|^(Mac|Chromebook)$/.test(ad)) return Laptop;
  return /TV$|^(Televizyon|Akıllı ekran)$/.test(ad) ? Television : Globe;
}

function sonBaglanti(an: number): string {
  const gun = new Date(an);
  const saat = gun.toLocaleTimeString('tr-TR', {hour: '2-digit', minute: '2-digit'});
  return gun.toDateString() === new Date().toDateString()
    ? `Son bağlantı: bugün ${saat}`
    : `Son bağlantı: ${gun.toLocaleDateString('tr-TR', {day: 'numeric', month: 'long', year: 'numeric'})}`;
}

/** Ayarlar > Televizyonlar: evdeki öbür cihazlar (TV, iPhone, iPad, konsol, tarayıcı) içerikleri bu cihazdan alır. */
export function Televizyonlar() {
  const [durum, setDurum] = useState<KopruDurumu>();
  const [hata, setHata] = useState<string | null>(null);
  const [suruyor, setSuruyor] = useState(false);
  const [silinen, setSilinen] = useState<BagliTv>();
  /** Kodun biteceği an: süre dolunca olay gelmez, ekran kendisi kapatır. */
  const [kodBitis, setKodBitis] = useState(0);
  const [simdi, setSimdi] = useState(Date.now);
  const sira = useRef(0);

  /** Geç gelen eski yanıt yenisinin üstüne yazmaz. */
  const yenile = async () => {
    const no = ++sira.current;
    try {
      const yeni = await invoke<KopruDurumu>('kopru_durum');
      if (no !== sira.current) return;
      const an = Date.now();
      setSimdi(an);
      setKodBitis(yeni.kod ? an + yeni.kod.kalanSn * 1000 : 0);
      setDurum(yeni);
    } catch (e) {
      if (no === sira.current) setHata(errorText(e));
    }
  };

  useEffect(() => {
    let birak: (() => void) | undefined;
    let bitti = false;
    // Önce dinle, sonra oku: arada gelen kod kaçmasın.
    void listen('kopru-degisti', () => void yenile())
      .then(fn => (bitti ? fn() : (birak = fn)), () => undefined)
      .then(() => (bitti ? undefined : yenile()));
    return () => {
      bitti = true;
      sira.current++;
      birak?.();
    };
  }, []);

  useEffect(() => {
    const bildir = (acik: boolean) => void invoke('kopru_ekran', {acik}).catch(() => undefined);
    bildir(true);
    const saat = window.setInterval(bildir, EKRAN_MS, true);
    return () => {
      window.clearInterval(saat);
      bildir(false);
    };
  }, []);

  const kalan = Math.max(0, Math.ceil((kodBitis - simdi) / 1000));
  const kod = kalan > 0 ? durum?.kod : null;
  const kodVar = !!kod;
  useEffect(() => {
    if (!kodVar) return undefined;
    const saat = window.setInterval(() => setSimdi(Date.now()), 1000);
    return () => window.clearInterval(saat);
  }, [kodVar]);

  const calistir = async (komut: string, veri?: Record<string, unknown>) => {
    if (suruyor) return;
    setSuruyor(true);
    setHata(null);
    try {
      await invoke(komut, veri);
    } catch (e) {
      setHata(errorText(e));
    }
    await yenile();
    setSuruyor(false);
  };

  const sorun = hata ?? durum?.hata;
  const tekrar = () => void (durum?.acik && !durum.calisiyor ? calistir('kopru_ayarla', {acik: true}) : (setHata(null), yenile()));
  const sorunKutusu = sorun && (
    <Banner role="alert" status="error" title={sorun} endContent={<Button label="Tekrar dene" size="sm" isLoading={suruyor} onClick={tekrar} />} />
  );
  if (!durum) return sorunKutusu || <Spinner label="Televizyonlar açılıyor" />;

  return (
    <VStack gap={6}>
      <VStack gap={3}>
        <Heading level={3}>Televizyonlar ve öbür cihazlar</Heading>
        <Switch
          label="Evdeki cihazlara izin ver"
          description="Televizyon, iPhone, iPad, oyun konsolu ya da başka bir bilgisayar film ve dizileri bu cihazdan alır. Hepsi aynı ağda olmalı."
          value={durum.acik}
          isLoading={suruyor}
          onChange={acik => void calistir('kopru_ayarla', {acik})}
        />
        {durum.acik && (
          <Text color="secondary">
            {isAndroid
              ? 'Onlarda izlerken uygulama bu cihazın ekranında açık kalmalı.'
              : 'Onlarda izlerken bu bilgisayar ve uygulama açık kalmalı.'}
          </Text>
        )}
        {sorunKutusu}
      </VStack>

      {kod && (
        <VStack gap={3} hAlign="start">
          <VStack gap={1} role="status">
            <Heading level={4}>{kod.ad} bağlanmak istiyor</Heading>
            <Text>Bu kodu o cihaza yaz:</Text>
            <Text type="display-3" hasTabularNumbers>{kod.kod.replace(/^(\d{3})(\d{3})$/, '$1\u00a0$2')}</Text>
          </VStack>
          <HStack gap={3} vAlign="center" wrap="wrap">
            <Button label="İptal et" variant="secondary" size="sm" isDisabled={suruyor} onClick={() => void calistir('kopru_kod_iptal')} />
            <Text type="supporting" color="secondary" hasTabularNumbers>
              {`${Math.floor(kalan / 60)}:${String(kalan % 60).padStart(2, '0')} kaldı`}
            </Text>
          </HStack>
        </VStack>
      )}

      {durum.calisiyor && durum.adres && (
        <VStack gap={3}>
          <Heading level={3}>Yeni cihaz bağla</Heading>
          <HStack gap={4} vAlign="center" wrap="wrap">
            <QrCodeSvg value={`http://${durum.adres}`} size={148} label="Bu cihazın adresini açan karekod" />
            <StackItem size="fill">
              <VStack gap={2}>
                <Text color="secondary">Telefonun kamerasıyla karekodu okut ya da tarayıcıya bu adresi yaz:</Text>
                <Text type="large" size="xl" weight="bold" hasTabularNumbers wordBreak="break-all" display="block">http://{durum.adres}</Text>
                <Text color="secondary">Açılan sayfada “Kod iste”ye bas. Kod bu ekranda görünür.</Text>
              </VStack>
            </StackItem>
          </HStack>
          <Text type="supporting" color="secondary">
            Samsung ve LG televizyondaki Özgürce İzle uygulaması bu cihazı kendi bulur; bulamazsa oraya {durum.adres.split(':')[0]} yaz.
          </Text>
        </VStack>
      )}

      {(durum.calisiyor || durum.tvler.length > 0) && (
        <VStack gap={2}>
          <Heading level={3}>Bağlı cihazlar</Heading>
          {durum.tvler.length > 0 ? (
            <List hasDividers>
              {durum.tvler.map(tv => (
                <ListItem
                  key={tv.id}
                  label={tv.ad}
                  description={sonBaglanti(tv.sonGorulme)}
                  startContent={<Icon icon={cihazSimgesi(tv.ad)} />}
                  endContent={
                    <Button label="Kaldır" aria-label={`${tv.ad} bağlantısını kaldır`} variant="ghost" size="sm" isDisabled={suruyor} onClick={() => setSilinen(tv)} />
                  }
                />
              ))}
            </List>
          ) : (
            <Text color="secondary">Henüz bağlı cihaz yok.</Text>
          )}
        </VStack>
      )}

      {silinen && (
        <AlertDialog
          isOpen
          onOpenChange={acik => !acik && !suruyor && setSilinen(undefined)}
          title={`${silinen.ad} kaldırılsın mı?`}
          description="O cihazda oynayan video durur. Yeniden bağlamak için yeni kod gerekir."
          actionLabel="Kaldır"
          cancelLabel="Vazgeç"
          isActionLoading={suruyor}
          onAction={() => void calistir('kopru_tv_kaldir', {id: silinen.id}).then(() => setSilinen(undefined))}
        />
      )}
    </VStack>
  );
}
