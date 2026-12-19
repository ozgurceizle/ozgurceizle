import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Token} from '@astryxdesign/core/Token';
import {Divider} from '@astryxdesign/core/Divider';

import {usePanicShortcut} from './panic';

type Row = [string, string];

// Kısayollar kodda nerede tanımlıysa ona göre gruplandı (App, FeaturedHero, EpisodesPanel,
// Discover, HoverPreview, SourcePicker, HlsPlayer, PlayerTimeline, Player, useLiveKeys, tv.ts).
// Yeni bir tuş eklenince buraya da eklenmeli.

const BROWSE: Row[] = [
  ['← / →', 'Vitrin: önceki / sonraki başlık'],
  ['Home / End', 'Vitrin: ilk / son başlık'],
  ['Esc', 'Fare önizlemesini kapat'],
  ['Esc ', 'Keşfet: düzenleme modundan çık'],
];

const SOURCES: Row[] = [['1–9', 'Listedeki o sıradaki kaynağı aç']];

const PLAYER: Row[] = [
  ['Boşluk / K', 'Oynat / duraklat'],
  ['← / →', '5 saniye geri / ileri'],
  ['J / L', '10 saniye geri / ileri'],
  ['Z', 'Son sarmayı geri al'],
  ['D', 'Yayın istatistiklerini göster veya gizle'],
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
];

const TIMELINE: Row[] = [
  ['← / →', '5 saniye geri / ileri'],
  ['Shift + ← / →', '10 saniye geri / ileri'],
  ['Page Up / Down', 'Sürenin %10\'u ileri / geri'],
  ['Home / End', 'Başa / sona git'],
];

const EPISODES: Row[] = [
  ['⏮ / ⏭', 'Önceki / sonraki bölüm (Kanal −/+ de olur)'],
  ['← / →', 'Bölümler panelinde önceki / sonraki sezon'],
  ['Esc', 'Bölümler panelini kapat'],
];

const LIVE: Row[] = [
  ['Page Up / Down', 'Önceki / sonraki kanal (Kanal +/− de olur)'],
  ['0–9', 'Kanal numarası yaz; 2 saniye sonra açılır'],
  ['Backspace', 'Son izlenen kanala dön'],
];

const REMOTE: Row[] = [
  ['⏯', 'Oynat / duraklat'],
  ['⏪ / ⏩', '10 saniye geri / ileri'],
];

/** "?" ile açılan kısayol listesi. */
export function ShortcutsDialog({onClose}: {onClose: () => void}) {
  const panic = usePanicShortcut();
  const general: Row[] = [
    ['/', 'Ara (oynatıcı ve detay sayfası dışında)'],
    ['?', 'Bu liste'],
    ...(panic.isAvailable && panic.shortcut ? [[panic.shortcut, 'Panik tuşu: uygulamayı gizle'] as Row] : []),
  ];
  const sections: [string, Row[]][] = [
    ['Genel', general],
    ['Gezinme', BROWSE],
    ['Kaynak seçimi', SOURCES],
    ['Oynatıcı', PLAYER],
    ['Zaman çubuğu (odaktayken)', TIMELINE],
    ['Dizi bölümleri', EPISODES],
    ['Canlı TV', LIVE],
    ['Medya tuşları ve kumanda', REMOTE],
  ];
  const section = (title: string, rows: Row[]) => (
    <VStack gap={2}>
      <Heading level={3}>{title}</Heading>
      {rows.map(([keys, what]) => (
        <HStack key={`${keys}:${what}`} gap={3} vAlign="center">
          <StackItem size="fill">
            <Text>{what}</Text>
          </StackItem>
          <Token label={keys.trim()} size="sm" />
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
              {sections.map(([title, rows], i) => (
                <VStack key={title} gap={5}>
                  {i > 0 && <Divider />}
                  {section(title, rows)}
                </VStack>
              ))}
            </VStack>
          </LayoutContent>
        }
      />
    </Dialog>
  );
}
