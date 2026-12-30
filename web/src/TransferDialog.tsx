import {useEffect, useMemo, useRef, useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Center} from '@astryxdesign/core/Center';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {TabList, Tab} from '@astryxdesign/core/TabList';
import {Banner} from '@astryxdesign/core/Banner';
import {Spinner} from '@astryxdesign/core/Spinner';
import {Card} from '@astryxdesign/core/Card';
import {useMediaQuery} from '@astryxdesign/core/hooks';

import {errorText} from './api';
import {useT} from './i18n';
import {qrPath} from './qr';
import {applyPacket, saveBackupFile, transferApi} from './transfer';

type TransferTab = 'receive' | 'send' | 'file';

const TRANSFER_PORT_BASE = 47100;

/** Builds the local LAN transfer URL from the pairing code + device IP. */
function buildTransferUrl(receive: {code: string; address: string}): string {
  const parts = receive.code.split('-');
  if (parts.length === 3) {
    const slot = Number(parts[1]);
    const pin = parts[2];
    if (Number.isInteger(slot) && slot >= 0 && slot < 100 && pin) {
      return `http://${receive.address}:${TRANSFER_PORT_BASE + slot}/t/${pin}`;
    }
  }
  return `ozgurceizle://transfer?code=${encodeURIComponent(receive.code)}&addr=${encodeURIComponent(receive.address)}`;
}

export function QrCodeSvg({value, label, size: side = 176}: {value: string; label: string; size?: number}) {
  const {path, size} = useMemo(() => qrPath(value), [value]);

  if (!size) return null;
  return (
    <div
      style={{
        // Beyaz zemin bilerek sabit: karanlık temada da karekod okunabilsin.
        background: '#ffffff',
        padding: 'var(--spacing-2)',
        borderRadius: 'var(--radius-container, 12px)',
        display: 'inline-flex',
        lineHeight: 0,
      }}>
      <svg
        viewBox={`0 0 ${size} ${size}`}
        width={side}
        height={side}
        role="img"
        aria-label={label}
        shapeRendering="crispEdges">
        <rect width={size} height={size} fill="#ffffff" />
        <path d={path} fill="#000000" />
      </svg>
    </div>
  );
}

/**
 * Moves lists, watch history, followed series and favourite channels to
 * another device on the same Wi-Fi: the receiving device shows a code, the
 * sending one types it.
 */
