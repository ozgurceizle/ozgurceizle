import {useEffect, useId, useState} from 'react';
import type {ReactNode} from 'react';
import type {IconType} from '@astryxdesign/core/Icon';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Text, Heading} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {Icon} from '@astryxdesign/core/Icon';
import {Section} from '@astryxdesign/core/Section';
import {Link} from '@astryxdesign/core/Link';
import {useMediaQuery} from '@astryxdesign/core/hooks';
import {AndroidLogo, AppleLogo, ArrowRight, DeviceMobile, DownloadSimple, GithubLogo, LinuxLogo, WindowsLogo} from '@phosphor-icons/react';

import {REPO_URL, RELEASES_URL, detectPlatform, useIsArm, useLatestRelease} from './release';
import type {DownloadLink, Platform} from './release';
import css from './landing.module.css';

const BASE = import.meta.env.BASE_URL;
const PAGE_WIDTH = 1216;
const IMG = 'https://image.tmdb.org/t/p';

const PLATFORM_ICON: Record<Platform, IconType> = {
  windows: WindowsLogo,
  mac: AppleLogo,
  linux: LinuxLogo,
  android: AndroidLogo,
};

/** scripts/site-trending.mjs'in derleme sırasında TMDB'den yazdığı liste. */
interface TrendingItem {
  id: number;
  type: 'movie' | 'tv';
  title: string;
  year: string;
  rating: number;
  poster: string;
  backdrop: string;
  width?: number;
}
interface Trending {
  hero: TrendingItem | null;
  items: TrendingItem[];
}

