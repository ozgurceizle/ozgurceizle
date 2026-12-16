import {useEffect, useMemo, useRef, useState} from 'react';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Icon} from '@astryxdesign/core/Icon';
import {Spinner} from '@astryxdesign/core/Spinner';
import {CheckCircle, Television, X} from '@phosphor-icons/react';

import type {EpisodeItem, MediaItem} from '../api';
import {tmdbImage} from '../artwork';
import {episodeKey, useHistoryEntry} from '../history';
import {useTmdbSeason} from '../tmdbData';
import styles from './episodes.module.css';

/**
 * Oynatıcının sağında açılan bölümler paneli: sezon sekmeleri ve TMDB
 * görseli, adı, açıklamasıyla bölüm listesi. Video arkada oynamaya devam eder.
 */
export function EpisodesPanel({
  series,
  tvId,
  currentUrl,
  loadingUrl,
  onSelect,
  onClose,
}: {
  series: MediaItem;
  /** Dizinin TMDB kimliği; yoksa yalnızca sağlayıcının bölüm adları gösterilir. */
  tvId: number | null;
  currentUrl: string | null;
  loadingUrl: string | null;
  onSelect: (episode: EpisodeItem) => void;
  onClose: () => void;
}) {
  const episodes = useMemo(
    () => [...series.episodes].sort((a, b) => a.season - b.season || a.episode - b.episode),
    [series.episodes],
  );
  const seasons = useMemo(() => [...new Set(episodes.map(e => e.season))], [episodes]);
  const current = episodes.find(e => e.url === currentUrl) ?? null;
  const [season, setSeason] = useState(current?.season ?? seasons[0] ?? 1);
  const meta = useTmdbSeason(tvId, season);
  // Bölüm başına `find` yerine tek seferlik sözlük.
  const metaByEpisode = useMemo(
    () => new Map((meta.status === 'ready' ? meta.data.episodes : []).map(m => [m.episode, m] as const)),
    [meta],
  );
  const history = useHistoryEntry(series);
  const rows = useMemo(() => episodes.filter(e => e.season === season), [episodes, season]);

  // Açılınca oynayan bölüm görünür olsun; Esc paneli kapatır (oynatıcıyı değil).
  const currentRow = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    currentRow.current?.scrollIntoView({block: 'center'});
    currentRow.current?.focus();
  }, [season]);
  // Oynayan bölüm listede yoksa (kumanda/klavye) odak ilk bölüme otursun; panelin arkasında kalmasın.
  useEffect(() => {
    if (!currentRow.current) listRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return (
    <div className={styles.panel} role="dialog" aria-label="Bölümler">
      <div className={styles.header}>
        <strong title={series.title}>{series.title}</strong>
        <IconButton label="Bölümleri kapat" tooltip="Kapat (Esc)" variant="ghost" icon={<Icon icon={X} />} onClick={onClose} />
      </div>
      {seasons.length > 1 && (
        <div
          className={styles.seasons}
          role="tablist"
          aria-label="Sezon"
          // Sezon sekmesindeyken ←/→ önceki / sonraki sezona geçer (WAI-ARIA sekme düzeni).
          onKeyDown={event => {
            // TV gezinmesi oku zaten işlediyse (defaultPrevented) karışma.
            if (event.defaultPrevented || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
            const index = seasons.indexOf(season);
            const nextSeason = seasons[index + (event.key === 'ArrowRight' ? 1 : -1)];
            if (nextSeason === undefined) return;
            event.preventDefault();
            event.stopPropagation();
            setSeason(nextSeason);
            const tabs = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
            tabs[seasons.indexOf(nextSeason)]?.focus();
          }}>
          {seasons.map(s => (
            <button
              key={s}
              type="button"
              role="tab"
              className={styles.season}
              aria-selected={s === season}
              onClick={() => setSeason(s)}>
              {s}. Sezon
            </button>
          ))}
        </div>
      )}
      <div ref={listRef} className={styles.list}>
        {rows.map(episode => {
          const info = metaByEpisode.get(episode.episode) ?? null;
          const image = tmdbImage(info?.stillPath, 'w300');
          const progress = history?.episodes[episodeKey(episode)];
          const ratio = progress && !progress.finished && progress.duration ? progress.position / progress.duration : 0;
          const isCurrent = episode.url === currentUrl;
          const name = info?.name || (episode.title && !/^\d+\. bölüm$/i.test(episode.title) ? episode.title : '');
          return (
            <button
              key={episode.url}
              ref={isCurrent ? currentRow : undefined}
              type="button"
              className={styles.row}
              aria-current={isCurrent || undefined}
              // `disabled` odaktaki satırı düşürür (kumandada odak kaybolur); bunun yerine aria-disabled.
              aria-disabled={loadingUrl !== null || undefined}
              aria-busy={loadingUrl === episode.url || undefined}
              onClick={() => {
                if (loadingUrl !== null) return;
                if (isCurrent) onClose();
                else onSelect(episode);
              }}>
              <span className={styles.still}>
                {image ? <img src={image} alt="" loading="lazy" decoding="async" /> : <Television aria-hidden="true" />}
                {loadingUrl === episode.url && (
                  <span className={styles.busy}>
                    <Spinner size="md" shade="onMedia" aria-label="Bölüm yükleniyor" />
                  </span>
                )}
                {ratio > 0 && <span className={styles.progress} style={{width: `${Math.round(ratio * 100)}%`}} />}
              </span>
              <span className={styles.text}>
                <span className={styles.name}>
                  {episode.episode}. {name || 'Bölüm'}
                  {progress?.finished && <CheckCircle weight="fill" aria-label="İzlendi" />}
                </span>
                {isCurrent && <span className={styles.now}>Şu an oynuyor</span>}
                {info?.overview && <span className={styles.overview}>{info.overview}</span>}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
