Implemented one-click Netflix-style playback (default everywhere on desktop, web, and phone), the `askSourceBeforePlay` setting, the always-reachable **Kaynak seç** button on the detail page, and background stream prefetching (`streamPrefetch.ts`) with unit tests. No shell/terminal commands were run because shell execution is unavailable in this mode.

## Commands to run (from project root)
- `npm run typecheck`
- `npx vitest run`
- `npm run build`
- `npm run doctor`

## Report
Status: done

### Files changed
- [web/src/settings.ts](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/settings.ts) — Added `askSourceBeforePlay: boolean` (default `false`, device-wide) with safe migration (`saved.askSourceBeforePlay === true`).
- [web/src/SettingsDialog.tsx](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/SettingsDialog.tsx) — Added Astryx `Switch` labeled **“Oynatmadan önce kaynak sor”** in `section_playback` (always visible, outside `advancedMode`).
- [web/src/streamPrefetch.ts](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/streamPrefetch.ts) *(new)* — Background prefetch and in-flight/cached resolver module (`createStreamPrefetch`, `prefetchMovie`, `prefetchEpisode`, `resolveMovieStream`, `resolveEpisodeStream`, `clearStreamPrefetch`, `moviePrefetchKey`, `episodePrefetchKey`).
- [web/src/streamPrefetch.test.ts](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/streamPrefetch.test.ts) *(new)* — Vitest fake-timer unit tests covering dedupe (in-flight & completed, movies & distinct episodes), 3-minute TTL expiry (without extending TTL on access), LRU eviction at 6 entries, rejection/in-flight-error/null/empty eviction, and `mistick` tier bypass.
- [web/src/useOzgurceizle.ts](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/useOzgurceizle.ts) — Shared `orderStreamSources()` (`preferAudio(sortByHealth(stream), seriesUrl)`), `pendingKey` double-click dedupe alongside `extractId` cancellation, `pickMovieSource` & `pickEpisodeSource` exported in addition to all existing fields, `openMovie`/`playEpisode` defaulting to direct play (honoring `askSourceBeforePlay`), `playMovieDirect`/`playDirect` reusing the same movie path and `resolveMovieStream`/`resolveEpisodeStream`.
- [web/src/DetailPage.tsx](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/DetailPage.tsx) — Replaced the old Tauri-only delayed movie prefetch with immediate `prefetchMovie`/`prefetchEpisode` (for resume/first episode once known, skipping upcoming/age-blocked/YouTube; `streamPrefetch` skips `mistick`), added optional `onPickMovieSource`/`onPickEpisodeSource` props and a secondary **“Kaynak seç”** button next to Play, and guarded `play`/`playEpisode`/`isPlayBusy` against double-clicks and stale clears.
- [web/src/App.tsx](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/App.tsx) — Wired `onPickMovieSource={zs.pickMovieSource}` and `onPickEpisodeSource={zs.pickEpisodeSource}` into `DetailPage` and updated the `playOrOpen` comment. (`SeriesDialog` already passes `openMovie`/`playEpisode`, which now play directly by default.)
- [web/src/HoverPreview.tsx](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/HoverPreview.tsx) — Added desktop-only prefetch inside `PreviewCard` after `HOVER_PREFETCH_DELAY_MS = 1200` (total hover ≥ 1,650 ms including `OPEN_DELAY_MS = 450`), skipping upcoming/age-blocked/YouTube titles and series without loaded episodes.
- [web/src/SeriesDialog.tsx](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/SeriesDialog.tsx) — Updated `play` and `playFirst` to block double-clicks on the same URL while allowing clicking another episode (cancelling the first via `extractId`), and to clear `pendingUrl` only if it still matches that URL.

### How each acceptance criterion is met
- **One-click play by default (movies, hero, detail page, series dialog):**
  - `openMovie` in [useOzgurceizle.ts](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/useOzgurceizle.ts) delegates to `playMovieDirect` unless `getSettings().askSourceBeforePlay` is `true`.
  - `playEpisode` in [useOzgurceizle.ts](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/useOzgurceizle.ts) defaults `direct` to `!getSettings().askSourceBeforePlay`, so detail page and `SeriesDialog` episode Play start directly.
  - `playDirect` reuses `playMovieDirect` for movies and resolves via `resolveEpisodeStream` for series.
  - `startPlayer` retains resume position (`resumePosition`), age limit / upcoming checks (`blockUpcoming`, `isAgeBlocked`), YouTube handling (`openYoutube`), Android native playback (`playNatively`), and watch limit (`isLimitReached`).
