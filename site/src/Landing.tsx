import type {IconType} from '@astryxdesign/core/Icon';
import {Layout, LayoutContent, LayoutHeader} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Grid} from '@astryxdesign/core/Grid';
import {Text, Heading} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {Icon} from '@astryxdesign/core/Icon';
import {AspectRatio} from '@astryxdesign/core/AspectRatio';
import {Section} from '@astryxdesign/core/Section';
import {Card} from '@astryxdesign/core/Card';
import {Token} from '@astryxdesign/core/Token';
import {TopNav} from '@astryxdesign/core/TopNav';
import {Link} from '@astryxdesign/core/Link';
import {Divider} from '@astryxdesign/core/Divider';
import {List, ListItem} from '@astryxdesign/core/List';
import {
  AndroidLogo,
  AppleLogo,
  ArrowsClockwise,
  Bug,
  Code,
  DownloadSimple,
  GithubLogo,
  Lightning,
  LinuxLogo,
  ListChecks,
  Play,
  Robot,
  ShieldCheck,
  Television,
  UsersThree,
  WindowsLogo,
} from '@phosphor-icons/react';

import {REPO_URL, RELEASES_URL, detectPlatform, useLatestRelease} from './release';
import type {Platform} from './release';

const BASE = import.meta.env.BASE_URL;
/** Content column (plus side padding) every section is centered in. */
const PAGE_WIDTH = 1216;
const BIRLIKTE_URL = 'https://birlikteizlee.com/';

const FEATURES: {icon: IconType; title: string; text: string}[] = [
  {
    icon: ListChecks,
    title: 'İzlemeden önce kaynak seç',
    text: 'Her film ve bölüm için çalışan kaynaklar dublaj, altyazı, kalite ve site bilgisiyle listelenir. Bozuk yayınlar daha listeye girmeden elenir.',
  },
  {
    icon: Lightning,
    title: 'Takılmadan oynatma',
    text: 'Yerel vekil sıradaki video parçalarını önceden indirir; parçalar milisaniyeler içinde gelir, geniş tampon bağlantı dalgalanmalarını yutar.',
  },
  {
    icon: Television,
    title: 'Televizyon için tasarlandı',
    text: 'Android TV’de kumandayla gezilen, televizyon uygulaması düzeninde ayrı bir arayüz açılır. Aynı APK telefonda normal arayüzü gösterir.',
  },
  {
    icon: ArrowsClockwise,
    title: 'Kendini günceller',
    text: 'Yeni sürüm çıkınca uygulama haber verir ve arka planda indirir. Masaüstünde tek tıkla yeniden başlar; güncellemeler imzalıdır.',
  },
  {
    icon: Robot,
    title: 'İçerik robotu',
    text: '“Bu akşam güldürecek bir şey”, “yüksek puanlı diziler”… Ne izleyeceğine karar veremediğinde robot senin için seçer.',
  },
  {
    icon: ShieldCheck,
    title: 'Reklamsız ve açık kaynak',
    text: 'Reklam, hesap, takip yok. Her şey senin cihazında çalışır; kodun tamamı GitHub’da, MIT lisansıyla.',
  },
];

const PLATFORM_ICON: Record<Platform, IconType> = {
  windows: WindowsLogo,
  mac: AppleLogo,
  linux: LinuxLogo,
  android: AndroidLogo,
};

