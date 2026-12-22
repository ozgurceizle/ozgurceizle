# 22 Neon: Netflix gibi tek tıkla oynatma + anında başlama

## Context
Project: Özgürce İzle — Tauri v2 (Rust, `src-tauri`) + React/TypeScript UI (`web/src`), UI library Astryx (prefer its components; avoid custom CSS where Astryx has it; `npm run doctor` checks). It aggregates Turkish film/series sites; one title usually has several sources (sites × dub/sub × quality). Read `.team/PLAN.md` for general architecture (it describes an earlier player package; this package is separate).

Today on desktop/phone, clicking Play on a **movie** (`openMovie` in `web/src/useOzgurceizle.ts`) or an **episode** from the series dialog / detail page (`playEpisode(show, ep)` without `direct`) opens `SourcePicker` and the user must choose a source. Only the TV build uses `playDirect` (one press → first working source starts; the player itself falls back to the next source on failure, see `Player.tsx` `fallbackAfterError`, and offers source/dub switching inside the player). Netflix never asks which source: press Play → it plays. Also, resolving streams takes several seconds after the click.

## Your task
1. **One-click play everywhere (default).** On desktop, web and phone, Play on a movie card/hero/detail page and on an episode starts playback directly with the best source (same behaviour as `playDirect` / `playEpisode(..., true)`), honouring the user's remembered audio preference (`audioPref.ts`, `rememberAudio`) when ordering sources (dub vs subtitled), resume position, age limit, upcoming-title block, YouTube titles, Android native player (`playNatively`), watch limit (`isLimitReached`). Reuse the existing functions; don't duplicate logic. Put the shared "order sources by preference" step in one place.
2. **Setting:** `askSourceBeforePlay: boolean` in `settings.ts` (default `false`, persisted like other settings, migrated safely when missing). Toggle in `SettingsDialog.tsx` under the playback section: "Oynatmadan önce kaynak sor". When true, the current picker flow stays exactly as today.
3. **Picker stays reachable:** a secondary action next to the main Play button on the detail page (e.g. "Kaynak seç" / overflow) opens the existing `SourcePicker` for that movie/episode regardless of the setting. Inside the player, source switching already exists — verify it is visible on desktop and phone.
4. **Anında başlama (prefetch).** New module `web/src/streamPrefetch.ts`: when the detail page of a movie opens (and for series, when the resume/next episode is known), start resolving the stream in the background (`api.movieStream` / `api.episodeStream`); Play then uses the in-flight or finished promise. Rules: one in-flight request per key, results kept max 3 minutes (stream URLs expire), max ~6 entries (LRU), a failed prefetch is dropped and Play retries normally, never prefetch on TV low-memory tier if `deviceProfile.ts` says `mistick`, never start playback by itself. Also prefetch on HoverPreview only after the hover has lasted ≥ 1.2 s (desktop). Unit tests in `web/src/streamPrefetch.test.ts` (vitest, fake timers): dedupe, TTL expiry, LRU eviction, failure eviction.
5. Loading feedback: while a direct play resolves, the Play button/card shows the existing busy state (`busyUrl` / `loadingEpisodeUrl`); a second click on the same title must not start two players; clicking another title cancels the first (the `extractId` pattern already does this — keep it correct).

## You own (only edit these)
`web/src/useOzgurceizle.ts`, `web/src/streamPrefetch.ts` (new), `web/src/streamPrefetch.test.ts` (new), `web/src/settings.ts`, `web/src/SettingsDialog.tsx`, `web/src/App.tsx` (play call sites only), `web/src/DetailPage.tsx`, `web/src/HoverPreview.tsx`, `web/src/SeriesDialog.tsx` (play call sites only), `web/src/SourcePicker.tsx` (only if needed). Do not touch `src-tauri/`, Android, `TvApp.tsx`, `Player.tsx`; if you need a change there, say so in the report.

## Contracts to honor
- `api.movieStream(item: MediaItem): Promise<StreamResult>`, `api.episodeStream(show: MediaItem, ep: EpisodeItem): Promise<StreamResult>` (see `web/src/api.ts`) — unchanged.
- Existing exported shape of `useOzgurceizle()` must keep every current field (TvApp and App use them); you may add fields.
- Turkish UI copy, short and plain, consistent with existing strings.

## Acceptance criteria
- Default settings: movie Play → player opens with no picker; episode Play from detail page and series dialog → player opens with no picker; dub preference respected.
- Setting on → picker appears as before. "Kaynak seç" always opens picker.
- Detail page opened, wait 3 s, press Play → starts without a second resolve (prefetch hit).
- These pass from the project root (Claude will run them; you cannot run shell commands): `npm run typecheck`, `npx vitest run`, `npm run build`, `npm run doctor`. Write code that passes strict TypeScript.

## Quality bar
Production code. No placeholders, TODOs, mock data, dead UI. Handle errors and races (stale promises after the user moves on must not start playback). Match existing style; no prettier. Keep it simple. You may delegate research of the current code paths to your own sub-agents.

## Report (end your final message with this)
Status: done|partial|blocked. Files changed. How each acceptance criterion is met (point to functions). Known issues or risks. Anything needed from another package.
