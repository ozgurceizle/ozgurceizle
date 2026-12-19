# 03 Neon: Live TV channel splash + now/next banner (web, React)

## Context
Project C:\Users\kullanici\Desktop\Projeler\ozgurceizle — "Özgürce İzle", Tauri v2 + React 19 + Vite, web UI in web/src.
Read `.team/PLAN.md` first. Live TV plays in `web/src/Player.tsx` → `web/src/player/HlsPlayer.tsx` on every device
(desktop, Android phone WebView, Android TV / Mi Stick WebView with a remote). We are building a dedicated live
experience. You build two self-contained presentational components; the lead integrates them into Player.tsx.

## Your task
Create `web/src/player/LiveBanner.tsx` + `web/src/player/liveBanner.module.css` exporting:

```ts
import type {LiveChannel} from '../api';
export interface LiveBannerProps {
  channel: LiveChannel;               // has name, logo (url, may be ''), group, chno (number|null), quality
  /** 'splash' = shown while the new channel is connecting (centered logo + name + number, over black),
   *  'banner' = shown for ~5 s after the picture starts / after a zap (bottom-left info bar). */
  mode: 'splash' | 'banner';
  /** Device scale: TV is viewed from 3 m (big type), mobile touch, desktop compact. */
  scale: 'large' | 'touch' | 'compact';
  isLive?: boolean;                   // shows the red "CANLI" dot
}
export function LiveBanner(props: LiveBannerProps): JSX.Element;
```
- Now/next programme data: use the existing hook `useNowNext(channel.id)` and `clockLabel()` from `web/src/liveChannels.ts`
  (see how `web/src/player/ChannelsPanel.tsx:58-78` uses them). Show "Şu an: <title> · 21:00–22:30" with a thin progress
  bar for the current programme (from start/end times), and "Sonra: 22:30 · <title>". If no guide data, show only
  channel info (no empty rows, no placeholder text).
- Logo: if `channel.logo` is empty or fails to load (onError), show a monogram tile (first letters of the name) —
  no broken image icon. Logos are often transparent PNGs: put them on a neutral plate that works for dark and light logos.
- Channel number (chno) as a large numeral on TV.
- Must read well on a TV from 3 m (scale 'large': name ≥ 2.2rem, logo ~ 8rem in splash), be compact on desktop.
- Motion: subtle fade/slide in (≤ 200 ms), and **no** backdrop-filter blur, no box-shadow animation, no infinite animations
  (low-power Mi Stick). Respect `prefers-reduced-motion`. Use `transform`/`opacity` only.
- Accessibility: `role="status"` + `aria-live="polite"` on the banner; text contrast ≥ 4.5:1 over video (use a
  dark gradient scrim behind the banner, not blur).
- Styling: follow the existing player look (read `web/src/player/player.module.css`, `PlayerOverlays.tsx`, `LiveEdge.tsx`).
  Use CSS variables/tokens already used there (`var(--color-*)`, `var(--spacing-*)`, `var(--radius-*)`) instead of raw hex/px
  wherever the existing player CSS does; Turkish UI copy. Follow the impeccable standards: deliberate spacing and type,
  no generic AI look, no emoji.
- Add `web/src/player/LiveBanner.test.tsx` (vitest + @testing-library/react, see `web/src/player/LiveEdge.test.tsx` for
  style): renders name/number, monogram fallback when logo empty, guide rows only when data exists (mock `../liveChannels`).

## You own (only edit these)
`web/src/player/LiveBanner.tsx`, `web/src/player/liveBanner.module.css`, `web/src/player/LiveBanner.test.tsx`. Nothing else.
Other agents are editing other files concurrently.

## Acceptance criteria
- Component renders correctly in both modes and three scales; no runtime errors with empty logo or missing guide.
- The lead will run: `npx tsc` and `npx vitest run src/player/LiveBanner.test.tsx` (from repo root; vitest root is web/).
  You cannot run shell commands headless; write code that type-checks against the real types in `web/src/api.ts`
  and `web/src/liveChannels.ts` (read them).

## Quality bar
Production code, no TODOs, no mock data in the component, no dead props. Keep it small and readable.

## Report (end your final message with this)
Status: done|partial|blocked. Files changed. Design decisions (1-3 lines). Known issues.
