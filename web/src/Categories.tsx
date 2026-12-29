import {Grid} from '@astryxdesign/core/Grid';
import {Button} from '@astryxdesign/core/Button';
import {ClickableCard} from '@astryxdesign/core/ClickableCard';
import {HStack} from '@astryxdesign/core/Stack';
import {useMemo, useState} from 'react';

import type {MediaItem} from './api';
import {useArtwork, useNearViewport} from './artwork';
import {CardFallback} from './CardFallback';
import {useGenreGroups} from './meta';
import {ratingOf} from './robot';
import styles from './categories.module.css';

/** Tür karosu: o türden bir yapımın sahnesi ve türün adı. */
export function CategoryTile({genre, item, width, onOpen}: {
  genre: string;
  item: MediaItem;
  width?: number;
  onOpen: (genre: string, tile?: HTMLElement | null) => void;
}) {
  const [ref, isNear] = useNearViewport<HTMLElement>();
  const art = useArtwork(item, isNear, 'small');
  const [failed, setFailed] = useState<string[]>([]);
  const src = [art?.backdrop, item.poster].find(url => url && !failed.includes(url));
  return (
    <ClickableCard label={genre} padding={0} width={width} variant="transparent" onClick={() => onOpen(genre, ref.current)}>
      <figure ref={ref} className={styles.tile}>
        {src
          ? <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(old => [...old, src])} />
          : <CardFallback title={genre} />}
        <figcaption>{genre}</figcaption>
      </figure>
    </ClickableCard>
  );
}

/** Her türü temsil eden yapım; aynı yapım iki karoda görünmez. */
export function useCategories(catalog: MediaItem[]): {genre: string; item: MediaItem}[] {
  const groups = useGenreGroups(catalog);
  return useMemo(() => {
    const used = new Set<string>();
    return groups.map(({genre, items}) => {
      const best = items.slice().sort((a, b) => ratingOf(b) - ratingOf(a));
      const item = best.find(i => i.poster && !used.has(i.url)) ?? best[0];
      used.add(item.url);
      return {genre, item};
    });
  }, [groups]);
}

/** Arama penceresinin boş hâli: türlere göre gözat. */
export function CategoryGrid({catalog, onOpen}: {catalog: MediaItem[]; onOpen: (genre: string, tile?: HTMLElement | null) => void}) {
  const categories = useCategories(catalog);
  return (
    <Grid columns={{minWidth: 140, max: 4}} gap={3}>
      {categories.map(c => <CategoryTile key={c.genre} genre={c.genre} item={c.item} onOpen={onOpen} />)}
    </Grid>
  );
}

/** Liste sayfasının başındaki tür şeridi: tek dokunuşla süzer, parmakla yana kayar. */
export function GenreStrip({options, value, onChange}: {
  options: {value: string; label: string}[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <HStack gap={2} role="group" aria-label="Tür" className={styles.strip}>
      {options.map(option => (
        <Button
          key={option.value}
          label={option.label}
          size="md"
          variant={value === option.value ? 'primary' : 'secondary'}
          aria-pressed={value === option.value}
          onClick={event => {
            onChange(option.value);
            (event.currentTarget as HTMLElement).scrollIntoView({block: 'nearest', inline: 'center', behavior: 'smooth'});
          }}
        />
      ))}
    </HStack>
  );
}
