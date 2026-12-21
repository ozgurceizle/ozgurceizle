# 12 Astra: TV sürümünün iskeleti (SolidJS), odak motoru, kabuk, veri, Ayarlar

## Context
Project: Özgürce İzle, a Tauri v2 film/dizi/canlı TV app.
- The web UI lives in `web/src`: React 19 + the Astryx design system, built with Vite (`vite.config.ts`, root scripts in `package.json`).
- The Android TV shell adds `OzgurceizleTV` to the WebView UA; `web/src/tv.ts` exports `isTv` / `isTvForced` (`?tv` in the URL).
- The current TV UI (`web/src/TvApp.tsx`, `tv.ts` geometric D-pad, `tv.css`) is React/Astryx and is heavy and laggy on a Xiaomi Mi TV Stick (1 GB RAM).
- We are writing a brand-new TV edition in **SolidJS** under `web/src/tvapp/`. Read `.team/PLAN-TV.md` first; it is the source of truth. `solid-js` and `vite-plugin-solid` are already installed (devDependencies).
- A designer (package 10) is writing `.team/tv-design.md` in parallel, and package 13 will build the final screens and visual design on top of your skeleton. Your job is the engine, plumbing and working, plain-but-clean screens, so the app is fully usable end to end.

## Your task
**1. Entry split.**
- Move the current `web/src/main.tsx` body into `web/src/desktopMain.tsx`, unchanged.
- The new `main.tsx` imports nothing heavy. It does `if (useTvEdition()) import('./tvapp/boot') else import('./desktopMain')`.
- `useTvEdition()` returns `isTvForced || getSettings().tvLayout`, unless localStorage `ozgurceizle.tvClassic === '1'` (then the old React TV UI runs, as an escape hatch).
- Keep `installErrorLog`, the dev mock, the profile gate behaviour and `installPhoneRemoteKeys` working in both paths. Check what main.tsx does today and port each thing deliberately.
- Make sure the TV path never statically imports React, Astryx CSS, hls.js or `App.tsx`. Verify this with the build output: the TV chunk graph must not include them.

**2. Build.**
- `vite.config.ts`: `react({exclude: /web\/src\/tvapp\//})` plus `solid({include: /web\/src\/tvapp\//})`.
- TypeScript: `web/src/tvapp/tsconfig.json`, or a per-file `/** @jsxImportSource solid-js */` pragma so `npm run typecheck` (root `tsc`) passes for both React and Solid TSX. Pick the approach that works with the root tsconfig and `npm run typecheck`, and document it in `web/src/tvapp/README.md`.
- `npm run build`, `npm run typecheck`, `npx vitest run` and `npm run doctor` must pass.

**3. Focus engine** `web/src/tvapp/core/focus.ts` (+ `focus.test.ts`).
- Model based; no DOM measuring.
- API (implement exactly; package 13 depends on it):
  ```ts
  export type Dir = 'up' | 'down' | 'left' | 'right';
  export interface RowSpec { id: string; size: () => number; wrap?: boolean; onEdge?: (dir: Dir) => boolean }
  export interface Screen { id: string; rows: () => RowSpec[]; onBack?: () => boolean; onSelect?: (rowId: string, index: number) => void; onFocus?: (rowId: string, index: number) => void }
  export function pushScreen(s: Screen, initial?: {row?: string; index?: number}): void;
  export function popScreen(): void;
  export const focused: Accessor<{screen: string; row: string; index: number}>;   // solid signal
  export function isFocused(row: string, index: number): Accessor<boolean>;        // cheap per-item selector (createSelector)
  export function setFocus(row: string, index: number): void;
  export function installRemote(): () => void;  // keydown handler: arrows, Enter/OK, Back (Escape, Backspace, GoBack, BrowserBack, keyCode 4/461/10009), media keys
  ```
- Each row remembers its last index per screen. ↑/↓ move to the previous/next row with a non-zero size; the column is restored from memory, else clamped.
- Coalesce key repeat to at most one move per animation frame. When a key is held longer than 400 ms, accelerate to 2 then 3 items per frame within a row.
- `preventDefault` on handled keys.
- `onEdge` lets the nav open on ← at index 0.
- Back calls the top screen's `onBack`. If it returns false, `popScreen`. On the root screen, a confirm-exit row is shown (Android exit uses whatever the old `TvApp.tsx` uses; look it up).
- Unit tests (vitest + jsdom) for movement, memory, clamping, empty rows, back stack and repeat coalescing.

**4. Rail/list primitives** `web/src/tvapp/core/`.
- `Rail`: a horizontal strip translated with `transform: translate3d`. The focused item keeps a fixed x position (Netflix style). The offset is computed from index × (cardWidth + gap), never measured. Only items in [index−3, index+visibleCount+3] are mounted.
- `VList`: vertical virtualized list of rails; the focused rail stays at a fixed y. Only focused ±1 rails are mounted plus placeholders of the right height.
- `Grid`: virtualized grid for Filmler/Diziler and search results.
- Use `will-change: transform` only on the moving strip.

