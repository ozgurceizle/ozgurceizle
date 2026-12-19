# 02 Opus: Web player engine — device tiers, buffers, quality guard, codecs, live buffering, auto-hide

## Context
Project C:\Users\kullanici\Desktop\Projeler\ozgurceizle — "Özgürce İzle", Tauri v2 + React 19 + Vite + hls.js. Read
`.team/PLAN.md` first (source of truth; the contracts below are copied from it). The web player
`web/src/player/HlsPlayer.tsx` (~98 KB) plays desktop films/series and ALL live TV (also inside the Android TV / Mi Stick
and phone WebViews). Today every TV is "low memory": `isLowMemoryDevice()` (HlsPlayer.tsx:179-183) → `bufferProfile()`
(`playerUtils.ts:74-77`, 60 MB on TV) applied at HlsPlayer.tsx:1041-1073; `useAutoHide(canHide, delay=2800)`
(`useAutoHide.ts:17`, called at HlsPlayer.tsx:479). There is no dropped-frame quality drop, no codec check, live and VOD
share one buffer config, `lowLatencyMode:false`, no `liveSyncDuration`. Existing behaviour must not break: offline
recovery (:1090-1154, :1198-1210), stall watchdog (:1174-1196), teardown (:1228-1243), quality cap setting
(`web/src/quality.ts`), thumbnails, stats overlay (PlaybackStats.tsx), all keyboard shortcuts.
A benchmark exists: `npm run bench` (see docs/perf/README.md); baseline in docs/perf/baseline.*.

## Your task
1. New `web/src/player/deviceProfile.ts`:
```ts
export type DeviceTier = 'mistick' | 'androidtv' | 'mobile' | 'desktop';
export interface DeviceEnv { ua: string; deviceMemory?: number; cores?: number; tvLayout: boolean; coarsePointer: boolean; screenWidth: number; dpr: number }
export function readDeviceEnv(): DeviceEnv;
export function detectDeviceTier(env: DeviceEnv): DeviceTier;
export const deviceTier: DeviceTier;           // computed once at module load (guard for non-browser test env)
export interface PlayerUiProfile { hideDelayMs: number; controlScale: 'large' | 'touch' | 'compact'; menuPlacement: 'side' | 'sheet' | 'popover'; thumbnails: 'off' | 'light' | 'full'; heavyEffects: boolean }
export function uiProfile(tier: DeviceTier): PlayerUiProfile;
```
   Rules: TV = `isTv` from `web/src/tv.ts` or `tvLayout` (document has `data-tv`). `mistick` = TV and (deviceMemory ≤ 2 or
   cores ≤ 4 or screenWidth*dpr ≤ 1280); other TV → `androidtv`. `mobile` = Android/iOS mobile UA or coarse pointer
   without hover. Else desktop. uiProfile: mistick {5000,'large','side','off',false}, androidtv {5000,'large','side','light',false},
   mobile {3000,'touch','sheet','off',false} (thumbnails 'off' on Android WebView as today), desktop {2500,'compact','popover','full',true}.
   Also set `document.documentElement.dataset.tier = deviceTier` once (CSS hook, e.g. to drop heavy effects).
2. `bufferProfile(tier: DeviceTier, kind: 'vod' | 'live'): BufferProfile` in `playerUtils.ts` (replace the boolean
   signature; update all callers and tests). VOD: mistick 15/5 s/20 MB, androidtv 30/10/40, mobile 25/10/35, desktop
   60/30/100 (ahead/back/MB; maxAhead = ahead*2, but mistick maxAhead = 20). Live: back buffer 5 (mistick) / 10 / 10 / 30,
   ahead limited to ~ liveSync window, plus hls live options: `liveSyncDurationCount: 3`, `liveMaxLatencyDurationCount: 10`
   (mistick: 4 / 12 for stability), `maxLiveSyncPlaybackRate: 1.1` on non-mistick. Export a pure `hlsConfigFor(tier, kind)`
   returning the hls.js config subset so it can be unit-tested; HlsPlayer spreads it.
3. New `web/src/player/qualityGuard.ts`: `createQualityGuard(video, hls, opts?)` → `{ stop(): void }`. Every 2 s read
   `video.getVideoPlaybackQuality()`; if dropped/total over the last 10 s > 5 % (and total ≥ 100 frames), set
   `hls.autoLevelCapping` one level below the current level (never below 0) and log once via `logError`-free console.info;
   after 60 s with < 1 % drops, raise the cap by one step (never above the user's quality cap from quality.ts — read how
   HlsPlayer applies it and respect it). Pause-aware (no counting while paused/hidden). Also set hls `capLevelOnFPSDrop: true`
   only if it does not conflict. Unit tests with fake timers and a fake video/hls.
4. New `web/src/player/codecSupport.ts`: `filterPlayableLevels(levels)` / `maxDecodableHeight()` using
   `MediaSource.isTypeSupported(\`video/mp4; codecs="${codec}"\`)` (and `navigator.mediaCapabilities.decodingInfo` when
   available, async, cached) to remove HEVC/AV1/4K levels the device cannot decode; apply on `MANIFEST_PARSED` via
   `hls.autoLevelCapping`/`hls.removeLevel` (pick the safe one for hls.js 1.5; never remove the last level). Tests.
5. Auto-hide: `useAutoHide(canHide, uiProfile(deviceTier).hideDelayMs)` in HlsPlayer.tsx (TV 5 s, mobile 3 s, desktop 2.5 s).
6. Replace `isLowMemoryDevice()` usages with the tier. Thumbnails gating (:327-331) follows `uiProfile().thumbnails`
   ('off' → none; 'light' → keep existing behaviour but only when not live; 'full' as today).
7. Keep the low-power CSS: when tier is mistick, no backdrop-filter in player CSS (check `player.module.css` for
   backdrop-filter / heavy shadows and gate them with `:root[data-tier="mistick"]` overrides inside player.module.css).

## You own (only edit these)
`web/src/player/deviceProfile.ts` (+test), `qualityGuard.ts` (+test), `codecSupport.ts` (+test), `playerUtils.ts`,
`playerUtils.test.ts`, `useAutoHide.ts`, `web/src/player/HlsPlayer.tsx` (engine/config/auto-hide parts only — do not
restructure key handling or JSX; another package will change shortcuts later), `web/src/player/player.module.css`
(low-power overrides only), `web/src/player/thumbnails.ts` if needed. Nothing else; others edit Player.tsx, history.ts,
LiveBanner.*, Kotlin files concurrently.

## Acceptance criteria
- `npx tsc` clean; `npx vitest run` all pass (baseline 299+), new tests for the 3 modules and bufferProfile/hlsConfigFor.
- `npm run build` succeeds.
- `npm run bench -- --label after-02 --runs 3` runs; compare with `node scripts/bench/compare.mjs docs/perf/baseline.json docs/perf/after-02.json`
  and include the table in your report. No regression on desktop TTFF/dropped frames; mistick memory/heap should drop.
  If the bench drive breaks because of your change, fix the selector in scripts/bench/drive.mjs only.

## Quality bar
Production code; no TODOs, no dead options; handle missing APIs (getVideoPlaybackQuality, mediaCapabilities,
deviceMemory undefined). Keep HlsPlayer edits surgical. Comments in Turkish like the codebase. You may use your own
sub-agents for independent modules.

## Report
Status, files changed, verification commands + results, bench compare table, risks.
