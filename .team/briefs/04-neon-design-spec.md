# 04 Neon: Design spec for the three device-specific player UIs

## Context
Project C:\Users\kullanici\Desktop\Projeler\ozgurceizle — "Özgürce İzle" (Tauri v2 + React 19, hls.js web player
`web/src/player/HlsPlayer.tsx` with `player.module.css`, `PlayerTimeline.tsx`, `PlayerOverlays.tsx`, `PlayerSettings.tsx`,
`AudioSubtitlePanel.tsx`, `ChannelsPanel.tsx`, `EpisodesPanel.tsx`, `usePlayerGestures.ts`; wrapper `web/src/Player.tsx`).
Read `.team/PLAN.md`. One playback engine, three UIs: TV/Mi Stick (remote, big controls, side panel menus, 5 s hide),
mobile (touch, bottom sheets, 3 s hide), desktop (mouse+keyboard, compact translucent bar, popovers, 2.5 s hide).
A device tier module is being built: `deviceTier` ('mistick'|'androidtv'|'mobile'|'desktop'), `uiProfile(tier)` →
{hideDelayMs, controlScale 'large'|'touch'|'compact', menuPlacement 'side'|'sheet'|'popover', thumbnails, heavyEffects},
and `document.documentElement.dataset.tier`.

## Your task (design + exact implementation plan, no code edits)
Study the current player code and CSS thoroughly, then write `.team/design-player.md` (English or Turkish) that later
implementation packages will follow verbatim:
1. Current state: what the control bar, timeline, menus and overlays look like now per device (file:line refs).
2. Per device (TV, mobile, desktop): layout of the control layer (what is visible, sizes in rem/tokens, spacing,
   typography, focus/hover/pressed states), menu placement (TV right side panel, mobile bottom sheet with drag handle,
   desktop popover anchored to its button), and behaviour:
   - TV: OK play/pause; Up opens audio/subtitle side panel; Down opens episodes (VOD) / channel list (live); hold
     left/right accelerating seek with an on-screen target time chip; focus ring spec (thickness, colour, scale);
     menus never pause playback; Back closes panel → hides controls → exits.
   - Mobile: double-tap sides ±10 s ripple, left-edge vertical swipe brightness / right-edge vertical swipe volume with
     a vertical level indicator, long-press 2× pill, screen lock button (locked: only an unlock button appears on tap),
     PiP button, rotate/fullscreen behaviour (lock to landscape when fullscreen on phones; portrait shows video on top
     with info below if feasible — say what is feasible in the current structure).
   - Desktop: minimal translucent bar (what blur/opacity — allowed on desktop only), hover frame preview on timeline
     (exists), shortcuts overlay, mini player (exists), cinema/theater mode (define exactly: dims app chrome, video
     max-width, toggled with T key and a button; how it interacts with fullscreen and the mini player).
   - Live: CANLI badge, "Canlıya dön", channel splash + now/next banner (component `web/src/player/LiveBanner.tsx`
     exists — read it), fast zap with remote ChannelUp/Down and on TV also Up/Down when no panel is open? Decide and
     justify a remote key map that has no conflicts with "Up = audio/subtitle, Down = channel list". DVR seek back
     where the stream's live window allows.
3. CSS strategy: how to express the three UIs with `:root[data-tier=...]` / data attributes in `player.module.css`
   without forking components; which existing selectors change; tokens to use (`var(--color-*)`, `--spacing-*`,
   `--radius-*`); no backdrop-filter or infinite animations on TV tiers.
4. Component plan: for each change, which file and which function/JSX block, in order, as small numbered steps,
   so two implementation agents can work without touching the same file at the same time. Flag any refactor of
   HlsPlayer.tsx (98 KB) that would make it safer (e.g. extracting a `usePlayerKeys` hook) and where exactly.
5. Acceptance checklist per device (observable behaviour) usable for QA.
Use the `impeccable` design standards: deliberate spacing and type scale, clear states, no generic AI look, no emoji.

## You own
Only `.team/design-player.md` (create it). Do not edit any source file.

## Report (end your final message with this)
Status. Path of the spec. The 5 most important decisions. Open questions for the lead.
