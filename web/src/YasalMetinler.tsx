import {Collapsible} from '@astryxdesign/core/Collapsible';
import {Link} from '@astryxdesign/core/Link';
import {VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';

import {BILDIRIM_ADRES, YASAL, YASAL_TARIH} from './yasal';

/** Ayarlar → Hakkında: yasal metinler, başlığına dokununca açılır. */
export default function YasalMetinler() {
  return (
    <VStack gap={2}>
      <Heading level={4}>Yasal metinler</Heading>
      {YASAL.map(m => (
        <Collapsible key={m.id} trigger={<Text>{m.baslik}</Text>} defaultIsOpen={false}>
          <VStack gap={4}>
            {m.bolumler.map(b => (
              <VStack key={b.baslik} gap={1}>
                <Text weight="bold">{b.baslik}</Text>
                {b.metin.map(p => (
                  <Text key={p} color="secondary">{p}</Text>
                ))}
              </VStack>
            ))}
          </VStack>
        </Collapsible>
      ))}
      <Text type="supporting" color="secondary">
        Son güncelleme: {YASAL_TARIH}.{' '}
        <Link href={BILDIRIM_ADRES} target="_blank">Bildirim gönder</Link>
      </Text>
    </VStack>
  );
}