**5. Shell and router** `web/src/tvapp/App.tsx`, `boot.tsx`.
- A screen stack. Left nav: Ana sayfa, Filmler, Diziler, Canlı TV, Arama, Listem, Ayarlar.
- Profile selection first, using the same profile store the React app uses (`ProfileGate` and the profile module: reuse the non-React functions, do not import React components).
- `boot.tsx` mounts Solid into `#root`, imports `./tv.css` (the TV edition's own CSS; create a minimal one with CSS variables) and calls `installRemote`.

**6. Data adapters** `web/src/tvapp/data/*.ts`.
- Thin Solid resources over the existing non-React modules: `api.ts` (popular, search, details, episodes, stream, live channels, providers), `history.ts` (continue watching), `lists.ts`, `settings.ts`, `tmdb`/artwork helpers.
- Read how `useOzgurceizle` / `Discover.tsx` / `TvApp.tsx` compose the home rails today and reproduce the same rails without React.
- If a module you need imports React (a hook), extract the pure function next to it, or write a small pure equivalent in `tvapp/data` instead of importing it. Do not edit React files except to export an already-pure helper. List any such edits in the report.

**7. Working screens (plain, clean, functional).** Package 13 restyles them, so keep markup semantic and classes simple.
- Home: continue watching + popular rails.
- Filmler / Diziler grids.
- Arama: on-screen Turkish keyboard (A–Z + ÇĞİÖŞÜ, 0–9, space, delete) and results grid; debounced search.
- Detay:
  - film: Oynat, kaynak list;
  - dizi: season row, episodes list;
  - Listeme ekle.
- Canlı TV: groups + channels.
- **Ayarlar** (must be fully functional, settings persist and apply live, via `settings.ts` and the existing keys):
  - Kaynaklar (toggle providers; find how the desktop SettingsDialog stores this);
  - Oynatma (varsayılan kalite, otomatik sonraki bölüm);
  - Altyazı (dil, boyut);
  - Görünüm (animasyonları azalt);
  - Depolama (önbelleği temizle: what the desktop app clears);
  - Klasik TV arayüzü (sets `ozgurceizle.tvClassic=1` and reloads);
  - Hakkında (sürüm from package.json via Vite define or existing constant, güncelleme kontrolü if the desktop has one).
- Playback:
  - film/dizi on Android: `nativePlayer.ts`, exactly as the old TvApp does (look at how it picks the stream and calls the native player, and the history/resume write-back);
  - live TV and non-Android: a small Solid player that dynamically imports hls.js, with OK = play/pause, ←/→ = seek ±10 s, Back = close;
  - write watch history the same way the React player does.

## You own (only edit these)
- `web/src/main.tsx`, `web/src/desktopMain.tsx` (new)
- `web/src/tvapp/**` (new)
- `vite.config.ts`, `tsconfig*.json`, `package.json` (scripts only)
- Minimal "export an existing pure helper" edits in non-React modules; list them.

Package 11 is editing `src-tauri/**`, `web/src/player/**` and `PlayerActivity.kt` at the same time; do not touch them, and do not run cargo.

## Contracts to honor
- The focus engine API above, verbatim.
- No React, Astryx or hls.js in the TV path's static graph; hls.js only via dynamic import inside the player.
- Existing localStorage keys and settings shapes are untouched (TV and desktop share them).
- Turkish user-facing text.

## Acceptance criteria
- `npm run typecheck`, `npx vitest run` (all existing tests + the new focus tests), `npm run build` and `npm run doctor` pass.
- `npm run dev` then http://localhost:<port>/?tv works with the dev mock:
  - profile → home → rails navigable by arrow keys;
  - detail opens with OK, Back returns with focus restored;
  - Ayarlar changes persist across reload.
  - Use Playwright (`playwright-core` is installed; see `scripts/bench/` for how it launches a browser) for a scripted smoke test `scripts/tv-smoke.mjs` that does this flow and asserts it. Add it as `npm run tv:smoke`.
- The build output shows the TV entry chunk without react/astryx/hls (state the chunk names and sizes in the report).

## Quality bar
Production code. No placeholders, TODOs, mock data in the shipped paths, fake success paths or dead UI. Handle loading, empty, error and offline states. Keep it simple and readable, with Turkish or English comments matching the repo. Never use Prettier. Split into your own sub-agents when the parts are independent, e.g. focus engine + tests, data adapters, screens.

## Report (end your final message with this)
Status: done|partial|blocked. Files changed. Bundle sizes (TV chunks vs desktop). How you verified it (commands + results). Known issues or risks. Edits needed outside your files.
