import {useEffect, useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {Banner} from '@astryxdesign/core/Banner';
import {Spinner} from '@astryxdesign/core/Spinner';
import {Center} from '@astryxdesign/core/Center';

import {errorText} from './api';
import {remoteStart, remoteStatus} from './remoteControl';
import type {RemoteInfo} from './remoteControl';
import {QrCodeSvg} from './TransferDialog';
import {isTauriRuntime} from './webApi';

/**
 * "Kontrolleri elinde tutmak ister misin?": TV'de uygulama açılınca çıkan
 * karşılama. Yerel ağ kumanda sunucusunu başlatır, telefonun kamerasıyla
 * okutulacak QR kodu (adres + PIN) gösterir. Telefon tarayıcısında açılan
 * sayfa yön tuşları, OK, Geri, oynatma ve arama düğmeleriyle kumanda olur.
 */

const DISMISS_KEY = 'ozgurceizle.phoneRemoteHint.v1';
let shownThisSession = false;

/** Açılış karşılaması gösterilsin mi: oturumda bir kez, "bir daha gösterme" denmediyse. */
export function shouldOfferPhoneRemote(): boolean {
  if (shownThisSession || !isTauriRuntime()) return false;
  try {
    return localStorage.getItem(DISMISS_KEY) !== '1';
  } catch {
    return true;
  }
}

export function PhoneRemoteDialog({onClose}: {onClose: () => void}) {
  const [info, setInfo] = useState<RemoteInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    shownThisSession = true;
    let cancelled = false;
    setError(null);
    // Sunucu açıksa aynı adres ve PIN kullanılır; telefon yeniden okutmadan bağlı kalır.
    void remoteStatus()
      .then(status => (status.running ? status : remoteStart()))
      .then(started => !cancelled && setInfo(started))
      .catch(err => !cancelled && setError(errorText(err)));
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const neverAgain = () => {
    try {
      localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      // Depolama kapalı.
    }
    onClose();
  };

  return (
    <Dialog isOpen width={720} maxHeight="90dvh" onOpenChange={open => !open && onClose()}>
      <Layout
        header={<DialogHeader title="Kontrolleri elinde tutmak ister misin?" onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent>
            {error ? (
              <Banner
                status="warning"
                title="Telefon kumandası başlatılamadı"
                description={`${error}. Bu cihaz ile telefonun aynı Wi-Fi ağında olduğundan emin ol; kumandayla kullanmaya devam edebilirsin.`}
                collapsible={false}
              />
            ) : !info ? (
              <Center padding={8}>
                <Spinner size="lg" label="Kumanda hazırlanıyor…" />
              </Center>
            ) : (
              <HStack gap={6} vAlign="center" wrap="wrap">
                <QrCodeSvg value={info.url} size={220} label={`Telefon kumandası: ${info.address}`} />
                <StackItem size="fill">
                  <VStack gap={3}>
                    <Text type="large">
                      Telefonunun kamerasıyla QR kodu okut: telefonun bu ekranın kumandasına dönüşür. Yön tuşları,
                      OK, Geri, fare (dokunmatik yüzey), klavye, oynat / duraklat, ses ve arama telefonundan.
                    </Text>
                    <Text color="secondary">Telefon ve bu cihaz aynı Wi-Fi ağında olmalı.</Text>
                    <VStack gap={1}>
                      <Text type="supporting" color="secondary">
                        Okutamazsan tarayıcıda aç
                      </Text>
                      <Text type="large" weight="semibold" wordBreak="break-all">
                        http://{info.address}
                      </Text>
                    </VStack>
                    <VStack gap={1}>
                      <Text type="supporting" color="secondary">
                        PIN
                      </Text>
                      <Heading level={2}>{info.pin}</Heading>
                    </VStack>
                  </VStack>
                </StackItem>
              </HStack>
            )}
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label="Bir daha gösterme" variant="ghost" size="lg" onClick={neverAgain} />
              {error && <Button label="Tekrar dene" variant="secondary" size="lg" onClick={() => setAttempt(a => a + 1)} />}
              <Button label="Kumandayla devam et" variant="primary" size="lg" onClick={onClose} />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
