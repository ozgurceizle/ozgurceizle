import {useCallback, useEffect, useMemo, useSyncExternalStore} from 'react';

import type {Feed, FeedState} from './library';

const NOTHING: FeedState = {items: [], total: 0, isLoading: false, isDone: true, hasFailed: false};
const never = () => () => undefined;

/** Listenin React karşılığı; `query` null ise boş ve bitmiş sayılır. */
export function useFeed(feed: Feed | null): FeedState & {more: () => void} {
  const state = useSyncExternalStore(feed?.subscribe ?? never, () => feed?.state ?? NOTHING);
  useEffect(() => {
    if (feed && !feed.state.items.length) void feed.more();
  }, [feed]);
  const more = useCallback(() => void feed?.more(), [feed]);
  return useMemo(() => ({...state, more}), [state, more]);
}
