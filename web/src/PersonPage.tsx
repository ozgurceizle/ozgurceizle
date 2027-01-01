import {useMemo, useState} from 'react';
import {Dialog} from '@astryxdesign/core/Dialog';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Rail} from './Rail';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Token} from '@astryxdesign/core/Token';
import {Button} from '@astryxdesign/core/Button';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Icon} from '@astryxdesign/core/Icon';
import {TabList, Tab} from '@astryxdesign/core/TabList';
import {List, ListItem} from '@astryxdesign/core/List';
import {Spinner} from '@astryxdesign/core/Spinner';
import {Center} from '@astryxdesign/core/Center';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {Link} from '@astryxdesign/core/Link';
import {useMediaQuery} from '@astryxdesign/core/hooks';
import {ArrowLeft, Bell, BellRinging, User, X} from '@phosphor-icons/react';
import {useToast} from '@astryxdesign/core/Toast';
import {toggleFollowPerson, useIsFollowingPerson} from './personFollow';

import type {MediaItem} from './api';
import {ozellikVar} from './kopruModu';
import {tmdbImage} from './artwork';
import {ageOf, departmentName, formatDate, useTmdbPerson} from './tmdbData';
import type {PersonCredit, TmdbPerson} from './tmdbData';
import {TmdbTitleCard, matchCatalog} from './TmdbCards';
import type {TmdbTitle} from './TmdbCards';
import styles from './detail.module.css';
import {useMorph} from './useMorph';

type CreditTab = 'all' | 'movie' | 'tv' | 'crew';
/** Filmografide bir seferde gösterilen satır sayısı. */
const FILMOGRAPHY_PAGE = 60;

/** Oyuncu / yönetmen sayfası: fotoğraf, biyografi, bilinen işleri, filmografi. */
export function PersonPage({
  pageKey,
  id,
  catalog,
  canGoBack,
  onBack,
  onClose,
  onOpenTitle,
}: {
  pageKey?: number;
  id: number;
  catalog: MediaItem[];
  canGoBack: boolean;
  onBack: () => void;
  onClose: () => void;
  onOpenTitle: (title: TmdbTitle) => void;
}) {
  const person = useTmdbPerson(id);
  const morph = useMorph({
    pageKey,
    scroller: `.${styles.page}`,
    onPull: () => (canGoBack ? morph.close(onBack) : close()),
    isPullWhole: !canGoBack,
  });
  const close = () => morph.close(onClose, true);
  return (
    <Dialog
      ref={morph.ref}
      isOpen
      variant="fullscreen"
      padding={0}
      aria-label={person.status === 'ready' ? person.data.name : 'Kişi'}
      onOpenChange={open => !open && close()}>
      <VStack gap={0} className={styles.page}>
        <HStack gap={2} justify="between" padding={4}>
          {canGoBack ? (
            <IconButton label="Geri" tooltip="Geri" variant="secondary" icon={<Icon icon={ArrowLeft} />} onClick={() => morph.close(onBack)} />
          ) : (
            <span />
          )}
          <IconButton label="Kapat" tooltip="Kapat (Esc)" variant="secondary" icon={<Icon icon={X} />} onClick={close} />
        </HStack>
        {person.status === 'loading' ? (
          <Center padding={10}>
            <Spinner size="lg" label="Kişi bilgileri getiriliyor" />
          </Center>
        ) : person.status === 'ready' ? (
          <PersonBody person={person.data} catalog={catalog} onOpenTitle={onOpenTitle} />
        ) : (
          <EmptyState
            title="Kişi bilgileri alınamadı"
            description={person.status === 'error' ? person.error : ozellikVar('anahtarlar') ? 'TMDB anahtarı gerekli: Ayarlar → Görseller (TMDB).' : 'Biraz sonra yeniden dene.'}
          />
        )}
      </VStack>
    </Dialog>
  );
}