export function TransferDialog({onClose, defaultTab = 'receive'}: {onClose: () => void; defaultTab?: TransferTab}) {
  const t = useT();
  // Alçak ekran (TV, yatay telefon): pencere sığmaz ve kumandayla kaydırılamaz. Kod kesilmesin
  // diye karekod ile kod yan yana dizilir, açıklama yazıları gizlenir.
  // Genişlik koşulu: dar dikey telefon (320×568) da alçaktır ama yan yana dizilim oraya sığmaz.
  const isShort = useMediaQuery('(max-height: 640px) and (min-width: 600px)', false);
  const [tab, setTab] = useState<TransferTab>(defaultTab);
  const [receive, setReceive] = useState<{code: string; address: string} | null>(null);
  const [received, setReceived] = useState<{titles: number; lists: number} | null>(null);
  const [code, setCode] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // Receiving: open the endpoint, show the code, wait for the packet.
  useEffect(() => {
    if (tab !== 'receive' || received) return undefined;
    let alive = true;
    let poll: number | undefined;
    setError(null);
    setReceive(null);
    transferApi
      .receiveStart()
      .then(info => {
        if (!alive) return;
        setReceive(info);
        // Yavaş bir yoklama sürerken yenisi başlamasın (istekler üst üste binip paket iki kez işlenmesin).
        let inFlight = false;
        poll = window.setInterval(() => {
          if (inFlight) return;
          inFlight = true;
          void transferApi
            .receivePoll()
            .finally(() => {
              inFlight = false;
            })
            .then(raw => {
              if (!alive || !raw) return;
              alive = false;
              window.clearInterval(poll);
              try {
                setReceived(applyPacket(raw));
              } catch (err) {
                setError(errorText(err));
              }
            })
            // Tek bir yoklama hatası (ağ kopması) aktarımı bozmasın: sonraki turda yeniden denenir.
            .catch(() => undefined);
        }, 1500);
      })
      .catch(err => {
        if (alive) setError(errorText(err));
      });
    return () => {
      alive = false;
      window.clearInterval(poll);
      void transferApi.receiveStop().catch(() => {});
    };
  }, [tab, received]);

  const send = async () => {
    const trimmed = code.trim();
    if (!trimmed || isBusy) return;
    setIsBusy(true);
    setError(null);
    try {
      await transferApi.send(trimmed);
      setSent(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setIsBusy(false);
    }
  };

  const saveFile = async () => {
    setIsBusy(true);
    setError(null);
    try {
      setSavedPath(await saveBackupFile());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setIsBusy(false);
    }
  };

  const loadFile = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    file
      .text()
      .then(raw => setReceived(applyPacket(raw)))
      .catch(err => setError(errorText(err)));
  };

  let body;
  if (tab === 'file') {
    body = received ? (
      <Banner
        status="success"
        title="Yedek yüklendi"
        description={`${received.titles} izleme kaydı ve ${received.lists} liste geldi. Görmek için uygulama yenilenecek.`}
        collapsible={false}
      />
    ) : (
      <VStack gap={4}>
        <Card padding={4}>
          <VStack gap={2}>
            <Text weight="semibold">Yedeği dosyaya kaydet</Text>
            <Text type="supporting" color="secondary">
              İndirilenler klasörüne bir .json dosyası yazılır. Başka bir cihaza kopyalayıp oradan yükleyebilirsin.
            </Text>
            <HStack>
              <Button label="Kaydet" variant="secondary" isLoading={isBusy} onClick={() => void saveFile()} />
            </HStack>
            {savedPath && (
              <Text type="supporting" color="secondary">
                {`Kaydedildi: ${savedPath}`}
              </Text>
            )}
          </VStack>
        </Card>
        <Card padding={4}>
          <VStack gap={2}>
            <Text weight="semibold">Yedekten yükle</Text>
            <Text type="supporting" color="secondary">
              Daha önce kaydedilen dosyayı seç. Buradaki veriler silinmez, birleştirilir.
            </Text>
            <HStack>
              <Button label="Dosya seç" variant="secondary" onClick={() => fileInput.current?.click()} />
            </HStack>
          </VStack>
        </Card>
      </VStack>
    );
  } else if (tab === 'receive') {
    if (received) {
      body = (
        <Banner
          status="success"
          title="Aktarım tamam"
          description={`${received.titles} izleme kaydı ve ${received.lists} liste geldi. Görmek için uygulama yenilenecek.`}
          collapsible={false}
        />
      );
    } else if (receive) {
      const url = buildTransferUrl(receive);
      body = isShort ? (
        <Card padding={4}>
          <HStack gap={5} vAlign="center">
            <QrCodeSvg value={url} size={148} label={`${t('transfer.qrLabel')}: ${receive.code}`} />
            <VStack gap={2}>
              <Text type="supporting" color="secondary">
                {t('transfer.scanQr')}
              </Text>
              <Heading level={1} type="display-3">
                {receive.code}
              </Heading>
              <Text type="supporting" color="secondary">
                {url}
              </Text>
              <HStack gap={2} vAlign="center">
                <Spinner size="sm" />
                <Text type="supporting" color="secondary">
                  {`Bekleniyor… (bu cihaz: ${receive.address}, kod 10 dakika geçerli)`}
                </Text>
              </HStack>
            </VStack>
          </HStack>
        </Card>
      ) : (
        <Card padding={5}>
          <VStack gap={3} hAlign="center">
            <Text type="supporting" color="secondary">
              {t('transfer.scanQr')}
            </Text>
            <QrCodeSvg value={url} label={`${t('transfer.qrLabel')}: ${receive.code}`} />
            <Heading level={1} type="display-3">
              {receive.code}
            </Heading>
            <Text type="supporting" color="secondary">
              {url}
            </Text>
            <HStack gap={2} vAlign="center">
              <Spinner size="sm" />
              <Text type="supporting" color="secondary">
                {`Bekleniyor… (bu cihaz: ${receive.address}, kod 10 dakika geçerli)`}
              </Text>
            </HStack>
          </VStack>
        </Card>
      );
    } else if (!error) {
      body = (
        <Center padding={6}>
          <Spinner size="lg" label="Kod hazırlanıyor" />
        </Center>
      );
    }
  } else {
    body = sent ? (
      <Banner status="success" title="Gönderildi" description="Diğer cihazda aktarımın tamamlandığı yazmalı." collapsible={false} />
    ) : (
      <TextInput
        label="Diğer cihazda görünen kod"
        placeholder="Örn. 23-07-4821"
        value={code}
        onChange={setCode}
        onEnter={() => void send()}
      />
    );
  }

  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={isShort ? 640 : 520}>
      <Layout
        header={<DialogHeader title="Cihazlar arası taşı" onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent>
            <VStack gap={isShort ? 3 : 5}>
              {!isShort && (
                <Text color="secondary">
                  Listeler, izleme geçmişi, takip edilen diziler ve favori kanallar başka bir cihaza (telefon, TV,
                  bilgisayar) taşınır: aynı Wi-Fi ağında kodla ya da bir yedek dosyasıyla. Alan cihazdaki veriler silinmez, birleştirilir.
                </Text>
              )}
              <TabList value={tab} onChange={v => setTab(v as TransferTab)} hasDivider>
                <Tab value="receive" label="Bu cihaza al" />
                <Tab value="send" label="Başka cihaza gönder" />
                <Tab value="file" label="Dosya" />
              </TabList>
              {body}
              <input
                ref={fileInput}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={e => {
                  loadFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              {error && <Banner status="error" title="Olmadı" description={error} collapsible={false} />}
              {tab === 'receive' && !received && !isShort && (
                <Text type="supporting" color="secondary">
                  Bilgisayarda Windows güvenlik duvarı izin sorabilir; “Özel ağlar” için izin vermen yeterli.
                </Text>
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              {received ? (
                <Button label="Yenile ve göster" variant="primary" onClick={() => window.location.reload()} />
              ) : tab === 'send' && !sent ? (
                <>
                  <Button label="Vazgeç" variant="secondary" onClick={onClose} />
                  <Button
                    label="Gönder"
                    variant="primary"
                    isLoading={isBusy}
                    isDisabled={!code.trim()}
                    onClick={() => void send()}
                  />
                </>
              ) : (
                <Button label="Kapat" variant="secondary" onClick={onClose} />
              )}
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
