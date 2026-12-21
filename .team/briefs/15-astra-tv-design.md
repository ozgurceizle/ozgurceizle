# 15 Astra: TV arayüzü — sinematik, kusursuz 10-fit tasarım

## Context
Project: Özgürce İzle. The new TV edition is SolidJS under `web/src/tvapp/`: your package 12. Read `.team/PLAN-TV.md` and `web/src/tvapp/README.md` first.
- It runs on a Xiaomi Mi TV Stick (armv7, 1 GB RAM, weak GPU, 1080p output). It is installed and works today: home rails, detail, settings and native playback.
- It looks plain: flat grey cards, a text-only detail page, an icon-only nav with no labels, no hero.
- The user wants a world-class TV interface ("mükemmel ötesi") that flows like butter on that stick.
- The designer agent is unavailable, so you own both the design and the build. The direction below is decided; execute it with taste and precision.
- Brand assets: `brand/` (logo, app-icon, palette.svg/png, tv). Use the brand accent from `brand/palette.svg`.

## Design direction (decided)
References: Netflix TV, Google TV, Apple TV app. The mood is calm, cinematic and dark; content is the hero and chrome recedes.

**Canvas and type**
- Design canvas 1920×1080. Scale the root with `font-size` on `html` = `100vw / 1920 * 16`, so everything in rem scales to 720p or 4K.
- Safe area 96 px left (after nav) / 48 px right / 54 px top / 40 px bottom.
- Type: the system sans (Roboto on Android TV), no webfont download.
  - Display 56/64 bold, title 40/48 semibold, rail heading 28/34 semibold, body 24/34 regular, meta 20/28 medium at 70% white.
  - Minimum text 20 px.
- Colors:
  - background `#0b0d12`;
  - surface `#151923`;
  - surface-raised `#1d2230`;
  - text `#f4f6fb`; text-dim `rgba(244,246,251,.64)`;
  - accent = brand accent; focus ring `#ffffff`.

**Focus language** (the most important thing)
- Focused card: `transform: scale(1.08)` and a 4 px white ring.
  - Draw the ring as a static `outline` or an inset pseudo-element whose opacity animates. Never animate box-shadow.
  - Neighbours do not move.
  - 160 ms `cubic-bezier(.2,.8,.2,1)`.
- Unfocused cards: no ring, slightly dimmed (`opacity .85`).
- Focus is obvious from 3 m.
- Buttons: filled white with dark text when focused; translucent surface when not.

**Left nav**
- Collapsed: 96 px icon rail.
- On ← at column 0 it expands to 320 px with labels: Ana sayfa, Filmler, Diziler, Canlı TV, Arama, Listem, Ayarlar.
  - Content stays put; the nav overlays it on a gradient scrim (no blur).
- The active section shows an accent bar.
- Profile avatar at the top, the app logo small.

**Home**
- **Hero billboard:** top 56% of the screen.
  - Backdrop of the focused/featured title, w1280: a static image with a left-to-right and bottom gradient into the background.
  - Logo or title text, year · tür · süre/sezon meta, a 2-line overview, buttons [▶ Oynat] [ⓘ Detay] [+ Listem].
- When focus moves into rails, the hero shrinks into a compact backdrop strip and shows the **focused card's** backdrop and info.
  - Cross-fade only, 220 ms, two stacked `img` with opacity.
  - Debounce 250 ms so fast scrolling does not load every backdrop.
- **Rails:** heading + cards.
  - The focused rail sits at a fixed y; the previous rail scrolls up out of view (transform).
  - Card kinds:
    - poster 2:3 at 220×330 for catalog rails;
    - landscape 16:9 at 400×225 for Devam et (with a progress bar and "S2 B5 · 12 dk kaldı");
    - Canlı TV channel tiles with logo.
- Rails: Devam et, Listem, Popüler filmler, Popüler diziler, Robotun seçimi, plus whatever data already exists. Hide empty rails.

**Detail**
- Full-bleed backdrop with gradient.
- Left column: logo/title, meta chips, overview (4 lines), buttons [▶ Oynat / Devam et S1 B3] [Kaynak seç] [+ Listem] [Fragman if available].
- Series: a season tab row, then an episode rail of 16:9 stills (w300) with number, title, duration and a watched progress bar.
- Source picker: right-side sheet listing sources with quality badges.

**Search**
- Left: on-screen keyboard grid, 6 columns, large keys, Türkçe harfler, Sil, Boşluk, Temizle.
- Right: a results grid that updates (debounced), and recent searches when the query is empty.

**Canlı TV**
- Group column on the left.
- Channel list with logo, name and a "şimdi" program line where EPG exists.
- A preview of the focused channel is optional; skip it if it costs memory.

**Ayarlar**
- Two panes: section list left, options right.
- Rows: toggle (a pill switch), choice (opens a right sheet list with a checkmark) and action.
- Every row has a one-line description in text-dim.

**Profile picker**
- Centered avatars 160 px with names; the focused one scales up. "Kim izliyor?"

**Player overlay (web/live player in `Player.tsx`)**
- Bottom gradient, title, progress bar with times, big centered state icon on pause.
- Auto-hide after 4 s.

**States**
- Skeleton cards: static surface blocks, no shimmer.
- Empty and error states: an icon, one line and a retry button that is focusable.
- An offline banner.

## Performance rules (hard)
- Only transform and opacity animate. No `filter`, `backdrop-filter`, animated `box-shadow`, or layout-affecting transitions.
- Images:
  - posters w342 (TMDB) or the provider poster;
  - backdrops w1280 for the hero/detail only;
  - `decoding="async"`, `loading="lazy"` off-screen;
  - render only the virtualized window (keep VList/Rail virtualization).
- Hero cross-fade uses at most two `img` elements.
- Fixed DOM size: no per-card listeners (use the focus engine), no `getBoundingClientRect`.
- `prefers-reduced-motion` or the "animasyonları azalt" setting removes scale/fade (instant).
- Budget on the stick: under 170 MB total PSS for the app after browsing 5 rails. The current home is about 150 MB.

## You own (only edit these)
`web/src/tvapp/**` (screens, ui components, CSS, data adapters as needed), `scripts/tv-smoke.mjs`.
Keep the focus engine API stable; extend it if needed and keep its tests green.

## Acceptance criteria
- Every screen above exists as described and is fully remote-navigable, with Back behaving sanely everywhere.
- Every control works: no dead buttons, no fake data. Fragman only if a trailer URL exists.
- `npm run typecheck`, `npx vitest run`, `npm run build` and `npm run doctor` pass.
- `npm run tv:smoke` passes. Start `npm run dev` yourself if the smoke test needs it, then stop it. Extend the smoke test to cover the hero, nav expand, search typing, settings toggle and detail season switch.
- Take Playwright screenshots at 1920×1080 of every screen (home hero, home rails focused, nav expanded, detail film, detail dizi, search, canlı TV, ayarlar, profile) into `docs/tv-shots/` and look at them yourself. Fix anything that looks unpolished: alignment, clipping, inconsistent spacing, text overflow, low contrast.
- The TV static JS graph stays free of React, Astryx and hls.js. Report chunk sizes.

## Quality bar
Production code; a cohesive, deliberate visual system, not generic dark-UI slop. No placeholders, TODOs or lorem. Turkish copy, short and natural. Never use Prettier. Use your own sub-agents: e.g. one for the design system and shared components, then screens in parallel, then a reviewer pass on the screenshots.

## Report (end your final message with this)
Status. Files changed. Screens done, with screenshot paths. Verification commands + results. Bundle sizes. Known issues.
