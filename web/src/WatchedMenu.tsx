import {DropdownMenu} from '@astryxdesign/core/DropdownMenu';
import {IconButton} from '@astryxdesign/core/IconButton';
import {ThumbsDown, ThumbsUp} from '@phosphor-icons/react';
import type {DropdownMenuOption} from '@astryxdesign/core/DropdownMenu';

import type {MediaItem} from './api';
import {forgetEntry, historyKey, markWatched, unmarkEpisodes, useHistoryEntry} from './history';
import {setTaste, useTaste} from './tastes';

/** İçerik sayfasında: izlendi işaretle, işareti kaldır, geçmişten sil. */
export function WatchedMenu({item}: {item: MediaItem}) {
  const entry = useHistoryEntry(item);
  const isSeries = item.mediaType === 'series';
  const items: DropdownMenuOption[] = [
    {
      id: 'mark',
      label: isSeries ? 'Bütün bölümleri izlendi işaretle' : 'İzlendi olarak işaretle',
      onClick: () => markWatched(item),
    },
  ];
  if (entry) {
    if (isSeries && item.episodes.length > 0) {
      items.push({id: 'unmark', label: 'Bölüm işaretlerini kaldır', onClick: () => unmarkEpisodes(item, item.episodes)});
    }
    items.push({type: 'divider'});
    items.push({
      id: 'forget',
      label: 'Geçmişten kaldır',
      variant: 'destructive',
      onClick: () => forgetEntry(historyKey(item)),
    });
  }
  return <DropdownMenu button={{label: entry?.finished ? 'İzlendi' : 'İzleme durumu', variant: 'secondary'}} items={items} />;
}

/** Beğendim / beğenmedim: "Sana özel" önerileri ve robotu besler. */
export function TasteButtons({item}: {item: MediaItem}) {
  const taste = useTaste(item);
  return (
    <>
      <IconButton
        label={taste === 'like' ? 'Beğenmekten vazgeç' : 'Beğendim'}
        tooltip="Beğendim"
        variant={taste === 'like' ? 'primary' : 'secondary'}
        icon={<ThumbsUp weight={taste === 'like' ? 'fill' : 'regular'} />}
        onClick={() => setTaste(item, taste === 'like' ? null : 'like')}
      />
      <IconButton
        label={taste === 'dislike' ? 'Vazgeç' : 'Beğenmedim'}
        tooltip="Beğenmedim (benzerleri daha az önerilir)"
        variant={taste === 'dislike' ? 'primary' : 'secondary'}
        icon={<ThumbsDown weight={taste === 'dislike' ? 'fill' : 'regular'} />}
        onClick={() => setTaste(item, taste === 'dislike' ? null : 'dislike')}
      />
    </>
  );
}
