import {Card} from '@astryxdesign/core/Card';
import {Grid} from '@astryxdesign/core/Grid';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {Icon} from '@astryxdesign/core/Icon';
import {Token} from '@astryxdesign/core/Token';
import {Divider} from '@astryxdesign/core/Divider';
import {
  ArrowsClockwise,
  ChatCircleText,
  Clock,
  Copy,
  FilmSlate,
  Heart,
  HouseLine,
  LinkSimple,
  Lock,
  Popcorn,
  ShieldCheck,
  UserCircleMinus,
  UsersThree,
  WifiHigh,
} from '@phosphor-icons/react';
import type {Icon as PhosphorIcon} from '@phosphor-icons/react';

import {usePartyState} from './party';

/**
 * Ayarlar → Birlikte İzle: özelliğin tanıtımı. Buradaki her söz party.ts,
 * usePartySync.ts ve usePartyMedia.ts'in gerçekten yaptığına dayanır
 * (sunucusuz WebRTC, kod alışverişi, 4 sn'de bir eşitleme, sohbet).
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

export function PartyIntro({onStart}: {onStart: () => void}) {
  const party = usePartyState();
  const connected = party.status === 'connected';
  return (
    <VStack gap={6}>
      {/* Giriş */}
      <VStack gap={3}>
        <HStack gap={2} wrap="wrap">
          <Token label="Ücretsiz" color="green" />
          <Token label="Hesap gerekmez" />
          <Token label="Uçtan uca şifreli" icon={<Icon icon={ShieldCheck} />} />
        </HStack>
        <Heading level={2}>Kilometrelerce uzakta olsanız da aynı koltukta gibi.</Heading>
        <Text type="large" color="secondary">
          Birlikte İzle, uzaktaki biriyle aynı filmi aynı saniyede izlemenizi sağlar. Biri durdurunca ikinizde de
          durur, biri ileri sarınca ikiniz de aynı sahneye gelirsiniz. Yanında sohbet eder, aynı yerde güler, aynı
          yerde irkilirsiniz. Üstelik araya hiçbir sunucu girmez: bağlantı doğrudan iki cihaz arasında kurulur.
        </Text>
        <HStack gap={2} wrap="wrap">
          <Button
            label={connected ? `Odaya dön (${party.peerName || 'bağlı'})` : 'Birlikte izlemeye başla'}
            variant="primary"
            size="lg"
            icon={<Icon icon={UsersThree} />}
            onClick={onStart}
          />
        </HStack>
      </VStack>

      <Divider />

      {/* Neler eşleşir */}
      <VStack gap={3}>
        <Heading level={3}>Neler aynı anda olur?</Heading>
        <Grid columns={{minWidth: 240}} gap={3}>
          <Feature icon={FilmSlate} title="Aynı içerik açılır">
            Sen bir film ya da bölüm açınca arkadaşının ekranında da aynısı açılır. "Hangi bölümdeydik?" derdi
            yok.
          </Feature>
          <Feature icon={ArrowsClockwise} title="Oynat, durdur, sar">
            Kim basarsa bassın komut iki tarafa da anında gider. Lavabo molası artık filmi bölmez, ikiniz birden
            beklersiniz.
          </Feature>
          <Feature icon={Clock} title="Kendiliğinden eşitlenir">
            Oda kuran taraf dört saniyede bir konumunu gönderir. Aradaki fark 1,5 saniyeyi geçerse görüntü sessizce
            hizalanır; ağ gecikmesi de hesaba katılır.
          </Feature>
          <Feature icon={ChatCircleText} title="Yanında sohbet">
            İzlerken yazışın: spoiler korkusu yok, çünkü ikiniz de aynı yerdesiniz. Mesajlar da doğrudan karşı
            cihaza gider.
          </Feature>
        </Grid>
      </VStack>

      {/* Nasıl çalışır */}
      <VStack gap={3}>
        <Heading level={3}>Üç adımda bağlanın</Heading>
        <Card padding={4}>
          <VStack gap={4}>
            <Step n={1} title="Oda kur">
              "Birlikte izlemeye başla"ya bas ve "Oda kur"u seç. Uygulama birkaç saniyede sana özel bir davet kodu
              üretir.
            </Step>
            <Step n={2} title="Kodu gönder">
              Davet kodunu kopyala; WhatsApp, Telegram, e-posta, nereden istersen arkadaşına yolla. O da kendi
              uygulamasında "Katıl"a yapıştırır ve bir yanıt kodu alır.
            </Step>
            <Step n={3} title="Yanıtı yapıştır, başlayın">
              Arkadaşının gönderdiği yanıt kodunu yapıştır. Bağlantı kurulur; açtığın her şey artık ikinizde de
              oynar.
            </Step>
          </VStack>
        </Card>
        <HStack gap={2} vAlign="center">
          <Icon icon={Copy} color="secondary" />
          <Text type="supporting" color="secondary">
            Kodlar tek kullanımlıktır ve yalnızca o bağlantı için geçerlidir.
          </Text>
        </HStack>
      </VStack>

      {/* Gizlilik */}
      <VStack gap={3}>
        <Heading level={3}>Gizliliğin sende kalır</Heading>
        <Grid columns={{minWidth: 240}} gap={3}>
          <Feature icon={Lock} title="Sunucu yok">
            Ne izlediğiniz, ne yazdığınız hiçbir sunucuya uğramaz. Veriler iki cihaz arasında, WebRTC'nin DTLS
            şifrelemesiyle uçtan uca gider.
          </Feature>
          <Feature icon={UserCircleMinus} title="Hesap yok, kayıt yok">
            Üye olmak, e-posta vermek, kimseye şifre bırakmak gerekmez. Oda kapanınca geride hiçbir iz kalmaz.
          </Feature>
          <Feature icon={WifiHigh} title="Video paylaşılmaz">
            Video bir cihazdan ötekine aktarılmaz; yalnızca "ne izleniyor" ve oynatma komutları gider. Herkes
            içeriği kendi internetinden, kendi kalitesinde açar; senin bağlantın arkadaşını yavaşlatmaz.
          </Feature>
        </Grid>
      </VStack>

      {/* Kimler için */}
      <VStack gap={3}>
        <Heading level={3}>Kimler için?</Heading>
        <Grid columns={{minWidth: 200}} gap={3}>
          <Feature icon={Heart} title="Uzak ilişkiler">
            Farklı şehirlerde de olsanız haftalık film geceniz devam etsin.
          </Feature>
          <Feature icon={HouseLine} title="Aile">
            Yurt dışındaki kardeşinle, başka şehirdeki annenle aynı diziyi birlikte bitirin.
          </Feature>
          <Feature icon={Popcorn} title="Arkadaş gecesi">
            Herkes kendi evinde, kendi patlamış mısırıyla, ama aynı sahnede.
          </Feature>
        </Grid>
      </VStack>

      {/* Sık sorulanlar */}
      <VStack gap={3}>
        <Heading level={3}>Sık sorulanlar</Heading>
        <Card padding={4}>
          <VStack gap={4}>
            <Question q="Arkadaşımın neye ihtiyacı var?">
              Yalnızca Özgürce İzle uygulaması. Bilgisayar, telefon ya da TV fark etmez; iki taraf da kendi
              cihazından bağlanır.
            </Question>
            <Question q="Kaç kişi birlikte izleyebilir?">
              Bir oda iki cihazı birbirine bağlar. Aynı evdeyseniz tek ekranda zaten birliktesiniz; uzaktaki kişi için
              bir oda yeter.
            </Question>
            <Question q="Bağlantı kalitesini görebilir miyim?">
              Evet. Bağlanınca bağlantı yolu ve iki cihaz arasındaki gecikme (milisaniye) odada görünür.
            </Question>
            <Question q="Bağlanamazsam ne yapmalıyım?">
              Bağlantı doğrudan iki cihaz arasında kurulduğu için bazı katı ağlar (şirket ağları, bazı mobil
              operatörler) buna izin vermeyebilir. Böyle bir durumda iki taraftan biri başka bir Wi-Fi ağına geçip
              yeni bir oda kurarak tekrar deneyebilir.
            </Question>
          </VStack>
        </Card>
      </VStack>

      <HStack gap={2}>
        <Button
          label={connected ? 'Odaya dön' : 'Hadi başlayalım'}
          variant="primary"
          size="lg"
          icon={<Icon icon={LinkSimple} />}
          onClick={onStart}
        />
      </HStack>
    </VStack>
  );
}
