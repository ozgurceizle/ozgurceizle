import {Link} from '@astryxdesign/core/Link';
import {Section} from '@astryxdesign/core/Section';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';

import {BILDIRIM_ADRES, YASAL, YASAL_TARIH} from '../../web/src/yasal';
import css from './landing.module.css';

/** yasal.html: uygulamadaki metinlerin aynısı, tek sayfada. */
export default function Yasal() {
  return (
    <VStack hAlign="center">
    <Section variant="transparent" width="100%" maxWidth={820} paddingInline={4} paddingBlockStart={10} paddingBlockEnd={10}>
      <VStack gap={10}>
        <VStack gap={4}>
          <Link href="./">Özgürce İzle</Link>
          <h1 className={css.sectionTitle}>Yasal metinler</h1>
          <Text color="secondary">Son güncelleme: {YASAL_TARIH}</Text>
          <HStack gap={4} wrap="wrap">
            {YASAL.map(m => <Link key={m.id} href={`#${m.id}`}>{m.baslik}</Link>)}
          </HStack>
        </VStack>
        {YASAL.map(m => (
          <VStack key={m.id} id={m.id} gap={6}>
              <Heading level={2}>{m.baslik}</Heading>
              {m.bolumler.map(b => (
                <VStack key={b.baslik} gap={2}>
                  <Heading level={3}>{b.baslik}</Heading>
                  {b.metin.map(p => <Text key={p} color="secondary">{p}</Text>)}
                </VStack>
              ))}
          </VStack>
        ))}
        <Link href={BILDIRIM_ADRES} isExternalLink>Bildirim gönder</Link>
      </VStack>
    </Section>
    </VStack>
  );
}