function PersonBody({person, catalog, onOpenTitle}: {person: TmdbPerson; catalog: MediaItem[]; onOpenTitle: (t: TmdbTitle) => void}) {
  const isNarrow = useMediaQuery('(max-width: 760px)', false);
  const [isBioOpen, setIsBioOpen] = useState(false);
  const [tab, setTab] = useState<CreditTab>('all');
  const showToast = useToast();
  const isFollowing = useIsFollowingPerson(person.id);
  const age = ageOf(person.birthday, person.deathday);
  const photo = tmdbImage(person.profilePath, 'h632');

  const credits = useMemo(
    () => person.credits.map(c => ({...c, match: matchCatalog(catalog, toTitle(c))})),
    [person.credits, catalog],
  );
  // Bilinen işleri: kişinin ana alanındaki, en çok oy almış yapımlar (talk show'lar elendi).
  const knownFor = useMemo(() => {
    const main = credits.filter(c => (person.knownFor === 'Oyunculuk' ? c.department === 'Acting' : c.department !== 'Acting'));
    return [...(main.length ? main : credits)]
      .filter(c => c.voteCount > 0)
      .sort((a, b) => Number(!!b.match) - Number(!!a.match) || b.voteCount - a.voteCount)
      .slice(0, 16);
  }, [credits, person.knownFor]);
  const filtered = useMemo(() => {
    const list = credits.filter(c =>
      tab === 'all' ? true : tab === 'crew' ? c.department !== 'Acting' : c.type === tab && c.department === 'Acting',
    );
    return list.sort((a, b) => (b.year ?? '9999').localeCompare(a.year ?? '9999') || b.popularity - a.popularity);
  }, [credits, tab]);
  // Sayılar tek geçişte ve yalnızca künye değişince hesaplanır (sekme / biyografi açılınca değil).
  const counts = useMemo(() => {
    const out = {movie: 0, tv: 0, crew: 0, inApp: 0};
    for (const c of credits) {
      if (c.department !== 'Acting') out.crew += 1;
      else if (c.type === 'movie') out.movie += 1;
      else if (c.type === 'tv') out.tv += 1;
      if (c.match) out.inApp += 1;
    }
    return out;
  }, [credits]);
  // Uzun filmografiler (yüzlerce satır) bir kerede çizilmesin: parça parça açılır.
  const [shown, setShown] = useState(FILMOGRAPHY_PAGE);
  const visible = filtered.length > shown ? filtered.slice(0, shown) : filtered;

  const links = (
    [
      ['IMDb', person.imdbId ? `https://www.imdb.com/name/${person.imdbId}/` : null],
      ['Instagram', person.instagramId ? `https://www.instagram.com/${person.instagramId}/` : null],
      ['X', person.twitterId ? `https://x.com/${person.twitterId}` : null],
      ['Facebook', person.facebookId ? `https://www.facebook.com/${person.facebookId}` : null],
      ['Web sitesi', person.homepage],
      ['TMDB', `https://www.themoviedb.org/person/${person.id}`],
    ] as Array<[string, string | null]>
  ).filter((link): link is [string, string] => !!link[1]);

  const facts: Array<[string, string | null]> = [
    ['Bilinen alanı', person.knownFor || null],
    ['Doğum', person.birthday ? `${formatDate(person.birthday)}${age !== null && !person.deathday ? ` (${age} yaşında)` : ''}` : null],
    ['Ölüm', person.deathday ? `${formatDate(person.deathday)}${age !== null ? ` (${age} yaşında)` : ''}` : null],
    ['Doğum yeri', person.placeOfBirth],
    ['Diğer adları', person.alsoKnownAs.slice(0, 4).join(', ') || null],
  ];

  return (
    <VStack gap={10} paddingInline={isNarrow ? 4 : 8} paddingBlockEnd={10}>
      <HStack gap={8} vAlign="start" wrap={isNarrow ? 'wrap' : 'nowrap'}>
        <VStack width={isNarrow ? 180 : 280} gap={4}>
          <div className={styles.profile}>
            {photo ? (
              <img src={photo} alt={person.name} />
            ) : (
              <Center height="100%">
                <Icon icon={User} size="lg" color="tertiary" />
              </Center>
            )}
          </div>
        </VStack>
        <StackItem size="fill">
          <VStack gap={5}>
            <VStack gap={2}>
              <Heading level={1} type="display-2">
                {person.name}
              </Heading>
              <HStack gap={2} wrap="wrap">
                {person.knownFor && <Token label={person.knownFor} color="purple" />}
                <Token label={`${credits.length} yapım`} />
                {counts.inApp > 0 && <Token label={`${counts.inApp} tanesi uygulamada`} color="green" />}
              </HStack>
              <HStack>
                <Button
                  label={isFollowing ? 'Takip ediliyor' : 'Takip et'}
                  variant={isFollowing ? 'primary' : 'secondary'}
                  icon={<Icon icon={isFollowing ? BellRinging : Bell} />}
                  onClick={() => {
                    const now = toggleFollowPerson(person, catalog);
                    showToast({
                      body: now
                        ? `${person.name} takip ediliyor: yeni bir yapımı kaynaklara düşünce haber verilir.`
                        : `${person.name} takipten çıkarıldı`,
                      uniqueID: 'person-follow',
                    });
                  }}
                />
              </HStack>
              <HStack gap={3} wrap="wrap">
                {links.map(([label, href]) => (
                  <Text key={label} type="supporting">
                    <Link href={href} isExternalLink target="_blank">
                      {label}
                    </Link>
                  </Text>
                ))}
              </HStack>
            </VStack>
            <VStack gap={3}>
              {facts
                .filter((f): f is [string, string] => !!f[1])
                .map(([label, value]) => (
                  <HStack key={label} gap={3}>
                    <VStack width={120}>
                      <Text type="supporting" color="secondary" weight="semibold">
                        {label}
                      </Text>
                    </VStack>
                    <StackItem size="fill">
                      <Text>{value}</Text>
                    </StackItem>
                  </HStack>
                ))}
            </VStack>
            {person.biography ? (
              <VStack gap={2}>
                <Heading level={3}>Biyografi</Heading>
                <Text color="secondary" maxLines={isBioOpen ? undefined : 6} className={styles.biography}>
                  {person.biography}
                </Text>
                {person.biography.length > 500 && (
                  <HStack>
                    <Button
                      label={isBioOpen ? 'Daha az göster' : 'Devamını oku'}
                      variant="ghost"
                      size="sm"
                      onClick={() => setIsBioOpen(o => !o)}
                    />
                  </HStack>
                )}
              </VStack>
            ) : (
              <Text color="secondary">Bu kişi için biyografi yok.</Text>
            )}
          </VStack>
        </StackItem>
      </HStack>

      {knownFor.length > 0 && (
        <VStack gap={3}>
          <Heading level={2}>Bilinen işleri</Heading>
          <Rail gap={3} label="Bilinen işleri">
            {knownFor.map(c => (
              <TmdbTitleCard
                key={`${c.type}:${c.id}`}
                title={toTitle(c)}
                caption={[c.year, c.role].filter(Boolean).join(' • ')}
                isAvailable={!!c.match}
                width={280}
                onOpen={onOpenTitle}
              />
            ))}
          </Rail>
        </VStack>
      )}

      {person.photos.length > 1 && (
        <VStack gap={3}>
          <Heading level={2}>Fotoğraflar</Heading>
          <Rail gap={3} label="Fotoğraflar">
            {person.photos.map(p => (
              <div key={p} className={styles.photo}>
                <img src={tmdbImage(p, 'w185') ?? ''} alt="" loading="lazy" />
              </div>
            ))}
          </Rail>
        </VStack>
      )}

      <VStack gap={3}>
        <Heading level={2}>Filmografi</Heading>
        <TabList
          value={tab}
          onChange={v => {
            setTab(v as CreditTab);
            setShown(FILMOGRAPHY_PAGE);
          }}
          hasDivider>
          <Tab value="all" label={`Tümü (${credits.length})`} />
          {counts.movie > 0 && <Tab value="movie" label={`Filmler (${counts.movie})`} />}
          {counts.tv > 0 && <Tab value="tv" label={`Diziler (${counts.tv})`} />}
          {counts.crew > 0 && <Tab value="crew" label={`Ekip (${counts.crew})`} />}
        </TabList>
        {filtered.length === 0 && (
          <EmptyState isCompact title="Kayıtlı yapım yok" description="TMDB'de bu kişi için yapım bilgisi bulunmuyor." />
        )}
        <List hasDividers density="compact">
          {visible.map(c => (
            <ListItem
              key={`${c.type}:${c.id}:${c.department}`}
              onClick={() => onOpenTitle(toTitle(c))}
              startContent={
                <VStack width={48}>
                  <Text color="secondary" hasTabularNumbers>
                    {c.year ?? '—'}
                  </Text>
                </VStack>
              }
              label={c.title}
              description={creditLine(c)}
              endContent={
                <HStack gap={2}>
                  {c.match && <Token label="Uygulamada" size="sm" color="green" />}
                  <Token label={c.type === 'tv' ? 'Dizi' : 'Film'} size="sm" />
                </HStack>
              }
            />
          ))}
        </List>
        {filtered.length > visible.length && (
          <HStack>
            <Button
              label={`Daha fazla göster (${filtered.length - visible.length} yapım daha)`}
              variant="secondary"
              onClick={() => setShown(n => n + FILMOGRAPHY_PAGE)}
            />
          </HStack>
        )}
      </VStack>
    </VStack>
  );
}

function creditLine(c: PersonCredit): string {
  const role = c.department === 'Acting' ? (c.role ? `${c.role} rolünde` : 'Oyuncu') : c.role || departmentName(c.department);
  const episodes = c.type === 'tv' && c.episodeCount ? ` • ${c.episodeCount} bölüm` : '';
  return `${role}${episodes}`;
}

function toTitle(c: PersonCredit): TmdbTitle {
  return {
    id: c.id,
    type: c.type,
    title: c.title,
    originalTitle: c.originalTitle,
    year: c.year,
    backdropPath: c.backdropPath,
    posterPath: c.posterPath,
    rating: c.voteCount > 20 ? c.rating : undefined,
  };
}
