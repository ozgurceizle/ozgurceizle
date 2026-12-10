import {Card} from '@astryxdesign/core/Card';
import {Grid} from '@astryxdesign/core/Grid';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {Icon} from '@astryxdesign/core/Icon';
import {Token} from '@astryxdesign/core/Token';
import {Divider} from '@astryxdesign/core/Divider';
import {
  ArrowSquareOut,
  ArrowsClockwise,
  ChatCircleText,
  DeviceMobile,
  LinkSimple,
  Microphone,
  Monitor,
  YoutubeLogo,
} from '@phosphor-icons/react';
import type {Icon as PhosphorIcon} from '@phosphor-icons/react';

import {WATCH_TOGETHER_URL} from '../watchTogether';

/**
 * Ayarlar → Birlikte İzle: birlikteizlee.com'un tanıtımı. Uygulamanın içinde
 * oda yok; buradaki her söz sitenin kendi sayfalarında yazanlara dayanır.
 */

function Feature({icon, title, children}: {icon: PhosphorIcon; title: string; children: string}) {
  return (
    <Card padding={4}>
      <VStack gap={2}>
        <HStack gap={2} vAlign="center">
          <Icon icon={icon} size="lg" color="accent" />
          <Heading level={4}>{title}</Heading>
        </HStack>
        <Text color="secondary">{children}</Text>
      </VStack>
    </Card>
  );
}

function Step({n, title, children}: {n: number; title: string; children: string}) {
  return (
    <HStack gap={3} vAlign="start">
      <Token label={String(n)} color="red" />
      <StackItem size="fill">
        <VStack gap={1}>
          <Text weight="semibold">{title}</Text>
          <Text color="secondary">{children}</Text>
        </VStack>
      </StackItem>
    </HStack>
  );
}

function Question({q, children}: {q: string; children: string}) {
  return (
    <VStack gap={1}>
      <Text weight="semibold">{q}</Text>
      <Text color="secondary">{children}</Text>
    </VStack>
  );
}

const SITE = WATCH_TOGETHER_URL.replace(/^https:\/\/|\/$/g, '');

export function PartyIntro({onStart}: {onStart: () => void}) {
  return (
    <VStack gap={6}>
      {/* Giriş */}
      <VStack gap={3}>
        <HStack gap={2} wrap="wrap">
          <Token label="Ücretsiz" color="green" />
          <Token label="Kurulum yok" />
          <Token label={SITE} />
        </HStack>
        <Heading level={2}>Arkadaşınla aynı anda izle.</Heading>
        <Text color="secondary">
          {`Birlikte İzle, ${SITE} adresinde çalışan bir izleme odası. Odayı açıp bağlantısını gönderiyorsun; ` +
            'arkadaşın tarayıcıdan katılıyor. Biri durdurduğunda, sardığında ya da oynattığında herkeste aynı anda ' +
            'oluyor. Ayrı şehirlerde olsanız da aynı koltuktaymış gibi.'}
        </Text>
        <HStack gap={2} wrap="wrap">
          <Button label={`${SITE}'u aç`} variant="primary" size="lg" icon={<Icon icon={ArrowSquareOut} />} onClick={onStart} />
        </HStack>
      </VStack>

      <Divider />

      {/* Neler var */}
      <VStack gap={3}>
        <Heading level={3}>Odada neler var</Heading>
        <Grid columns={{minWidth: 240}} gap={3}>
          <Feature icon={ArrowsClockwise} title="Kendiliğinden eşitleme">
            Oynatma konumları düzenli karşılaştırılır; geride kalan sessizce hizalanır. &quot;3, 2, 1, bas&quot; sayımı yok.
          </Feature>
          <Feature icon={YoutubeLogo} title="YouTube">
            Odanın içinden ara ya da bağlantı yapıştır. Shorts ve canlı yayınlar da olur, Premium gerekmez.
          </Feature>
          <Feature icon={Monitor} title="Ekran paylaşımı">
            Bir sekmeyi, pencereyi ya da tüm ekranı sesiyle yayınla. Bilgisayarda Chrome veya Edge ile.
          </Feature>
          <Feature icon={LinkSimple} title="Kendi bağlantın">
            Erişimin olan bir MP4, HLS ya da M3U8 bağlantısını ekle; herkes kendi tarafında oynatır.
          </Feature>
          <Feature icon={Microphone} title="Sesli sohbet ve kamera">
            Aynı anda 8 kişiye kadar sesli konuşun, isteyen kamerasını açsın.
          </Feature>
          <Feature icon={ChatCircleText} title="Sohbet ve tepkiler">
            Yazılı sohbet ve videonun üstünde anlık tepkiler. Bir odada 12 kişiye kadar.
          </Feature>
        </Grid>
      </VStack>

      <Divider />

      {/* Nasıl */}
      <VStack gap={4}>
        <Heading level={3}>Üç adımda başla</Heading>
        <Step n={1} title="Odayı aç">
          {`${SITE}'da ücretsiz hesabınla giriş yap ve "Oda oluştur"a bas. Oda birkaç saniyede hazır.`}
        </Step>
        <Step n={2} title="Bağlantıyı gönder">
          WhatsApp, Instagram, Discord ya da SMS ile at. Tıklayan tarayıcıdan odaya girer, uygulama gerekmez.
        </Step>
        <Step n={3} title="Seç ve izle">
          YouTube&apos;dan bir video seç, ekranını paylaş ya da bağlantı yapıştır. Biri durdurunca herkeste durur.
        </Step>
      </VStack>

      <Divider />

      {/* Sorular */}
      <VStack gap={4}>
        <Heading level={3}>Sık sorulanlar</Heading>
        <Question q="Para ödemem gerekiyor mu?">
          Hayır. Oda açmak ve katılmak ücretsiz; oda açmak için ücretsiz bir hesap yeter, kart istenmez.
        </Question>
        <Question q="Telefondan olur mu?">
          Olur. Telefon, tablet ve bilgisayarda tarayıcıdan çalışır. Telefonlar izleyebilir ama ekran yayını başlatamaz.
        </Question>
        <Question q="Netflix ya da Disney+ ekran paylaşımında neden siyah?">
          Bu platformlar içeriklerini korumalı (DRM) gösterir; ekran paylaşımında görüntü çoğunlukla siyah görünür.
          Bu sitenin değil, platformun koruması.
        </Question>
        <Question q="Özgürce İzle'deki bir filmi oradan izleyebilir miyim?">
          Bir filmin sayfasındaki &quot;Birlikte izle&quot; düğmesi siteyi o filmin adıyla yeni bir odaya açar. Site
          video barındırmaz; izleyeceğin kaynağı sen seçersin.
        </Question>
      </VStack>

      <Card padding={4}>
        <HStack gap={3} vAlign="center" wrap="wrap">
          <Icon icon={DeviceMobile} size="lg" color="accent" />
          <StackItem size="fill">
            <Text>Bu akşam birlikte bir şey izleyin.</Text>
          </StackItem>
          <Button label="Odayı aç" variant="primary" icon={<Icon icon={ArrowSquareOut} />} onClick={onStart} />
        </HStack>
      </Card>
    </VStack>
  );
}
