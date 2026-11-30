import {useEffect, useRef, useState} from 'react';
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

import {errorText} from './api';
import {applyPacket, saveBackupFile, transferApi} from './transfer';

type TransferTab = 'receive' | 'send' | 'file';

/**
 * Moves lists, watch history, followed series and favourite channels to
 * another device on the same Wi-Fi: the receiving device shows a code, the
 * sending one types it.
 */
export function TransferDialog({onClose, defaultTab = 'receive'}: {onClose: () => void; defaultTab?: TransferTab}) {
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
        poll = window.setInterval(() => {
          void transferApi.receivePoll().then(raw => {
            if (!alive || !raw) return;
            window.clearInterval(poll);
            try {
              setReceived(applyPacket(raw));
            } catch (err) {
              setError(errorText(err));
            }
          });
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
    setIsBusy(true);
    setError(null);
    try {
      await transferApi.send(code);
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
      body = (
        <Card padding={5}>
          <VStack gap={3} hAlign="center">
            <Text type="supporting" color="secondary">
              Diğer cihazda “Başka cihaza gönder”i açıp bu kodu yaz
            </Text>
            <Heading level={1} type="display-3">
              {receive.code}
            </Heading>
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
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={520}>
      <Layout
        header={<DialogHeader title="Cihazlar arası taşı" onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent>
            <VStack gap={5}>
              <Text color="secondary">
                Listeler, izleme geçmişi, takip edilen diziler ve favori kanallar başka bir cihaza (telefon, TV,
                bilgisayar) taşınır: aynı Wi-Fi ağında kodla ya da bir yedek dosyasıyla. Alan cihazdaki veriler silinmez, birleştirilir.
              </Text>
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
              {tab === 'receive' && !received && (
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
