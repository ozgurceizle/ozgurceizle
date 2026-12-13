import type {MediaItem} from './api';

export function indexTvItemsByUrl(...groups: MediaItem[][]): Map<string, MediaItem> {
  return new Map(groups.flat().map(item => [item.url, item]));
}
