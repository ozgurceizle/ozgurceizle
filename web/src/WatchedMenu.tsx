import {DropdownMenu} from '@astryxdesign/core/DropdownMenu';
import type {DropdownMenuOption} from '@astryxdesign/core/DropdownMenu';

import type {MediaItem} from './api';
import {forgetEntry, historyKey, markWatched, unmarkEpisodes, useHistoryEntry} from './history';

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