- **Dub/audio preference respected via one shared ordering step:**
  - `orderStreamSources(stream, seriesUrl)` in [useOzgurceizle.ts](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/useOzgurceizle.ts) calls `preferAudio(sortByHealth(stream), seriesUrl)` and is used by `startPlayer`, `pickMovieSource`, and `playEpisode` picker mode.
- **Setting on → picker as before; “Kaynak seç” always opens picker:**
  - Toggle lives in [SettingsDialog.tsx](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/SettingsDialog.tsx) (`askSourceBeforePlay`, default `false`).
  - **“Kaynak seç”** button in [DetailPage.tsx](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/DetailPage.tsx) calls `pickMovieSource` / `pickEpisodeSource` (`playEpisode(..., false)`) regardless of the setting.
- **In-player source switching visibility (read-only check):**
  - Verified in [Player.tsx](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/Player.tsx) (`sourceSections` with `id: 'source'`, label `'Kaynak / dublaj'` when `sources.length > 1`) and [HlsPlayer.tsx](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/player/HlsPlayer.tsx): exposed in both `AudioSubtitlePanel` (`presentation="adaptive"` popover on desktop / bottom sheet on phone) and `PlayerSettings` (`DropdownMenu` on desktop / `BottomSheet` on phone), with no `hideCompact` or `hideTouch` class hiding it.
- **Prefetch / anında başlama:**
  - `createStreamPrefetch` in [streamPrefetch.ts](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/streamPrefetch.ts) invokes the fetcher synchronously so in-flight requests dedupe immediately, caps TTL at `PREFETCH_TTL_MS` (3 min, never extended on access), caps size at `PREFETCH_MAX_ENTRIES` (6, LRU), evicts rejected/null/empty results, and skips caching/prefetching when `detectDeviceTier() === 'mistick'`.
  - Detail page prefetches movies on open and series resume/first episode once known; `HoverPreview` prefetches after 1.2 s inside the desktop preview card. Play calls `resolveMovieStream`/`resolveEpisodeStream` to reuse the in-flight or cached promise without a second resolve.
- **Busy feedback & races:**
  - `busyUrl`/`loadingEpisodeUrl` remain set during direct play and `DetailPage`'s `isPlayBusy` reflects both local `pendingUrl` and hook state.
  - `pendingKey` prevents duplicate requests/players from double-clicking the same title/episode; clicking a different title (or switching between direct play and “Kaynak seç”, or closing picker / opening YouTube / live / random) increments `extractId.current` so stale promises never open playback.

### Known issues or risks
- Verification commands (`npm run typecheck`, `npx vitest run`, `npm run build`, `npm run doctor`) could not be executed in this shell-less mode and should be run by Claude before merging.
- In `streamPrefetch.ts`, `resolveMovieStream`/`resolveEpisodeStream` intentionally bypass caching on `mistick` (so low-memory devices avoid keeping stream references in memory).
- Series `HoverPreview` only prefetches when `item.episodes.length > 0` (catalog cards often have empty `episodes` until `api.details` is fetched on the detail page, where prefetch starts once episodes load).

### Anything needed from another package
- Optional (`Player.tsx`): calling `rememberAudio(series.url, sources[index])` in `activateVariant` would also persist dub/sub switches made inside the web player (currently remembered from `SourcePicker`).
- Optional (`i18n.ts`): add English keys for **“Oynatmadan önce kaynak sor”** and **“Kaynak seç”** if English UI parity is desired.
- No blocking changes needed in `src-tauri/`, Android, `TvApp.tsx`, `Player.tsx`, or `SourcePicker.tsx`.
Shell/terminal commands are unavailable in this mode, so the Beyin CLI receipt could not be executed and no vault receipt was written for this session.
