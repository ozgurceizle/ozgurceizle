Created the self-contained Live TV splash and now/next banner component, its CSS module, and its unit tests, strictly limited to the three owned files.

### Self-check summary
- **Type safety (React 19, `strict: true`, `isolatedModules: true`):**
  - `import type {JSX} from 'react'`, `import type {LiveChannel} from '../api'`, `import type {NowNext} from '../liveChannels'`.
  - Exact exported `LiveBannerProps` and `LiveBanner` signature matching the brief.
  - Uses existing `useNowNext(channel.id)` and `clockLabel()` from `web/src/liveChannels.ts` and `channelLogo(channel)` from `web/src/liveMatches.ts`.
- **Guide & logo edge cases:**
  - Missing guide (`null`): renders no guide container, no rows, no progress bar.
  - `now`-only / `next`-only: renders only the available line; clamps `progress` to `0–100` (guarding against non-finite values).
  - Empty or errored `channel.logo`: falls back to a Turkish-aware monogram tile (`toLocaleUpperCase('tr-TR')`) and resets cleanly when the channel logo URL changes.
- **TV / Mi Stick performance & tokens:**
  - All colors use Astryx tokens (`--color-on-dark`, `--color-on-light`, `--color-error`, `--color-error-muted`, `--color-accent`) with `color-mix()` — zero raw hex colors.
  - Zero `backdrop-filter`, zero box-shadow animation, zero infinite animations; entrance animations use `transform`/`opacity` only with `var(--duration-fast, 175ms)` (≤ 200 ms), and `@media (prefers-reduced-motion: reduce)` disables them.
  - Progress bar fill uses `transform: scaleX(...)` instead of animating width.
  - TV (`scale="large"`): splash logo plate `8rem`, channel name `var(--font-size-5xl, 2.625rem)` (splash) / `max(2.25rem, var(--font-size-4xl, 2.25rem))` (banner), large tabular channel numeral (`2.75rem` / `2.5rem`).
- **Accessibility:**
  - `role="status"`, `aria-live="polite"`, `aria-atomic="true"`, `role="progressbar"` with `aria-label="Yayın ilerlemesi"` and value bounds, decorative logo `alt=""` paired with visible heading.
  - Dark scrim (`var(--color-on-light)` base) guarantees ≥ 4.5:1 contrast over bright video in both light and dark app themes.

### Commands to run (not executed — shell unavailable in this mode)
```bash
npx tsc
npx vitest run src/player/LiveBanner.test.tsx
```

---

Status: done
Files changed:
- [LiveBanner.tsx](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/player/LiveBanner.tsx) (new)
- [liveBanner.module.css](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/player/liveBanner.module.css) (new)
- [LiveBanner.test.tsx](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle/web/src/player/LiveBanner.test.tsx) (new)
Design decisions:
- Used `var(--color-on-light)` and `var(--color-on-dark)` for the splash backdrop, banner scrim, and foreground text so contrast stays ≥ 4.5:1 over bright video regardless of whether the user selected a light or dark Astryx theme.
- Placed transparent PNG logos on a mid-neutral satin plate (`color-mix` between `--color-on-dark` and `--color-on-light`) so both dark and light broadcast logos remain legible; empty or failed logos track `failedLogo` by URL to fall back to a Turkish-aware monogram tile without effect flicker.
- Kept motion strictly compositor-only (`opacity` and `transform` ≤ 175 ms, `scaleX` progress bar, static red live dot, no `backdrop-filter` or infinite animations) for Mi Stick WebView performance, disabled under `prefers-reduced-motion`.
Known issues:
- Shell/terminal commands are unavailable in this mode, so `npx tsc` and `npx vitest run src/player/LiveBanner.test.tsx` need to be run by the lead to verify compilation and tests (note also that `web/src/themes/ozgurce/ozgurce.css` defines `--spacing-2-5` only via fallback `0.625rem` because Astryx core defines `--spacing-2` and `--spacing-3`, which is already handled with fallbacks).
Bu oturumda kabuk/CLI erişimi bulunmadığından ve yalnızca üç `LiveBanner` dosyası düzenlenebildiğinden Beyin makbuzu yazılmadı; lider entegrasyon ve doğrulama sonrasında kaydedebilir.
