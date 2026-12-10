import {useEffect, useState} from 'react';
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
import {Carousel} from '@astryxdesign/core/Carousel';
import {Collapsible} from '@astryxdesign/core/Collapsible';
import {
  AndroidLogo,
  AppleLogo,
  ArrowsClockwise,
  ArrowsOut,
  Bug,
  Code,
  DeviceMobile,
  DownloadSimple,
  GithubLogo,
  Lightning,
  LinuxLogo,
  ListChecks,
  MagnifyingGlass,
  Play,
  ShieldCheck,
  Sparkle,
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
const shot = (name: string) => `${BASE}shots/${name}.webp`;

/** Vitrinde sırayla dönen ekranlar (uygulamanın kendi ekran görüntüleri). */
const SCREENS: {id: string; label: string; alt: string}[] = [
  {id: 'home', label: 'Ana sayfa', alt: 'Özgürce İzle ana sayfası: büyük vitrin ve film rafları'},
  {id: 'detail', label: 'Film sayfası', alt: 'Film ayrıntı sayfası: oyuncular, türler ve Oynat düğmesi'},
  {id: 'series', label: 'Bölümler', alt: 'Dizi sayfası: sezon seçici ve görselli bölüm listesi'},
  {id: 'sources', label: 'Kaynak seçimi', alt: 'Kaynak seçimi: dublaj, altyazı ve kalite bilgisiyle çalışan kaynaklar'},
  {id: 'player', label: 'Oynatıcı', alt: 'Oynatıcı: sinema oranlı film tam ekranda'},
  {id: 'tv', label: 'Televizyon', alt: 'Android TV arayüzü: kumandayla gezilen raflar'},
];
const ROTATE_MS = 5000;

const STATS: {value: string; label: string}[] = [
  {value: '20+', label: 'kaynak aynı anda aranır'},
  {value: '5', label: 'platform: masaüstü, telefon, tablet, TV'},
  {value: '0', label: 'reklam, hesap ya da takip'},
  {value: 'MIT', label: 'açık kaynak lisansı'},
];

/** Görselli tanıtım satırları: görsel ve metin sırayla yer değiştirir. */
const SHOWCASE: {shot: string; icon: IconType; kicker: string; title: string; text: string; points: string[]}[] = [
  {
    shot: 'home',
    icon: Sparkle,
    kicker: 'Sade arayüz',
    title: 'Açınca ne izleyeceğin karşında',
    text: 'Büyük vitrin, düzenli raflar, az düğme. Netflix kullanan biri ilk saniyede alışır; daha fazlasını isteyen Ayarlar’dan Gelişmiş modu açar.',
    points: ['Günün öne çıkanı büyük vitrinde', 'Kaldığın yerden devam rafı', 'Gelişmiş mod: anime, belgesel, canlı TV, filtreler'],
  },
  {
    shot: 'sources',
    icon: ListChecks,
    kicker: 'Kaynak seçimi',
    title: 'Çalışan kaynak, tek tıkla',
    text: 'Her film ve bölüm onlarca sitede aynı anda aranır. Bozuk yayınlar listeye girmeden elenir; kalanlar dublaj, altyazı ve kalite bilgisiyle sıralanır.',
    points: ['“Önerilen kaynakla hemen izle”', 'Atlas, Vega, Orion… her kaynağın kısa bir adı var', 'Debrid hesabınla ek, hızlı kaynaklar'],
  },
  {
    shot: 'player',
    icon: ArrowsOut,
    kicker: 'Oynatıcı',
    title: 'Ultra geniş ekranda bile tam ekran',
    text: 'Akıllı görüntü modu filmin içine gömülü siyah bantları algılar ve kırpar: 21:9 monitörde sinema oranlı filmler ekranı doldurur, altyazı kesilmez.',
    points: ['Akıllı · Sığdır · Doldur', 'Sıradaki parçaları önceden indiren yerel vekil', 'Altyazı arama, ekran görüntüsü, resim içinde resim'],
  },
  {
    shot: 'series',
    icon: Play,
    kicker: 'Diziler',
    title: 'Bölüm bölüm, takip etmesi kolay',
    text: 'Sezonlar, bölüm görselleri ve özetleri tek sayfada. İzlediğin bölümler işaretlenir, yeni bölüm çıkınca haber verilir.',
    points: ['Sezonu izlendi işaretle', 'Yeni bölüm takvimi', 'Sıradaki bölüme otomatik geçiş'],
  },
  {
    shot: 'tv',
    icon: Television,
    kicker: 'Android TV',
    title: 'Kumandayla rahat gezinti',
    text: 'Televizyonda, uzaktan bakılmak için tasarlanmış ayrı bir arayüz açılır. Aynı APK telefonda ve tablette normal arayüzü gösterir.',
    points: ['Büyük odak çerçevesi, kumanda kısayolları', 'Telefonla kumanda ve sesli arama', 'Güncellemeler uygulama içinden gelir'],
  },
];

const FEATURES: {icon: IconType; title: string; text: string}[] = [
  {icon: MagnifyingGlass, title: 'Tek aramada her yer', text: 'Yazdığın başlık bütün kaynaklarda aynı anda aranır, sonuçlar birleşik gelir.'},
  {icon: Lightning, title: 'Takılmadan oynatma', text: 'Yerel vekil sıradaki parçaları önceden indirir; geniş tampon bağlantı dalgalanmalarını yutar.'},
  {icon: ArrowsClockwise, title: 'Kendini günceller', text: 'Yeni sürüm çıkınca haber verir, arka planda indirir. İzleme geçmişin ve listelerin korunur.'},
  {icon: DeviceMobile, title: 'Telefon ve tablet', text: 'Dokunmaya göre düzenlenmiş arayüz; yatay çevirince oynatıcı tam ekrana geçer.'},
  {icon: UsersThree, title: 'Birlikte izle', text: 'Aynı ağdaki cihazlarla ya da uzaktaki arkadaşınla aynı saniyede izle.'},
  {icon: ShieldCheck, title: 'Reklamsız, açık kaynak', text: 'Reklam, hesap, takip yok. Her şey senin cihazında çalışır; kodun tamamı GitHub’da.'},
];

const FAQ: {q: string; a: string}[] = [
  {
    q: 'Ücretli mi, hesap açmam gerekiyor mu?',
    a: 'Hayır. Uygulama ücretsizdir, hesap istemez ve reklam göstermez. Kodun tamamı açık kaynaktır.',
  },
  {
    q: 'Eski sürümden güncellerken izlediklerim gider mi?',
    a: 'Gitmez. Yeni sürümü mevcut uygulamanın üstüne kur; uygulamayı kaldırma. Kaldırırsan cihazdaki izleme geçmişi ve listeler silinir. v2’den sonra güncellemeler uygulama içinden gelir.',
  },
  {
    q: 'Debrid nedir, gerekli mi?',
    a: 'Gerekli değil. Real-Debrid, AllDebrid ya da Premiumize hesabın varsa anahtarını Ayarlar → API anahtarları’na girersin; bazı barındırıcı bağlantıları hızlı, doğrudan kaynaklara dönüşür ve listeye eklenir.',
  },
  {
    q: '21:9 monitörümde film küçük görünüyordu, ne değişti?',
    a: 'Oynatıcıdaki Görüntü ayarı varsayılan olarak Akıllı’dır: filmin içindeki siyah bantları algılayıp kırpar, film ekranı doldurur. İstersen Sığdır ya da Doldur seçebilirsin.',
  },
  {
    q: 'Bazı kaynaklar neden yurt dışında çalışmıyor?',
    a: 'Bazı siteler yalnızca Türkiye’den gelen isteklere içerik verir. Türkiye’den kullanırken bu kaynaklar normal çalışır.',
  },
  {
    q: 'İçerikler nereden geliyor?',
    a: 'Özgürce İzle hiçbir içerik barındırmaz; herkese açık sayfaları senin cihazında okuyan bir istemcidir. Bu sayfadaki görseller, açık lisanslı Blender filmlerinden (Sintel, Tears of Steel, Big Buck Bunny) karelerle hazırlanmış örnek ekranlardır.',
  },
];

const PLATFORM_ICON: Record<Platform, IconType> = {
  windows: WindowsLogo,
  mac: AppleLogo,
  linux: LinuxLogo,
  android: AndroidLogo,
};

/** Sitenin bütün bölümleri aynı genişlikte ortalanır. */
function Band({children, top = 10, bottom = 10}: {children: React.ReactNode; top?: 0 | 4 | 6 | 8 | 10; bottom?: 0 | 4 | 6 | 8 | 10}) {
  return (
    <Section variant="transparent" width="100%" maxWidth={PAGE_WIDTH} paddingInline={8} paddingBlockStart={top} paddingBlockEnd={bottom}>
      {children}
    </Section>
  );
}

function Screenshot({name, alt, ratio = 16 / 9, priority = false}: {name: string; alt: string; ratio?: number; priority?: boolean}) {
  return (
    <Card padding={0} elevation="high" width="100%">
      <AspectRatio ratio={ratio} fit="cover">
        <img src={shot(name)} alt={alt} loading={priority ? 'eager' : 'lazy'} decoding="async" />
      </AspectRatio>
    </Card>
  );
}

/** Vitrin: ekranlar kendiliğinden döner; altındaki seçiciyle istenen ekran açılır. */
function HeroScreens() {
  const [active, setActive] = useState(SCREENS[0].id);
  const [isPaused, setIsPaused] = useState(false);

  useEffect(() => {
    if (isPaused) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) return;
    const timer = window.setInterval(() => {
      setActive(current => SCREENS[(SCREENS.findIndex(s => s.id === current) + 1) % SCREENS.length].id);
    }, ROTATE_MS);
    return () => window.clearInterval(timer);
  }, [isPaused]);

  const screen = SCREENS.find(s => s.id === active) ?? SCREENS[0];
  return (
    <VStack gap={4} hAlign="center" width="100%">
      <Screenshot key={screen.id} name={screen.id} alt={screen.alt} priority />
      <HStack gap={1} hAlign="center" wrap="wrap" role="group" aria-label="Gösterilen ekran">
        {SCREENS.map(s => (
          <Button
            key={s.id}
            label={s.label}
            size="sm"
            variant={s.id === active ? 'secondary' : 'ghost'}
            aria-pressed={s.id === active}
            onClick={() => {
              setActive(s.id);
              setIsPaused(true);
            }}
          />
        ))}
      </HStack>
    </VStack>
  );
}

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
                <HStack gap={2} vAlign="center">
                  <img src={`${BASE}logo.svg`} alt="" width={28} height={28} />
                  <Heading level={4} weight="bold">
                    Özgürce İzle
                  </Heading>
                </HStack>
              </Link>
            }
            endContent={
              <HStack gap={2}>
                <Button label="Özellikler" variant="ghost" href="#ozellikler" />
                <Button label="SSS" variant="ghost" href="#sss" />
                <Button label="İndir" variant="primary" href="#indir" icon={<Icon icon={DownloadSimple} />} />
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
            {/* Vitrin */}
            <Band top={10} bottom={8}>
              <VStack gap={8} hAlign="center">
                <VStack gap={6} hAlign="center">
                  <HStack gap={2} hAlign="center" wrap="wrap">
                    {version && <Token label={`Yeni: ${version}`} size="sm" color="red" />}
                    <Token label="Ücretsiz • Reklamsız • Açık kaynak" size="sm" />
                  </HStack>
                  <VStack gap={3} hAlign="center">
                    <Heading level={1} type="display-1" justify="center" textWrap="balance">
                      Film ve diziler, tek uygulamada. Özgürce.
                    </Heading>
                    <Text type="body" color="secondary" justify="center" textWrap="balance">
                      Onlarca kaynakta aynı anda arar, çalışanı bulur ve reklamsız oynatır. Bilgisayarında, telefonunda,
                      tabletinde ve televizyonunda.
                    </Text>
                  </VStack>
                  <HStack gap={3} hAlign="center" wrap="wrap">
                    <Button
                      label={primary ? `${primary.platformName} için indir` : 'Hemen indir'}
                      variant="primary"
                      size="lg"
                      href={primary?.url ?? '#indir'}
                      icon={<Icon icon={DownloadSimple} />}
                    />
                    <Button label="Tüm platformlar" variant="secondary" size="lg" href="#indir" icon={<Icon icon={Play} />} />
                  </HStack>
                  <HStack gap={3} hAlign="center" vAlign="center">
                    {(['windows', 'mac', 'linux', 'android'] as Platform[]).map(p => (
                      <Icon key={p} icon={PLATFORM_ICON[p]} color="secondary" />
                    ))}
                    <Icon icon={Television} color="secondary" />
                  </HStack>
                </VStack>
                <HeroScreens />
              </VStack>
            </Band>

            {/* Rakamlar */}
            <Band top={4} bottom={4}>
              <Grid columns={{minWidth: 200, max: 4}} gap={4}>
                {STATS.map(s => (
                  <Card key={s.label} variant="muted" padding={6} height="100%">
                    <VStack gap={1}>
                      <Heading level={2} type="display-2" color="accent">
                        {s.value}
                      </Heading>
                      <Text color="secondary">{s.label}</Text>
                    </VStack>
                  </Card>
                ))}
              </Grid>
            </Band>

            {/* Görselli tanıtım */}
            <Band top={10} bottom={4}>
              <VStack gap={2} hAlign="center">
                <Heading level={2} type="display-3" justify="center" id="ozellikler">
                  İzlemeye odaklan, gerisini uygulama halletsin
                </Heading>
                <Text color="secondary" justify="center" textWrap="balance">
                  Kaynak aramak, bozuk linkle uğraşmak ya da reklam kapatmak yok.
                </Text>
              </VStack>
            </Band>
            {SHOWCASE.map((row, i) => {
              const image = <Screenshot name={row.shot} alt={row.title} />;
              const copy = (
                <VStack gap={4}>
                    <HStack gap={2} vAlign="center">
                      <Icon icon={row.icon} color="accent" />
                      <Text weight="bold" color="accent">
                        {row.kicker}
                      </Text>
                    </HStack>
                    <Heading level={3} type="display-3">
                      {row.title}
                    </Heading>
                    <Text color="secondary">{row.text}</Text>
                    <List>
                      {row.points.map(p => (
                        <ListItem key={p} label={p} startContent={<Icon icon={Sparkle} size="sm" color="accent" />} />
                      ))}
                    </List>
                </VStack>
              );
              return (
                <Band key={row.shot} top={8} bottom={8}>
                  <Grid columns={{minWidth: 340, max: 2}} gap={10} align="center">
                    {i % 2 === 0 ? (
                      <>
                        {image}
                        {copy}
                      </>
                    ) : (
                      <>
                        {copy}
                        {image}
                      </>
                    )}
                  </Grid>
                </Band>
              );
            })}

            {/* Telefon ve tablet */}
            <Band top={10} bottom={10}>
              <Card variant="muted" padding={8}>
                <HStack gap={10} vAlign="center" wrap="wrap" hAlign="center">
                  <StackItem size="fill">
                    <VStack gap={4} maxWidth={480}>
                      <HStack gap={2} vAlign="center">
                        <Icon icon={DeviceMobile} color="accent" />
                        <Text weight="bold" color="accent">
                          Telefon ve tablet
                        </Text>
                      </HStack>
                      <Heading level={3} type="display-3">
                        Cebinde de aynı rahatlık
                      </Heading>
                      <Text color="secondary">
                        Aynı uygulama telefonda dokunmaya göre düzenlenir: büyük düğmeler, kaydırılan raflar, yatay
                        çevirince tam ekran oynatıcı. İndirdiğin bölümleri internetsiz izleyebilirsin.
                      </Text>
                      <HStack>
                        <Button label="Android için indir" variant="primary" href="#indir" icon={<Icon icon={AndroidLogo} />} />
                      </HStack>
                    </VStack>
                  </StackItem>
                  <HStack gap={4} hAlign="center">
                    <Card padding={0} elevation="high" width={220}>
                      <AspectRatio ratio={390 / 844} fit="cover">
                        <img src={shot('mobile')} alt="Telefonda ana sayfa" loading="lazy" />
                      </AspectRatio>
                    </Card>
                    <Card padding={0} elevation="high" width={220}>
                      <AspectRatio ratio={390 / 844} fit="cover">
                        <img src={shot('mobile-detail')} alt="Telefonda dizi sayfası" loading="lazy" />
                      </AspectRatio>
                    </Card>
                  </HStack>
                </HStack>
              </Card>
            </Band>

            {/* Galeri */}
            <Band top={4} bottom={10}>
              <VStack gap={4}>
                <Heading level={2} type="display-3">
                  Ekran ekran Özgürce İzle
                </Heading>
                <Carousel gap={4} hasSnap aria-label="Uygulama ekranları">
                  {SCREENS.map(s => (
                    <Card key={s.id} padding={0} width={520}>
                      <VStack gap={0}>
                        <AspectRatio ratio={16 / 9} fit="cover">
                          <img src={shot(s.id)} alt={s.alt} loading="lazy" />
                        </AspectRatio>
                        <Section variant="transparent" padding={4}>
                          <Text weight="bold">{s.label}</Text>
                        </Section>
                      </VStack>
                    </Card>
                  ))}
                </Carousel>
              </VStack>
            </Band>

            {/* Kısa özellikler */}
            <Band top={0} bottom={10}>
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
            </Band>

            {/* İndir */}
            <Band top={4} bottom={4}>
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
                  <Text type="supporting" color="secondary" justify="center" textWrap="balance">
                    Eski sürümden geçiyorsan yeni APK’yı mevcut uygulamanın üstüne kur, kaldırma: izlediklerin ve
                    listelerin korunur.
                  </Text>
                  <Link href={RELEASES_URL} isExternalLink>
                    Bütün sürümler ve dosyalar
                  </Link>
                </VStack>
              </Card>
            </Band>

            {/* Android TV */}
            <Band top={10} bottom={10}>
              <HStack gap={8} vAlign="center" wrap="wrap" hAlign="center">
                <StackItem size="fill">
                  <VStack gap={3} maxWidth={520}>
                    <HStack>
                      <Token label="Android TV" size="sm" color="red" />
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
            </Band>

            {/* SSS */}
            <Band top={4} bottom={10}>
              <VStack gap={6} hAlign="center">
                <Heading level={2} type="display-3" justify="center" id="sss">
                  Sık sorulanlar
                </Heading>
                <Card padding={2} width="100%" maxWidth={820}>
                  <VStack gap={0}>
                    {FAQ.map((f, i) => (
                      <VStack key={f.q} gap={0}>
                        {i > 0 && <Divider />}
                        <Section variant="transparent" padding={4}>
                          <Collapsible defaultIsOpen={i === 1} trigger={<Text weight="bold">{f.q}</Text>}>
                            <Text color="secondary">{f.a}</Text>
                          </Collapsible>
                        </Section>
                      </VStack>
                    ))}
                  </VStack>
                </Card>
              </VStack>
            </Band>

            {/* Birlikte İzle */}
            <Band top={0} bottom={10}>
              <Card padding={0} elevation="low">
                <Grid columns={{minWidth: 260, max: 2}} gap={0} align="center">
                  <AspectRatio ratio={1200 / 630} fit="cover">
                    <img src="https://birlikteizlee.com/opengraph-image" alt="Birlikte İzle" loading="lazy" />
                  </AspectRatio>
                  <Section variant="transparent" padding={8}>
                    <VStack gap={4}>
                      <HStack gap={2}>
                        <Token label="Kardeş proje" size="sm" color="red" />
                        <Token label="Ücretsiz" size="sm" />
                      </HStack>
                      <Heading level={2} type="display-3">
                        Arkadaşınla aynı anda izle
                      </Heading>
                      <Text color="secondary">
                        Birlikte İzle, Özgürce İzle’nin oynatıcısını kullanan kardeş projemiz. Uzaktaki arkadaşınla
                        YouTube’u aynı saniyede izle, ekranını paylaş, sesli sohbet et. Kurulum yok, tarayıcıdan çalışır.
                      </Text>
                      <HStack gap={3} wrap="wrap">
                        <Button
                          label="birlikteizlee.com’a git"
                          variant="secondary"
                          href={BIRLIKTE_URL}
                          target="_blank"
                          icon={<Icon icon={UsersThree} />}
                        />
                      </HStack>
                    </VStack>
                  </Section>
                </Grid>
              </Card>
            </Band>

            {/* Katkı */}
            <Band top={0} bottom={10}>
              <Card padding={8} variant="muted">
                <VStack gap={4} hAlign="center">
                  <Icon icon={Code} size="lg" color="accent" />
                  <Heading level={2} type="display-3" justify="center">
                    Birlikte geliştirelim
                  </Heading>
                  <Text color="secondary" justify="center" textWrap="balance">
                    Hata bildir, yeni bir kaynak ekle ya da arayüzü iyileştir. Rust, React ve Tauri ile yazıldı; her Pull
                    Request’e açığız.
                  </Text>
                  <HStack gap={3} hAlign="center" wrap="wrap">
                    <Button
                      label="Katkı rehberi"
                      variant="primary"
                      href={`${REPO_URL}/blob/main/CONTRIBUTING.md`}
                      icon={<Icon icon={GithubLogo} />}
                    />
                    <Button label="Hata bildir" variant="secondary" href={`${REPO_URL}/issues/new/choose`} icon={<Icon icon={Bug} />} />
                  </HStack>
                </VStack>
              </Card>
            </Band>

            {/* Alt bilgi */}
            <Divider />
            <Band top={6} bottom={6}>
              <VStack gap={2} hAlign="center">
                <Text type="supporting" color="secondary" justify="center" textWrap="balance">
                  Özgürce İzle hiçbir içerik barındırmaz ve yayınlamaz; yalnızca herkese açık sayfaları cihazında okuyan bir
                  istemcidir. İçeriklerin hakları sahiplerine aittir. Bu sayfadaki örnek ekranlarda açık lisanslı Blender
                  filmlerinden (CC BY, Blender Foundation) kareler kullanılmıştır.
                </Text>
                <HStack gap={3} hAlign="center" wrap="wrap">
                  <Link href={REPO_URL}>GitHub</Link>
                  <Link href={`${REPO_URL}/blob/main/LICENSE`}>MIT lisansı</Link>
                  <Link href={RELEASES_URL}>Sürümler</Link>
                  <Link href={BIRLIKTE_URL}>Birlikte İzle</Link>
                </HStack>
              </VStack>
            </Band>
          </VStack>
        </LayoutContent>
      }
    />
  );
}
