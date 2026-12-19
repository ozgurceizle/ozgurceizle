import {memo, useState} from 'react';
import {ClickableCard} from '@astryxdesign/core/ClickableCard';
import {Center} from '@astryxdesign/core/Center';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';
import {Icon} from '@astryxdesign/core/Icon';
import {Token} from '@astryxdesign/core/Token';
import {Star, User} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {getSettings, useCardSizes} from './settings';
import {isTvForced} from './tv';
import {tmdbImage} from './artwork';
import type {TmdbType} from './artwork';
import {CardFallback} from './CardFallback';
import cardStyles from './card.module.css';
import styles from './detail.module.css';

/** TMDB'deki bir yapım (benzer içerik ya da filmografi satırı). */
export interface TmdbTitle {
  id: number;
  type: TmdbType;
  title: string;
  originalTitle: string;
  year: string | null;
  backdropPath: string | null;
  posterPath: string | null;
  rating?: number;
}

function normalize(text: string): string {
  return text
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ı/g, 'i')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Katalog öğelerinin normalleştirilmiş adları: kişi/benzerler sayfaları yüzlerce yapımı
// binlerce öğelik katalogda arar; her aramada tüm adları yeniden normalleştirmek pahalı.
const normalizedNames = new WeakMap<MediaItem, {title: string; original: string | null}>();

function itemNames(item: MediaItem): {title: string; original: string | null} {
  let names = normalizedNames.get(item);
  if (!names) {
    names = {title: normalize(item.title), original: item.originalTitle ? normalize(item.originalTitle) : null};
    normalizedNames.set(item, names);
  }
  return names;
}

/**
 * TMDB yapımını uygulamanın kataloğunda bulur: tür aynı, adlardan biri
 * birebir ve yıl ±1 (yıl bilinmiyorsa yalnızca ad).
 */
export function matchCatalog(catalog: MediaItem[], title: TmdbTitle): MediaItem | null {
  const names = new Set([title.title, title.originalTitle].filter(Boolean).map(normalize));
  const year = parseInt(title.year ?? '', 10) || 0;
  const type = title.type === 'tv' ? 'series' : 'movie';
  return (
    catalog.find(item => {
      if (item.mediaType !== type) return false;
      const own = itemNames(item);
      if (!names.has(own.title) && !(own.original && names.has(own.original))) return false;
      const itemYear = parseInt(item.year ?? '', 10) || 0;
      return !year || !itemYear || Math.abs(itemYear - year) <= 1;
    }) ?? null
  );
}

/** TMDB kartı: afiş ve adı; kataloğda varsa "Uygulamada" etiketi. */
export const TmdbTitleCard = memo(function TmdbTitleCard({
  title,
  caption,
  isAvailable,
  width,
  onOpen,
}: {
  title: TmdbTitle;
  caption?: string;
  isAvailable: boolean;
  width?: number;
  onOpen: (title: TmdbTitle) => void;
}) {
  const wide = isTvForced || getSettings().tvLayout;
  const sizes = useCardSizes();
  const poster = tmdbImage(title.posterPath, 'w500');
  const backdropImage = tmdbImage(title.backdropPath, 'w780');
  const [failed, setFailed] = useState<string[]>([]);
  const candidates = wide ? [backdropImage, poster] : [poster, backdropImage];
  const image = candidates.find(url => url && !failed.includes(url)) ?? null;
  return (
    <ClickableCard label={title.title} padding={0} width={wide ? width : sizes.rail} onClick={() => onOpen(title)}>
      <VStack gap={0}>
        <div className={cardStyles.frame}>
          {image ? (
            <img
              className={`${cardStyles.image} ${image === backdropImage ? '' : cardStyles.poster}`}
              src={image}
              alt=""
              loading="lazy"
              decoding="async"
              onError={() => setFailed(old => (old.includes(image) ? old : [...old, image]))}
            />
          ) : (
            <CardFallback title={title.title} />
          )}
          {(wide || image !== poster || !poster) && (
            <>
              <div className={cardStyles.shade} />
              <div className={cardStyles.brand}>
                <span className={cardStyles.title}>{title.title}</span>
              </div>
            </>
          )}
          {isAvailable && (
            <div className={cardStyles.badge}>
              <Token label="Uygulamada" size="sm" color="green" />
            </div>
          )}
        </div>
        {!wide && poster && image === poster && (
          <VStack paddingInline={2} paddingBlockStart={2}>
            <Text weight="semibold" maxLines={1}>{title.title}</Text>
          </VStack>
        )}
        <HStack gap={2} vAlign="center" justify="between" padding={2}>
          <Text type="supporting" color="secondary" maxLines={1}>
            {caption ?? [title.year, title.type === 'tv' ? 'Dizi' : 'Film'].filter(Boolean).join(' • ')}
          </Text>
          {!!title.rating && (
            <HStack gap={0.5} vAlign="center">
              <Icon icon={Star} size="xsm" color="warning" />
              <Text type="supporting" color="secondary" hasTabularNumbers>
                {title.rating.toFixed(1)}
              </Text>
            </HStack>
          )}
        </HStack>
      </VStack>
    </ClickableCard>
  );
});

/** Oyuncu kartı: fotoğraf, ad, karakter. */
export const PersonCard = memo(function PersonCard({
  id,
  name,
  role,
  profilePath,
  width = 150,
  onOpen,
}: {
  id: number;
  name: string;
  role: string;
  profilePath: string | null;
  width?: number;
  onOpen: (id: number) => void;
}) {
  const wantedImage = tmdbImage(profilePath, 'w185');
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const image = wantedImage && failedImage !== wantedImage ? wantedImage : null;
  return (
    <ClickableCard label={name} padding={0} width={width} onClick={() => onOpen(id)}>
      <VStack gap={0}>
        <div className={styles.person}>
          {image ? (
            <img src={image} alt="" loading="lazy" decoding="async" onError={() => setFailedImage(image)} />
          ) : (
            <Center height="100%">
              <Icon icon={User} size="lg" color="tertiary" />
            </Center>
          )}
        </div>
        <VStack gap={0.5} padding={2}>
          <Text weight="semibold" maxLines={1}>
            {name}
          </Text>
          <Text type="supporting" color="secondary" maxLines={2}>
            {role || ' '}
          </Text>
        </VStack>
      </VStack>
    </ClickableCard>
  );
});
