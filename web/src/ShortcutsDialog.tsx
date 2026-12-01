import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Token} from '@astryxdesign/core/Token';
import {Divider} from '@astryxdesign/core/Divider';

import {usePanicShortcut} from './panic';

const PLAYER: [string, string][] = [
  ['Boşluk / K', 'Oynat / duraklat'],
  ['← / →', '5 saniye geri / ileri'],
  ['J / L', '10 saniye geri / ileri'],
  ['↑ / ↓', 'Sesi aç / kıs; %100 üstünde yükseltir'],
  ['M', 'Sesi kapat'],
  ['F', 'Tam ekran'],
  ['P', 'Mini pencere'],
  ['C', 'Altyazıyı aç / kapat'],
  ['0–9', 'Videonun o yüzdesine atla'],
  ['< / >', 'Oynatma hızını azalt / artır'],
  [', / .', 'Bir kare geri / ileri (durdurur)'],
  ['B', 'A-B tekrar: başı, sonu, kapat'],
  ['S', 'Ekran görüntüsünü panoya kopyala'],
  ['Page Up / Down', 'Canlı TV: önceki / sonraki kanal'],
];

/** "?" ile açılan kısayol listesi. */
export function ShortcutsDialog({onClose}: {onClose: () => void}) {
  const panic = usePanicShortcut();
  const general: [string, string][] = [
    ['/', 'Ara'],
    ['?', 'Bu liste'],
    ...(panic.isAvailable && panic.shortcut ? [[panic.shortcut, 'Panik tuşu: uygulamayı gizle'] as [string, string]] : []),
  ];
  const section = (title: string, rows: [string, string][]) => (
    <VStack gap={2}>
      <Heading level={3}>{title}</Heading>
      {rows.map(([keys, what]) => (
        <HStack key={keys} gap={3} vAlign="center">
          <StackItem size="fill">
            <Text>{what}</Text>
          </StackItem>
          <Token label={keys} size="sm" />
        </HStack>
      ))}
    </VStack>
  );
  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={460}>
      <Layout
        header={<DialogHeader title="Klavye kısayolları" onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent>
            <VStack gap={5}>
              {section('Genel', general)}
              <Divider />
              {section('Oynatıcı', PLAYER)}
            </VStack>
          </LayoutContent>
        }
      />
    </Dialog>
  );
}