export default function Landing() {
  const release = useLatestRelease();
  const platform = detectPlatform();
  const primary = release.downloads.find(d => d.platform === platform)?.links[0];
  const version = release.version ? `v${release.version}` : null;

  const header = (
    <LayoutHeader hasDivider padding={0}>
      <VStack hAlign="center">
        <Section variant="transparent" width="100%" maxWidth={PAGE_WIDTH} paddingInline={8} paddingBlock={0}>
          <TopNav
            label="Ana menü"
            heading={
              <Link href={BASE} label="Özgürce İzle ana sayfa">
                <HStack gap={1} vAlign="center">
                  <Heading level={4} weight="bold">
                    özgürce
                  </Heading>
                  <Heading level={4} weight="normal" color="secondary">
                    izle
                  </Heading>
                </HStack>
              </Link>
            }
            endContent={
              <HStack gap={2}>
                <Button label="İndir" variant="ghost" href="#indir" />
                <Button label="GitHub" variant="secondary" href={REPO_URL} icon={<Icon icon={GithubLogo} />} />
              </HStack>
            }
          />
        </Section>
      </VStack>
    </LayoutHeader>
  );

  return (
    <Layout
      header={header}
      content={
        <LayoutContent role="main" padding={0}>
          <VStack gap={0} hAlign="center">
            {/* Hero */}
            <Section variant="transparent" width="100%" maxWidth={PAGE_WIDTH} paddingInline={8} paddingBlockStart={10} paddingBlockEnd={8}>
              <VStack gap={10} hAlign="center">
                <VStack gap={6} hAlign="center">
                  <HStack gap={2} hAlign="center" wrap="wrap">
                    <Token label="Açık kaynak • MIT" size="sm" color="green" />
                    {version && <Token label={version} size="sm" />}
                  </HStack>
                  <VStack gap={3} hAlign="center">
                    <Heading level={1} type="display-1" justify="center" textWrap="balance">
                      Film ve dizileri özgürce izle
                    </Heading>
                    <Text type="body" color="secondary" justify="center" textWrap="balance">
                      Onlarca sitede aynı anda arar, çalışan kaynağı bulur ve reklamsız oynatır. Bilgisayarında,
                      telefonunda ve televizyonunda.
                    </Text>
                  </VStack>
                  <HStack gap={3} hAlign="center" wrap="wrap">
                    <Button
                      label={primary ? `${primary.platformName} için indir` : 'İndir'}
                      variant="primary"
                      size="lg"
                      href={primary?.url ?? '#indir'}
                      icon={<Icon icon={DownloadSimple} />}
                    />
                    <Button
                      label="Tüm platformlar"
                      variant="secondary"
                      size="lg"
                      href="#indir"
                      icon={<Icon icon={Play} />}
                    />
                  </HStack>
                  <HStack gap={3} hAlign="center" vAlign="center">
                    {(['windows', 'mac', 'linux', 'android'] as Platform[]).map(p => (
                      <Icon key={p} icon={PLATFORM_ICON[p]} color="secondary" />
                    ))}
                    <Icon icon={Television} color="secondary" />
                  </HStack>
                </VStack>
                <Card padding={0} elevation="high" width="100%">
                  <AspectRatio ratio={16 / 9} fit="cover">
                    <img src={`${BASE}screenshot.png`} alt="Özgürce İzle Keşfet ekranı" />
                  </AspectRatio>
                </Card>
              </VStack>
            </Section>

            {/* Features */}
            <Section variant="transparent" width="100%" maxWidth={PAGE_WIDTH} paddingInline={8} paddingBlock={10}>
              <VStack gap={8}>
                <VStack gap={2} hAlign="center">
                  <Heading level={2} type="display-3" justify="center">
                    İzlemeye odaklan, gerisini uygulama halletsin
                  </Heading>
                  <Text color="secondary" justify="center" textWrap="balance">
                    Kaynak aramak, bozuk linkle uğraşmak ya da reklam kapatmak yok.
                  </Text>
                </VStack>
                <Grid columns={{minWidth: 260, max: 3}} gap={4}>
                  {FEATURES.map(f => (
                    <Card key={f.title} padding={6} height="100%">
                      <VStack gap={3}>
                        <Icon icon={f.icon} size="lg" color="accent" />
                        <Heading level={3}>{f.title}</Heading>
                        <Text color="secondary">{f.text}</Text>
                      </VStack>
                    </Card>
                  ))}
                </Grid>
              </VStack>
            </Section>

            {/* Downloads */}
            <Section variant="transparent" width="100%" maxWidth={PAGE_WIDTH} paddingInline={8} paddingBlock={4}>
              <Card variant="muted" padding={8}>
              <VStack gap={8} hAlign="center">
                <VStack gap={2} hAlign="center">
                  <Heading level={2} type="display-3" justify="center" id="indir">
                    İndir
                  </Heading>
                  <Text color="secondary" justify="center" textWrap="balance">
                    {version
                      ? `En son sürüm ${version}. Kurduktan sonra yeni sürümler kendiliğinden gelir.`
                      : 'En son sürüm GitHub Releases sayfasında.'}
                  </Text>
                </VStack>
                <Grid columns={{minWidth: 220, max: 4}} gap={4} width="100%">
                  {release.downloads.map(d => (
                    <Card key={d.platform} padding={6} height="100%">
                      <VStack gap={4}>
                        <HStack gap={3} vAlign="center">
                          <Icon icon={PLATFORM_ICON[d.platform]} size="lg" />
                          <VStack gap={0.5}>
                            <Heading level={3}>{d.title}</Heading>
                            <Text type="supporting" color="secondary">
                              {d.subtitle}
                            </Text>
                          </VStack>
                        </HStack>
                        <VStack gap={2}>
                          {d.links.map((l, i) => (
                            <Button
                              key={l.label}
                              label={l.label}
                              variant={i === 0 ? 'primary' : 'secondary'}
                              href={l.url}
                              icon={<Icon icon={DownloadSimple} />}
                            />
                          ))}
                        </VStack>
                      </VStack>
                    </Card>
                  ))}
                </Grid>
                <Link href={RELEASES_URL} isExternalLink>
                  Bütün sürümler ve dosyalar
                </Link>
              </VStack>
              </Card>
            </Section>

            {/* Android TV */}
            <Section variant="transparent" width="100%" maxWidth={PAGE_WIDTH} paddingInline={8} paddingBlock={10}>
              <HStack gap={8} vAlign="center" wrap="wrap" hAlign="center">
                <StackItem size="fill">
                  <VStack gap={3} maxWidth={520}>
                    <HStack>
                      <Token label="Android TV" size="sm" color="purple" />
                    </HStack>
                    <Heading level={2} type="display-3">
                      Televizyona 3 adımda kur
                    </Heading>
                    <Text color="secondary">
                      Play Store gerekmez. APK’yı bir kez kurarsın, sonraki güncellemeleri uygulama kendisi getirir.
                    </Text>
                  </VStack>
                </StackItem>
                <StackItem size="fill">
                  <Card padding={2} maxWidth={560}>
                    <List hasDividers>
                      <ListItem
                        label="APK’yı indir"
                        description="Universal APK her televizyonda ve telefonda çalışır."
                        startContent={<Token label="1" size="sm" />}
                      />
                      <ListItem
                        label="Televizyona aktar"
                        description="USB bellekle ya da “Send Files to TV” gibi bir uygulamayla."
                        startContent={<Token label="2" size="sm" />}
                      />
                      <ListItem
                        label="Dosya yöneticisinden aç"
                        description="İstenirse bilinmeyen kaynaklardan yüklemeye izin ver."
                        startContent={<Token label="3" size="sm" />}
                      />
                    </List>
                  </Card>
                </StackItem>
              </HStack>
            </Section>

            {/* Contribute */}
            <Section variant="transparent" width="100%" maxWidth={PAGE_WIDTH} paddingInline={8} paddingBlockEnd={10}>
              <Card padding={8} variant="muted">
                <VStack gap={4} hAlign="center">
                  <Icon icon={Code} size="lg" color="accent" />
                  <Heading level={2} type="display-3" justify="center">
                    Birlikte geliştirelim
                  </Heading>
                  <Text color="secondary" justify="center" textWrap="balance">
                    Hata bildir, yeni bir kaynak ekle ya da arayüzü iyileştir. Rust, React ve Tauri ile yazıldı; her
                    Pull Request’e açığız.
                  </Text>
                  <HStack gap={3} hAlign="center" wrap="wrap">
                    <Button
                      label="Katkı rehberi"
                      variant="primary"
                      href={`${REPO_URL}/blob/main/CONTRIBUTING.md`}
                      icon={<Icon icon={GithubLogo} />}
                    />
                    <Button
                      label="Hata bildir"
                      variant="secondary"
                      href={`${REPO_URL}/issues/new/choose`}
                      icon={<Icon icon={Bug} />}
                    />
                  </HStack>
                </VStack>
              </Card>
            </Section>

            {/* Birlikte İzle */}
            <Section variant="transparent" width="100%" maxWidth={PAGE_WIDTH} paddingInline={8} paddingBlockEnd={10}>
              <Card padding={0} elevation="low">
                <Grid columns={{minWidth: 260, max: 2}} gap={0} align="center">
                  <AspectRatio ratio={1200 / 630} fit="cover">
                    <img src="https://birlikteizlee.com/opengraph-image" alt="Birlikte İzle" loading="lazy" />
                  </AspectRatio>
                  <Section variant="transparent" padding={8}>
                    <VStack gap={4}>
                      <HStack gap={2}>
                        <Token label="Aynı altyapı" size="sm" color="blue" />
                        <Token label="Ücretsiz" size="sm" />
                      </HStack>
                      <Heading level={2} type="display-3">
                        Arkadaşınla aynı anda izle
                      </Heading>
                      <Text color="secondary">
                        Birlikte İzle, Özgürce İzle’nin oynatıcısını kullanan kardeş projemiz. Uzaktaki arkadaşınla ya
                        da sevgilinle YouTube’u aynı saniyede izle, ekranını sesiyle paylaş, sesli sohbet et. Kurulum
                        yok, tarayıcıdan çalışır.
                      </Text>
                      <HStack gap={3} wrap="wrap">
                        <Button
                          label="birlikteizlee.com’a git"
                          variant="primary"
                          href={BIRLIKTE_URL}
                          target="_blank"
                          icon={<Icon icon={UsersThree} />}
                        />
                      </HStack>
                    </VStack>
                  </Section>
                </Grid>
              </Card>
            </Section>

            {/* Footer */}
            <Divider />
            <Section variant="transparent" width="100%" maxWidth={PAGE_WIDTH} paddingInline={8} paddingBlock={6}>
              <VStack gap={2} hAlign="center">
                <Text type="supporting" color="secondary" justify="center" textWrap="balance">
                  Özgürce İzle hiçbir içerik barındırmaz ve yayınlamaz; yalnızca herkese açık sayfaları cihazında okuyan
                  bir istemcidir. İçeriklerin hakları sahiplerine aittir.
                </Text>
                <HStack gap={3} hAlign="center">
                  <Link href={REPO_URL}>GitHub</Link>
                  <Link href={`${REPO_URL}/blob/main/LICENSE`}>MIT lisansı</Link>
                  <Link href={RELEASES_URL}>Sürümler</Link>
                  <Link href={BIRLIKTE_URL}>Birlikte İzle</Link>
                </HStack>
              </VStack>
            </Section>
          </VStack>
        </LayoutContent>
      }
    />
  );
}
