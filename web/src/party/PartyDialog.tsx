import {useEffect, useRef, useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {TextArea} from '@astryxdesign/core/TextArea';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Banner} from '@astryxdesign/core/Banner';
import {Token} from '@astryxdesign/core/Token';
import {Spinner} from '@astryxdesign/core/Spinner';
import {Icon} from '@astryxdesign/core/Icon';
import {Card} from '@astryxdesign/core/Card';
import {Copy, LinkSimple, PaperPlaneRight, ShieldCheck, SignOut, UsersThree} from '@phosphor-icons/react';

import {acceptAnswer, createRoom, joinRoom, leaveRoom, sendChat, usePartyState} from './party';

function CodeBox({label, code}: {label: string; code: string}) {
  const [copied, setCopied] = useState(false);
  return (
    <VStack gap={2}>
      <TextArea label={label} value={code} onChange={() => {}} rows={4} isReadOnly />
      <HStack gap={2} vAlign="center">
        <Button
          label={copied ? 'Kopyalandı' : 'Kodu kopyala'}
          variant="primary"
          icon={<Icon icon={Copy} />}
          onClick={() => {
            void navigator.clipboard?.writeText(code).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2000);
            });
          }}
        />
        <Text type="supporting" color="secondary">
          WhatsApp, Telegram ya da istediğin yoldan gönder.
        </Text>
      </HStack>
    </VStack>
  );
}

/**
 * Sunucusuz Birlikte İzle: davet / yanıt kodlarıyla iki cihazı doğrudan
 * (WebRTC) bağlar; bağlandıktan sonra sohbet.
 */
export function PartyDialog({myName, onClose}: {myName: string; onClose: () => void}) {
  const party = usePartyState();
  const [paste, setPaste] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const chatEnd = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    chatEnd.current?.scrollIntoView({block: 'end'});
  }, [party.chat.length]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      setPaste('');
    } finally {
      setBusy(false);
    }
  };

  const connected = party.status === 'connected';
  let body;
  if (connected) {
    body = (
      <VStack gap={4}>
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Token label={`Bağlı: ${party.peerName || 'Arkadaşın'}`} color="green" icon={<Icon icon={UsersThree} />} />
          {party.route && <Token label={party.route} />}
          {party.rttMs !== null && <Token label={`gecikme ${party.rttMs} ms`} />}
          <Token label="uçtan uca şifreli" icon={<Icon icon={ShieldCheck} />} />
        </HStack>
        <Text color="secondary">
          Açtığın film ya da bölüm onda da açılır; oynat, durdur ve sarma iki tarafta birlikte olur.
          Her cihaz videoyu kendi internetinden izler.
        </Text>
        <Card padding={3}>
          <VStack gap={2}>
            {party.chat.map(line =>
              line.from === 'system' ? (
                <Text key={line.id} type="supporting" color="secondary">
                  {line.text}
                </Text>
              ) : (
                <Text key={line.id}>
                  <Text weight="semibold" color={line.from === 'me' ? 'accent' : undefined}>
                    {line.from === 'me' ? 'Sen' : line.name}:
                  </Text>{' '}
                  {line.text}
                </Text>
              ),
            )}
            <span ref={chatEnd} />
          </VStack>
        </Card>
        <HStack gap={2} vAlign="end">
          <StackItem size="fill">
            <TextInput
              label="Mesaj"
              isLabelHidden
              placeholder="Mesaj yaz…"
              value={message}
              onChange={setMessage}
              onEnter={() => {
                sendChat(message);
                setMessage('');
              }}
            />
          </StackItem>
          <Button
            label="Gönder"
            isIconOnly
            icon={<Icon icon={PaperPlaneRight} />}
            isDisabled={!message.trim()}
            onClick={() => {
              sendChat(message);
              setMessage('');
            }}
          />
        </HStack>
      </VStack>
    );
  } else if (party.status === 'preparing') {
    body = <Spinner size="lg" label="Bağlantı bilgisi hazırlanıyor (birkaç saniye)…" />;
  } else if (party.status === 'waiting-answer') {
    body = (
      <VStack gap={4}>
        <Heading level={3}>1. Davet kodunu arkadaşına gönder</Heading>
        <CodeBox label="Davet kodu" code={party.code} />
        <Heading level={3}>2. Arkadaşının gönderdiği yanıt kodunu yapıştır</Heading>
        <TextArea label="Yanıt kodu" value={paste} onChange={setPaste} rows={3} placeholder="OZI1.…" />
        <Button label="Bağlan" variant="primary" icon={<Icon icon={LinkSimple} />} isLoading={busy} isDisabled={!paste.trim()} onClick={() => void run(() => acceptAnswer(paste))} />
      </VStack>
    );
  } else if (party.status === 'waiting-peer') {
    body = (
      <VStack gap={4}>
        <Heading level={3}>Yanıt kodunu {party.peerName || 'arkadaşına'} geri gönder</Heading>
        <CodeBox label="Yanıt kodu" code={party.code} />
        <HStack gap={2} vAlign="center">
          <Spinner size="sm" />
          <Text color="secondary">Arkadaşın kodu yapıştırınca bağlantı kendiliğinden kurulacak…</Text>
        </HStack>
      </VStack>
    );
  } else {
    body = (
      <VStack gap={5}>
        <Text color="secondary">
          İki cihaz sunucu olmadan, doğrudan birbirine bağlanır (WebRTC). Bağlantı uçtan uca şifrelidir;
          sohbet ve oynatma bilgisi hiçbir sunucudan geçmez.
        </Text>
        <Card padding={4}>
          <VStack gap={3}>
            <Heading level={3}>Oda kur</Heading>
            <Text type="supporting" color="secondary">
              Bir davet kodu alırsın; arkadaşına gönderirsin.
            </Text>
            <Button label="Oda kur" variant="primary" icon={<Icon icon={UsersThree} />} isLoading={busy} onClick={() => void run(() => createRoom(myName))} />
          </VStack>
        </Card>
        <Card padding={4}>
          <VStack gap={3}>
            <Heading level={3}>Davete katıl</Heading>
            <TextArea label="Arkadaşının davet kodu" value={paste} onChange={setPaste} rows={3} placeholder="OZI1.…" />
            <Button label="Katıl" variant="secondary" icon={<Icon icon={LinkSimple} />} isLoading={busy} isDisabled={!paste.trim()} onClick={() => void run(() => joinRoom(paste, myName))} />
          </VStack>
        </Card>
      </VStack>
    );
  }

  return (
    <Dialog isOpen width={560} maxHeight="88dvh" onOpenChange={open => !open && onClose()}>
      <Layout
        header={<DialogHeader title="Birlikte İzle" subtitle="Sunucusuz, cihazdan cihaza" onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent>
            <VStack gap={4}>
              {party.error && <Banner status="error" title="Bağlanılamadı" description={party.error} collapsible={false} />}
              {body}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              {party.status !== 'idle' && (
                <Button label={connected ? 'Odadan ayrıl' : 'Baştan başla'} variant="ghost" icon={<Icon icon={SignOut} />} onClick={leaveRoom} />
              )}
              <Button label={connected ? 'Küçült' : 'Kapat'} variant="secondary" onClick={onClose} />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