function useTrending(): Trending | null {
  const [data, setData] = useState<Trending | null>(null);
  useEffect(() => {
    let alive = true;
    fetch(`${BASE}trending.json`)
      .then(r => (r.ok ? r.json() : null))
      .then((d: Trending | null) => {
        if (alive && d) setData(d);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return data;
}

const STEPS: {no: string; title: string; text: string}[] = [
  {no: '01', title: 'Ara', text: 'Bir ad yaz. Yirmiden fazla sitede aynı anda aranır, sonuçlar tek listede gelir.'},
  {no: '02', title: 'Seç', text: 'Bozuk yayınlar elenir. Kalanlar dublaj, altyazı ve kaliteyle sıralanır.'},
  {no: '03', title: 'İzle', text: 'Reklamsız oynatıcı. Kaldığın yeri hatırlar, sıradaki bölüme kendisi geçer.'},
];

const EXTRAS: {title: string; text: string}[] = [
  {title: 'Telefon kumanda olur', text: 'TV’deki QR kodu okut: telefonun kumanda, fare ve klavyeye dönüşür.'},
  {title: 'Kendini günceller', text: 'Yeni sürüm arka planda iner; geçmişin ve listelerin yerinde kalır.'},
  {title: 'Her şey cihazında', text: 'Reklam ve takip yok; hesap isteğe bağlı, kayıtların şifreli eşitlenir. Kodun tamamı GitHub’da, MIT lisansıyla.'},
];

const DEVICES_URL = `${REPO_URL}/blob/main/docs/her-cihaz.md`;

const FAQ: {q: string; a: string}[] = [
  {q: 'Ücretli mi, hesap gerekiyor mu?', a: 'Hayır. Ücretsizdir ve reklam göstermez. Hesap isteğe bağlıdır: yalnız cihazların arasında eşitleme içindir, e-posta ve şifre istemez. Kodun tamamı açık kaynaktır.'},
  {
    q: 'Güncellerken izlediklerim gider mi?',
    a: 'Gitmez. Yeni sürümü mevcut uygulamanın üstüne kur, kaldırma. v2’den sonra güncellemeler zaten uygulama içinden gelir.',
  },
  {
    q: 'iPhone’da, iPad’de ya da oyun konsolunda çalışır mı?',
    a: 'Uygulaması yok, tarayıcıdan açılır. Evdeki Android telefonda ya da bilgisayarda Özgürce İzle açık olur; öbür cihaz aynı ağda onun adresini açar ve 6 haneli kodla bağlanır. Açık cihaz kapanırsa izleme durur. Yeni geldi, bu cihazlarda henüz denenmedi.',
  },
  {
    q: 'Debrid nedir, gerekli mi?',
    a: 'Gerekli değil. Real-Debrid, AllDebrid ya da Premiumize hesabın varsa anahtarını Ayarlar’a girersin; listeye hızlı, doğrudan kaynaklar eklenir.',
  },
  {
    q: 'Bazı kaynaklar neden yurt dışında çalışmıyor?',
    a: 'Bazı siteler yalnızca Türkiye’den gelen isteklere içerik verir. Türkiye’den kullanırken normal çalışır.',
  },
  {
    q: 'İçerikler nereden geliyor?',
    a: 'Özgürce İzle hiçbir içerik barındırmaz; herkese açık sayfaları senin cihazında okuyan bir istemcidir. Afişler ve bilgiler TMDB’den gelir.',
  },
];

/** Sayfa sütunu: her bölüm aynı genişlikte ortalanır, dar ekranda kenar boşluğu küçülür. */
function Column({children, top = 10, bottom = 10, id}: {children: ReactNode; top?: 0 | 4 | 6 | 8 | 10; bottom?: 0 | 4 | 6 | 8 | 10; id?: string}) {
  const isNarrow = useMediaQuery('(max-width: 720px)', false);
  return (
    <Section
      id={id}
      variant="transparent"
      width="100%"
      maxWidth={PAGE_WIDTH}
      paddingInline={isNarrow ? 4 : 8}
      paddingBlockStart={top}
      paddingBlockEnd={bottom}
    >
      {children}
    </Section>
  );
}

/** SSS satırı: yükseklik akarak açılır, artı işareti çarpıya döner. */
function FaqItem({no, q, a, isOpen, onToggle}: {no: number; q: string; a: string; isOpen: boolean; onToggle: () => void}) {
  const id = useId();
  return (
    <section className={css.faq} data-open={isOpen ? '' : undefined}>
      <button type="button" className={css.faqButton} aria-expanded={isOpen} aria-controls={id} onClick={onToggle}>
        <span className={css.faqNo}>{String(no).padStart(2, '0')}</span>
        <span>{q}</span>
        <span className={css.faqMark} aria-hidden="true" />
      </button>
      <section id={id} className={css.faqPanel} role="region" aria-hidden={!isOpen}>
        <section className={css.faqInner}>
          <section className={css.faqText}>
            <Text color="secondary">{a}</Text>
          </section>
        </section>
      </section>
    </section>
  );
}

export default function Landing() {
  const release = useLatestRelease();
  const platform = detectPlatform();
  const platformLinks = release.downloads.find(d => d.platform === platform)?.links ?? [];
  const isArm = useIsArm();
  // ARM'lı Linux x64 dosyayı açamaz. ARM'lı Windows açar: ARM paketi denenene dek orada x64 önde kalır.
  const primary = (platform === 'linux' && isArm && platformLinks.find(l => l.isArm)) || platformLinks[0];
  // Tarayıcı, Mac'in işlemcisini güvenilir biçimde söylemez: iki dosya da vitrinde durur.
  const secondary = platform === 'mac' ? platformLinks[1] : undefined;
  /** Sayfadaki sürümden eski bir dosya veriliyorsa düğme bunu söyler. */
  const withVersion = (label: string, link?: DownloadLink) =>
    link?.version && link.version !== release.version ? `${label} · v${link.version}` : label;
  const version = release.version ? `v${release.version}` : null;
  const isNarrow = useMediaQuery('(max-width: 720px)', false);
  const trending = useTrending();
  const hero = trending?.hero ?? null;
  const [heroLoaded, setHeroLoaded] = useState(false);
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  return (
    <VStack gap={0} hAlign="center" className={css.page}>
      {/* Üst çubuk */}
      <header className={css.bar}>
        <VStack hAlign="center">
          <Column top={0} bottom={0}>
            <HStack gap={4} vAlign="center" paddingBlock={3}>
              <a href={BASE} aria-label="Özgürce İzle ana sayfa" className={css.brand}>
                <img src={`${BASE}logo.svg`} alt="" width={26} height={26} />
                <Text weight="bold">Özgürce İzle</Text>
              </a>
              <StackItem size="fill" />
              {!isNarrow && (
                <HStack gap={1}>
                  <Button label="Nasıl çalışır" variant="ghost" href="#nasil" />
                  <Button label="SSS" variant="ghost" href="#sss" />
                  <Button label="GitHub" variant="ghost" href={REPO_URL} icon={<Icon icon={GithubLogo} />} />
                </HStack>
              )}
              <Button label="İndir" variant="primary" href="#indir" icon={<Icon icon={DownloadSimple} />} />
            </HStack>
          </Column>
        </VStack>
      </header>

      {/* Vitrin: haftanın popüler yapımlarından birinin 4K arka planı */}
      <section className={css.hero}>
        {hero && (
          <img
            className={css.heroImage}
            src={`${IMG}/original${hero.backdrop}`}
            srcSet={`${IMG}/w1280${hero.backdrop} 1280w, ${IMG}/original${hero.backdrop} ${hero.width ?? 3840}w`}
            sizes="100vw"
            alt=""
            fetchPriority="high"
            decoding="async"
            data-loaded={heroLoaded ? '' : undefined}
            onLoad={() => setHeroLoaded(true)}
          />
        )}
        <VStack hAlign="center">
          <Column top={isNarrow ? 0 : 10} bottom={10}>
            <VStack gap={6} maxWidth={720}>
              <HStack gap={3} vAlign="center">
                <img className={css.ticket} src={`${BASE}ticket.gif`} alt="" width={64} height={64} />
                <Text weight="bold" color="accent">
                  Açık kaynak film ve dizi uygulaması{version ? ` · ${version}` : ''}
                </Text>
              </HStack>
              <h1 className={css.heroTitle}>
                Film ve diziler.
                <br />
                <em>Özgürce.</em>
              </h1>
              <Text type="large" color="secondary" className={css.lede}>
                Onlarca sitede aynı anda arar, çalışan kaynağı bulur, reklamsız oynatır. Bilgisayarında, telefonunda ve
                televizyonunda.
              </Text>
              <HStack gap={3} wrap="wrap" vAlign="center">
                <Button
                  label={
                    primary
                      ? withVersion(`${primary.platformName} için indir${secondary ? ' (Apple Silicon)' : primary.isArm ? ' (ARM)' : ''}`, primary)
                      : platform
                        ? 'Ücretsiz indir'
                        : 'Bu cihazda nasıl açılır?'
                  }
                  variant="primary"
                  size="lg"
                  href={primary?.url ?? (platform ? '#indir' : '#cihazlar')}
                  icon={platform ? <Icon icon={DownloadSimple} /> : undefined}
                />
                {secondary && (
                  <Button label={withVersion('Intel Mac', secondary)} variant="secondary" size="lg" href={secondary.url} />
                )}
                <Button label="Diğer platformlar" variant="ghost" size="lg" href="#indir" endContent={<Icon icon={ArrowRight} />} />
              </HStack>
              <Text type="supporting" color="secondary">
                Windows · macOS · Linux · Android · Android TV
                {hero ? ` — Vitrinde: ${hero.title}${hero.year ? ` (${hero.year})` : ''}` : ''}
              </Text>
            </VStack>
          </Column>
        </VStack>
      </section>

      {/* Bu hafta popüler (TMDB) */}
      {trending && trending.items.length > 0 && (
        <Column top={4} bottom={10}>
          <VStack gap={4}>
            <HStack gap={3} vAlign="end">
              <StackItem size="fill">
                <Heading level={2}>Bu hafta popüler</Heading>
              </StackItem>
              <Text type="supporting" color="secondary">
                TMDB
              </Text>
            </HStack>
            <section className={css.rail} aria-label="Bu hafta popüler yapımlar" tabIndex={0}>
              {trending.items.map(item => (
                <figure key={`${item.type}-${item.id}`} className={css.poster}>
                  <img src={`${IMG}/w342${item.poster}`} alt={item.title} loading="lazy" decoding="async" width={342} height={513} />
                  <figcaption>
                    <Text weight="semibold" maxLines={1}>
                      {item.title}
                    </Text>
                    <Text type="supporting" color="secondary">
                      {[item.type === 'tv' ? 'Dizi' : 'Film', item.year, item.rating ? `★ ${item.rating}` : ''].filter(Boolean).join(' · ')}
                    </Text>
                  </figcaption>
                </figure>
              ))}
            </section>
          </VStack>
        </Column>
      )}

      {/* Ara · Seç · İzle */}
      <Column top={10} bottom={10} id="nasil">
        <VStack gap={6}>
          <h2 className={css.sectionTitle}>Ara, seç, izle.</h2>
          <section className={css.steps}>
            {STEPS.map(s => (
              <section key={s.no} className={css.step}>
                <VStack gap={2}>
                  <span className={css.stepNo}>{s.no}</span>
                  <Heading level={3}>{s.title}</Heading>
                  <Text color="secondary">{s.text}</Text>
                </VStack>
              </section>
            ))}
          </section>
        </VStack>
      </Column>

      {/* Ayrıca */}
      <Column top={4} bottom={10}>
        <VStack gap={0}>
          {EXTRAS.map(e => (
            <section key={e.title} className={css.row}>
              <Heading level={3}>{e.title}</Heading>
              <Text color="secondary">{e.text}</Text>
            </section>
          ))}
        </VStack>
      </Column>

      {/* İndir */}
      <Column top={10} bottom={10} id="indir">
        <VStack gap={6}>
          <VStack gap={3} maxWidth={640}>
            <h2 className={css.sectionTitle}>İndir. Ücretsiz, her zaman.</h2>
            <Text color="secondary">
              {version
                ? `En son sürüm ${version}. Kurduktan sonra yeni sürümler kendiliğinden gelir.`
                : 'Kurduktan sonra yeni sürümler kendiliğinden gelir.'}
            </Text>
          </VStack>
          <VStack gap={0}>
            {release.downloads.map(d => (
              <section key={d.platform} className={css.row}>
                <HStack gap={3} vAlign="center">
                  <Icon icon={PLATFORM_ICON[d.platform]} size="lg" />
                  <VStack gap={0.5}>
                    <Heading level={3}>{d.title}</Heading>
                    <Text type="supporting" color="secondary">
                      {d.subtitle}
                    </Text>
                  </VStack>
                </HStack>
                <HStack gap={2} wrap="wrap">
                  {d.links.map((l, i) => (
                    <Button
                      key={l.label}
                      label={withVersion(l.label, l)}
                      variant={i === 0 ? 'primary' : 'secondary'}
                      href={l.url}
                      icon={i === 0 ? <Icon icon={DownloadSimple} /> : undefined}
                    />
                  ))}
                </HStack>
              </section>
            ))}
            <section id="cihazlar" className={css.row}>
              <HStack gap={3} vAlign="center">
                <Icon icon={DeviceMobile} size="lg" />
                <VStack gap={0.5}>
                  <Heading level={3}>Öbür cihazlar</Heading>
                  <Text type="supporting" color="secondary">
                    iPhone, iPad, Xbox, PlayStation 4, Chromebook, yeni Fire TV Stick
                  </Text>
                </VStack>
              </HStack>
              <HStack>
                <Button label="Tarayıcıdan nasıl açılır?" variant="secondary" href={DEVICES_URL} />
              </HStack>
            </section>
          </VStack>
          <Text type="supporting" color="secondary">
            Öbür cihazlarda kurulum yok. Evdeki Android telefonda ya da bilgisayarda Özgürce İzle açık kalır, öbür cihaz aynı
            ağda onun adresini tarayıcıda açar. Bu yol ve ARM paketleri yeni, gerçek cihazlarda henüz denenmedi.
          </Text>
          <Text type="supporting" color="secondary">
            Televizyona kurmak için APK’yı USB bellekle ya da “Send Files to TV” ile aktar, dosya yöneticisinden aç. Eski
            sürümden geçiyorsan üstüne kur, kaldırma.{' '}
            <Link href={RELEASES_URL} isExternalLink>
              Bütün sürümler
            </Link>
          </Text>
          <Text type="supporting" color="secondary">
            Samsung ve LG televizyonlar için deneysel paketler de var; gerçek TV’de henüz denenmedi. Evde açık bir telefon ya da
            bilgisayar ve elle kurulum gerekir.{' '}
            <Link href={`${REPO_URL}/blob/main/docs/diger-televizyonlar.md`} isExternalLink>
              Nasıl kurulur?
            </Link>
          </Text>
        </VStack>
      </Column>

      {/* SSS */}
      <Column top={10} bottom={10} id="sss">
        <VStack gap={6} maxWidth={820}>
          <h2 className={css.sectionTitle}>Sık sorulanlar</h2>
          <VStack gap={0}>
            {FAQ.map((f, i) => (
              <FaqItem key={f.q} no={i + 1} q={f.q} a={f.a} isOpen={openFaq === i} onToggle={() => setOpenFaq(openFaq === i ? null : i)} />
            ))}
          </VStack>
        </VStack>
      </Column>

      {/* Alt bilgi */}
      <Column top={8} bottom={8}>
        <VStack gap={4}>
          <HStack gap={4} wrap="wrap" vAlign="center">
            <StackItem size="fill">
              <Text weight="bold">Özgürce İzle</Text>
            </StackItem>
            <Link href="yasal.html">Yasal metinler</Link>
            <Link href="yasal.html#gizlilik">Gizlilik</Link>
            <Link href={REPO_URL}>GitHub</Link>
            <Link href={`${REPO_URL}/blob/main/CONTRIBUTING.md`}>Katkı</Link>
            <Link href={`${REPO_URL}/issues/new/choose`}>Hata bildir</Link>
          </HStack>
          <Text type="supporting" color="secondary">
            Özgürce İzle hiçbir içerik barındırmaz ve yayınlamaz; herkese açık sayfaları cihazında okuyan bir istemcidir.
            İçeriklerin hakları sahiplerine aittir. Afiş ve bilgiler TMDB API’sinden alınır; bu ürün TMDB tarafından
            onaylanmamış ya da sertifikalandırılmamıştır. MIT lisansı.
          </Text>
        </VStack>
      </Column>
    </VStack>
  );
}
