# Device-Specific Player UI Specification — Özgürce İzle

Single playback engine (`web/src/player/HlsPlayer.tsx`), three deliberate device-specific UIs driven by `deviceTier` (`'mistick' | 'androidtv' | 'mobile' | 'desktop'`), `uiProfile(tier)` (`web/src/player/deviceProfile.ts`), and `:root[data-tier="..."]` CSS tokens.

- **Mode:** Operate / Experience (video dominates the viewport; chrome recedes when idle, surfaces immediately with earned familiarity when invoked)
- **Design System:** Astryx tokens (`--color-*`, `--spacing-*`, `--radius-*`, `--font-size-*`, `--duration-*`, `--shadow-*`). No raw hex literals or arbitrary px values in new rules.
- **Copy Language:** Exact Turkish UI strings are quoted inline (e.g., `"CANLI"`, `"Canlıya dön"`, `"Kilidi aç"`). Zero emojis anywhere in player chrome.
- **Scope Rule:** This document is the verbatim contract for Packages 02, 04, 05, 06, and 07 in `.team/PLAN.md`. Do not fork `HlsPlayer.tsx` per device.

---

## 1. Current State Audit

Every finding below references the exact incumbent source file and line numbers.

### 1.1 Control Layer & Auto-Hide
- **Control chrome layout** (`web/src/player/HlsPlayer.tsx:1808-1953`, `web/src/player/player.module.css:128-314`): `.chrome` renders a 34%-tall bottom gradient scrim (`player.module.css:129-130`), a floating top-left `.backFloating` button (`HlsPlayer.tsx:1810-1821`, `player.module.css:153-161`), and `.bottom` containing `<Transport>` plus a single flex `.row`.
- **Hardcoded auto-hide delay** (`web/src/player/useAutoHide.ts:16`, `HlsPlayer.tsx:524`): `useAutoHide` defaults to `2800 ms` and `HlsPlayer` never passes a device-specific delay (required: TV `5000 ms`, mobile `3000 ms`, desktop `2500 ms`).
- **Center buttons** (`HlsPlayer.tsx:1776-1805`, `player.module.css:318-376`): `72 px` primary play/pause button and `48 px` `±10 s` `.stepButton` buttons, hidden on `(hover: hover) and (pointer: fine)` (`player.module.css:373-376`).
- **Breakpoint-driven heuristics instead of device tier** (`player.module.css:268, 286, 290-314`): visibility and touch sizing rely on `(hover: none) and (pointer: coarse)` and viewport widths (`50rem`, `41rem`, `32rem`, `26rem`), which misclassify Android TV WebViews and narrow desktop windows.
- **Android volume & mobile PiP gaps**:
  - The volume cluster is hidden entirely when `isAndroid` (`HlsPlayer.tsx:1844`).
  - The PiP button carries `.hideCompact` (`HlsPlayer.tsx:1940`), hiding it on viewports `<= 41rem` (all phones in portrait).
- **Light-mode contrast defect**: `player.module.css` draws scrims and overlay text with `--color-background-body` (`#f1f1f1` in light mode) and `--color-text-primary` (`#000000` in light mode). In contrast, `web/src/player/liveBanner.module.css` correctly anchors to `--color-on-light` (`#111111`) and `--color-on-dark` (`#ffffff`).
- **Legacy `cinemaMode` naming collision** (`web/src/player/player.types.ts:106`, `HlsPlayer.tsx:394, 830, 1217, 1301`): `cinemaMode` is the watch-party lock flag (disables seek, hides timeline, prevents pause, locks speed to `1×`). Desktop theater mode **must** use a new `theaterMode` prop and state — never reuse `cinemaMode`.

### 1.2 Timeline & Thumbnails
- **Timeline structure** (`web/src/player/PlayerTimeline.tsx:41-200`, `web/src/player/player.module.css:380-478, 938-974`): `44 px` hit target (`--spacing-11`), `4 px` track expanding to `6 px` on hover/focus/drag, colored `.mark` ranges/points for `intro`, `credits`, `scene`, `resume`, and `loop` (`Player.tsx:480-494`, `HlsPlayer.tsx:508-511`).
- **Touch vertical fine-scrub** (`web/src/player/fineScrub.ts:1-8`, `PlayerTimeline.tsx:78-86`): lifting the finger vertically while dragging scales precision `1× → 4× → 8× → 32×`.
- **Hover frame preview** (`web/src/player/thumbnails.ts:183-211`, `HlsPlayer.tsx:396-400`): hidden second `<video>` + lowest HLS level, `192×108` JPEG, `10 s` buckets, disabled when `!canSeek || isAndroid || deviceMemory <= 2`.
- **Live DVR gap**: `HlsPlayer.tsx:394` defines `canSeek = !cinemaMode && !isLive`, and `Transport` (`HlsPlayer.tsx:218`) returns `null` when `!canSeek`. Even when an HLS live stream exposes a sliding `video.seekable` window, users cannot scrub back.

### 1.3 Menus & Panels
- **`PlayerSettings`** (`web/src/player/PlayerSettings.tsx:45-204`): switches between Astryx `BottomSheet` and `DropdownMenu` via `useMediaQuery('(hover: none) and (pointer: coarse)')`. There is **no** TV side-panel presentation; TV WebViews receive nested desktop dropdown menus.
- **`AudioSubtitlePanel`** (`web/src/player/AudioSubtitlePanel.tsx:33-124`): owns internal `open` state (cannot be triggered by TV `ArrowUp`), uses `<Popover presentation="adaptive" width={520}>`, and has no TV side-panel presentation.
- **`EpisodesPanel` & `ChannelsPanel`** (`web/src/player/EpisodesPanel.tsx:18-154`, `web/src/player/ChannelsPanel.tsx:86-214`): always mounted inside `.sidePanel` (`HlsPlayer.tsx:1955`, `player.module.css:991-1005`, `width: min(440px, 92%)`, `z-index: 10`). On mobile phones, these still slide in from the right instead of opening as bottom sheets.
- **TV live channel-list wiring bug**: `web/src/TvApp.tsx:661-686` does **not** pass `liveList`, `liveIndex`, or `onLiveSelect` to `<Player>` (unlike `web/src/App.tsx:1173-1175`). As a result, `hasChannelList` (`Player.tsx:301`) is always `false` in `TvApp`, making `ChannelsPanel` unreachable on TV.

### 1.4 Overlays, Gestures, Live Banner & Key Handling
- **Gestures** (`web/src/player/usePlayerGestures.ts:62-250`, `web/src/player/PlayerOverlays.tsx:9-33`): implements double-tap `±10 s` ripple (with `700 ms` chaining), horizontal swipe seek pill, and `480 ms` long-press `2×` speed pill. Missing: vertical edge-swipes (brightness / volume), vertical level meter, and screen lock.
- **Live edge** (`web/src/player/LiveEdge.tsx:13-61`): polls `liveTarget()` every `2 s`; displays `"CANLI"` or `"Canlıya dön"` button when `>= 10 s` behind the live edge. Does not show numeric lag duration.
- **Live banner** (`web/src/player/LiveBanner.tsx:1-124`, `web/src/player/liveBanner.module.css:1-424`): already implemented (Package 03) with `mode: 'splash' | 'banner'`, `scale: 'large' | 'touch' | 'compact'`, zero blur, and zero infinite animations. Not yet wired into `Player.tsx` / `HlsPlayer.tsx`.
- **Shortcuts overlay** (`web/src/ShortcutsDialog.tsx:1-117`, `web/src/App.tsx:465-481`): pressing `?` is blocked whenever `player` is open; `HlsPlayer.tsx:1762-1774` only renders a one-time `12 s` `.tip` pill.
- **Shell framing** (`web/src/Player.tsx:1525-1531`, `web/src/App.tsx:690, 1076`): `<Player>` mounts inside `<Dialog isOpen variant="fullscreen" padding={0}>`; `App.tsx` hides `topNav` and `DetailPage` while `player` is open.
- **Split remote/keyboard handling** (`web/src/tv.ts:288-353`, `web/src/tv.css:5-47`, `web/src/useLiveKeys.ts:1-74`, `web/src/Player.tsx:794-821`, `HlsPlayer.tsx:1265-1330`): key capture is fragmented across 5 files. `tv.ts:335-337` hardcodes `dir !== 'down'` inside the player, and `tv.css:5-9` forces a `4 px` solid white outline that washes out over bright video frames.

---

## 2. Device-Specific UI Specifications

### 2.1 Shared Media Surface Contract (All Tiers)

All video overlays live inside `.surface`, which defines theme-independent dark-media tokens so light app themes never degrade contrast over video:

| Token | Value | Purpose |
|---|---|---|
| `--player-scrim-base` | `var(--color-on-light)` (`#111111`) | Scrims, panel surfaces, focus halo |
| `--player-ink` | `var(--color-on-dark)` (`#ffffff`) | Primary icons, titles, active time |
| `--player-ink-muted` | `color-mix(in srgb, var(--color-on-dark) 78%, transparent)` | Subtitles, remote hints, secondary metadata |
| `--player-border` | `color-mix(in srgb, var(--color-on-dark) 18%, transparent)` | Dock border, side-panel divider, chips |
| `--player-accent` | `var(--color-accent)` (`#a3f635` in Özgürce) | Focus ring, played track, selected rail, primary action |
| `--player-on-accent` | `var(--color-on-accent)` (`#111111`) | Icon/label sitting on `--player-accent` |

**Accent restraint rule:** `--player-accent` is reserved strictly for active playback progress, focus rings, current-item selection indicators, and primary CTAs. Never use it for passive labels or decorative fills.

#### Deterministic Z-Index Stack

| `z-index` | Layer |
|---|---|
| `1` | `<video>` + optional FSR `<canvas>` |
| `2` | `.artwork` pre-playback backdrop |
| `3` | `.gestures` pointer/touch hit surface |
| `4` | `.subtitles` caption layer |
| `5` | `.center` (play/step buttons), `.ripple`, `.pauseInfo`, `.gestureMeter` |
| `6` | `.chrome` (top bar + bottom bar), `.backFloating`, `.undoSeek` |
| `7` | `.pill`, `.seekChip` (TV target time chip), `.overlaySlot` (skip intro / next episode), `LiveBanner[data-mode='banner']`, `PlaybackStats`, `.loopBadge`, `.lockOverlay` |
| `8` | `LoadingOverlay`, `ErrorOverlay`, `LiveBanner[data-mode='splash']` |
| `10` | `.sidePanel` (TV right drawer / desktop right panel) |
| `11` | `.centerOverlay` (parental limit dialog, desktop `ShortcutsOverlay`) |
| Top Layer | Native popover / `<dialog>`: desktop `DropdownMenu` & `Popover`, mobile `BottomSheet` |

---

### 2.2 TV & Mi Stick (`mistick` | `androidtv`)

Profile contract: `hideDelayMs: 5000`, `controlScale: 'large'`, `menuPlacement: 'side'`, `heavyEffects: false`, `thumbnails: 'off'` (`mistick`) / `'light'` (`androidtv`).

#### Layout & Typography (10-Foot Viewing Distance)
- **Overscan safe insets:** `padding-inline: var(--spacing-8)` (`2rem`), `padding-block: var(--spacing-6)` (`1.5rem`).
- **Top strip** (fades with `.chrome`, no floating Back button required in TV tab order):
  - Left: title (`--font-size-2xl` / `1.5rem`, weight `700`, single line ellipsis) + subtitle (`--font-size-base` / `0.875rem`, `--player-ink-muted`, e.g., `"1. Sezon 3. Bölüm"` or channel group).
  - Right: wall-clock `HH:MM` (`--font-size-lg` / `1.0625rem`, `tabular-nums`, `--player-ink-muted`) + `LiveEdge` `"CANLI"` badge when live.
- **Bottom scrim:** linear gradient only — **no `backdrop-filter`**:
  ```css
  background: linear-gradient(
    to top,
    color-mix(in srgb, var(--player-scrim-base) 96%, transparent) 0%,
    color-mix(in srgb, var(--player-scrim-base) 72%, transparent) 48%,
    transparent 100%
  );
  ```
- **Timeline** (VOD, or Live with DVR window `>= 15 s`):
  - Hit height: `var(--spacing-10)` (`2.5rem`).
  - Track height: `var(--spacing-2)` (`0.5rem`), expands to `var(--spacing-2-5, 0.625rem)` when focused.
  - Thumb: `1.25rem` diameter, `--player-accent` fill with `2px solid var(--player-scrim-base)` ring.
- **Control row** (single horizontal row, `gap: var(--spacing-3)`):
  - Icon buttons: `3.25rem × 3.25rem` (`52 px`), icon `1.5rem` (`24 px`), `border-radius: var(--radius-element)`.
  - Labeled pill buttons: `min-height: 3rem` (`48 px`), `padding-inline: var(--spacing-4)`, `--font-size-lg` (`1.0625rem`), weight `600`.
  - Left cluster: Play/Pause, `TimeText` (or `LiveEdge` `"CANLI"` / `"Canlıya dön"`), `--font-size-lg`, `tabular-nums`.
  - Right cluster:
    - Live: Prev/Next channel icons + `"Kanallar"` (`↓`).
    - VOD series: `"Bölümler"` (`↓`) + Next Episode icon (when available).
    - All: `"Ses / Altyazı"` (`↑`), `"Ayarlar"` (Quality, Speed, Audio/Picture effects, Sleep, Stats).
  - **Hidden on TV:** Volume slider (hardware volume keys own it), Screenshot, Mini Player, PiP, Fullscreen toggle (TV is always fullscreen), keyboard `.tip`.
- **Remote hint line** (below control row, visible only with `.chrome`, `--font-size-sm` / `0.75rem`, `--player-ink-muted`):
  - VOD series: `OK Oynat/Duraklat · ↑ Ses ve Altyazı · ↓ Bölümler · ← → Basılı tut sar`
  - VOD movie: `OK Oynat/Duraklat · ↑ Ses ve Altyazı · ← → Basılı tut sar`
  - Live (DVR): `OK Oynat/Duraklat · ↑ Ses ve Altyazı · ↓ Kanallar · ← → Geri sar · CH+/− Kanal`
  - Live (no DVR): `OK Oynat/Duraklat · ↑ Ses ve Altyazı · ↓ Kanallar · ← → / CH+/− Kanal değiştir`

#### Focus Ring & Interactive States (10-Foot Spec)
| State | Visual Specification |
|---|---|
| Default | Transparent bg (or `color-mix(in srgb, var(--player-ink) 8%, transparent)` on labeled chips), `--player-ink` |
| Focus-visible | `outline: 3px solid var(--player-accent); outline-offset: 3px; box-shadow: 0 0 0 1px var(--player-scrim-base);` (dark halo prevents lime ring washout on white frames) |
| Focus scale | `transform: scale(1.06)` on bar buttons; `transform: scale(1.02)` on side-panel rows; `transform: none` on timeline slider |
| Active / pressed | `transform: scale(0.97); background: color-mix(in srgb, var(--player-accent) 22%, var(--player-scrim-base));` |
| Selected (panel row) | `3px` left border `--player-accent`, check icon in `--player-accent`, bg `color-mix(in srgb, var(--player-accent) 12%, transparent)` |
| Disabled | `opacity: 0.45`, remains focusable via `aria-disabled="true"` so D-pad focus never drops into `<body>` |
| Motion (`androidtv`) | `transition: transform var(--duration-fast) ease-out` |
| Motion (`mistick`) | `transition: none; animation: none` (zero compositor churn on low-end GPU) |

#### Side Panel Spec (`menuPlacement: 'side'`)
- **Geometry:** Right-docked drawer, `width: min(24rem, 42vw)`, `height: 100%`, `background: color-mix(in srgb, var(--player-scrim-base) 94%, transparent)`, `border-left: 1px solid var(--player-border)`. **Zero `backdrop-filter`. Zero box-shadow animation.**
- **Motion:** `androidtv` slides with `opacity` + `translateX(var(--spacing-4))` (`var(--duration-fast)` ease-out); `mistick` renders instantaneously (`animation: none`).
- **Continuous playback:** Opening Audio/Subtitles, Episodes, Channels, or Settings **never** pauses video. Playback continues visibly in the unobstructed left `58%` of the frame.
- **Single-panel exclusivity:** Managed by one union state `activeSidePanel: 'none' | 'av' | 'episodes' | 'channels' | 'settings'`. Opening any panel hides `.chrome` (`data-visible="false"`), moves focus immediately to the current/selected row inside the panel, and traps D-pad focus inside the panel until closed.
- **Row metrics:** `min-height: 3.5rem` (`56 px`), `padding: var(--spacing-3) var(--spacing-4)`, label `--font-size-lg` (`1.0625rem`), description `--font-size-sm` (`0.75rem`, `--player-ink-muted`).

#### Hold-to-Accelerate Seek & Target Time Chip
- **Short tap (`ArrowLeft` / `ArrowRight`, released `< 350 ms`, no repeat):** immediate `±10 s` seek + transient `.pill`.
- **Hold (`>= 350 ms` or `event.repeat`):** enters buffered scrub mode. **Never** writes `video.currentTime` on intermediate ticks.
- **Acceleration schedule** (`200 ms` tick interval):

| Hold Duration | Step per Tick | Effective Rate | Chip Badge |
|---|---|---|---|
| `0.0 – 1.5 s` | `±10 s` | `50 s/s` | `×1` (omitted) |
| `1.5 – 3.5 s` | `±30 s` | `150 s/s` | `×3` |
| `3.5 – 6.0 s` | `±60 s` | `300 s/s` | `×6` |
| `> 6.0 s` | `±120 s` | `600 s/s` | `×12` |

- **Target time chip (`.seekChip`):** anchored above the timeline thumb (`left: clamp(5rem, var(--preview-left), calc(100% - 5rem))`), `background: color-mix(in srgb, var(--player-scrim-base) 94%, transparent)`, `border: 1px solid var(--player-border)`, `border-radius: var(--radius-element)`, `padding: var(--spacing-2) var(--spacing-3)`. Displays:
  1. Optional `16:9` preview frame (`androidtv` only when `thumbnails === 'light'`; never rendered on `mistick`).
  2. Target timestamp (`--font-size-xl`, bold, `tabular-nums`). On live DVR, displays relative offset (`−04:20`) or `"CANLI"`.
  3. Signed delta (`+02:30` / `−00:40`) in `--player-accent`.
  4. Speed multiplier badge (`×3` / `×6` / `×12`) when tier `> 1`.
- **Commit & cancel:** `keyup` (or `window` `blur`) commits a single `commitSeek(target)`. Pressing `Back` / `Escape` during hold cancels scrub and leaves playback position untouched.

#### TV Remote Key Map (Zero Conflicts)

| Key | (A) Idle / Controls Hidden | (B) Controls Visible (Focus on Bar) | (C) Side Panel Open |
|---|---|---|---|
| `OK` / `Enter` / `Select` | Play/Pause + show controls (`5 s`) | Activate focused control | Select focused row (stays playing) |
| `ArrowUp` | Open **Audio & Subtitles** side panel (`'av'`). Fallback to `'settings'` if live stream has 1 audio track and 0 subtitles. | Move focus up (timeline) or exit bar to `.surface` | Move focus to previous row (wraps or stops at top) |
| `ArrowDown` | VOD series: open **Episodes** panel (`'episodes'`). Live: open **Channels** panel (`'channels'`, focused on current channel). VOD movie: show & focus control bar. | Move focus down onto bar buttons | Move focus to next row |
| `ArrowLeft` / `ArrowRight` | VOD or Live-with-DVR (`seekableSpan >= 15 s`): tap `±10 s`, hold = accelerating scrub + `.seekChip`. Live **without** DVR: fast zap (`Left` = prev channel, `Right` = next channel). | Navigate adjacent bar buttons (timeline slider scrubs when focused) | Switch season/group tab when tab is focused; otherwise ignored |
| `ChannelUp` / `PageUp` | Live: previous channel (`-1`). VOD series: previous episode (`-1`). | Same | Ignored (panel owns focus) |
| `ChannelDown` / `PageDown` | Live: next channel (`+1`). VOD series: next episode (`+1`). | Same | Ignored (panel owns focus) |
| `0–9` | Live: direct channel number entry (`useLiveKeys.ts`, `2 s` commit). VOD: jump to `0%–90%`. | Same | Typing into `ChannelsPanel` search input if focused |
| `Backspace` / `MediaLast` | Live: return to previous channel (`useLiveKeys.ts`). | Same | Delete char if search focused; otherwise close panel |
| `MediaPlayPause` / `Play` / `Pause` | Toggle / set transport immediately | Same | Same |
| `MediaFastForward` / `Rewind` | `±10 s` seek (VOD / Live-with-DVR) | Same | Same |
| `Info` / `I` | Live: trigger `LiveBanner` (`mode='banner'`, `5 s`) without opening controls | Same | Ignored |
| `Back` / `Escape` | **Stage 3:** Exit player (`onBack()`) | **Stage 2:** Hide controls (`chrome.hide()`), blur to `.surface` | **Stage 1:** Clear search (if non-empty) or close panel, return focus to `.surface` |

**Design justification (Up/Down vs Live Zap):**
`ArrowUp` and `ArrowDown` never change channels. Accidentally leaning on `Up`/`Down` during a live match would drop the stream and trigger rebuffering, whereas keeping `Up` = Audio/Subtitles and `Down` = Episodes/Channels creates identical muscle memory across VOD and Live. Fast zapping works cleanly via dedicated `ChannelUp`/`ChannelDown` (`PageUp`/`PageDown`) keys on full remotes **and** via `ArrowLeft`/`ArrowRight` on D-pad-only Mi Stick remotes when no DVR window is present.

*(Polarity note: preserves existing `Player.tsx:814` mapping where `ChannelUp`/`PageUp` steps `-1` and `ChannelDown`/`PageDown` steps `+1`.)*

---

### 2.3 Mobile (`mobile`)

Profile contract: `hideDelayMs: 3000`, `controlScale: 'touch'`, `menuPlacement: 'sheet'`, `thumbnails: 'off'`, `heavyEffects: false`.

#### Control Layer Layout
- **Safe-area insets:** Apply `env(safe-area-inset-top | right | bottom | left)` on top bar, bottom bar, and unlock pill.
- **Minimum touch target:** `2.75rem × 2.75rem` (`44 px × 44 px`) on every interactive control (`--spacing-11`).
- **Top bar** (`padding: var(--spacing-3) max(var(--spacing-4), env(safe-area-inset-right/left))`):
  - Left: Back icon (`44×44 px`) + single-line Title (`--font-size-base` / `0.875rem`, weight `600`) & Subtitle (`--font-size-xs`, `--player-ink-muted`).
  - Right: Screen Lock (`LockSimple`, `"Ekranı kilitle"`), PiP (`PictureInPicture` when `pipSupported` — **remove `.hideCompact`**), Cast (`Screencast` when available).
- **Center cluster** (visible with `.chrome` and unlocked):
  - `−10 s` (`3rem`), Play/Pause (`4rem`, `border-radius: var(--radius-full)`), `+10 s` (`3rem`), `gap: clamp(var(--spacing-6), 10vw, var(--spacing-12))`.
- **Bottom bar:**
  - Row 1 (`PlayerTimeline`, hidden on non-DVR live): `44 px` hit target, `4 px` track, always-visible `1.125rem` (`18 px`) thumb scaling to `1.25×` while dragging. Preserves `fineScrub.ts` vertical lift (`"↑ Hassas sar"` → `×4`, `×8`, `×32`).
  - Row 2: Left: `TimeText` (or `LiveEdge` `"CANLI"` / `"Canlıya dön"`). Right: Episodes/Channels button, Audio & Subtitles button, Settings button, Fullscreen/Rotate toggle (`ArrowsOut` / `ArrowsIn`).
- **Hidden on mobile:** Duplicate bottom Play/Pause & `±10 s`, Volume slider, Screenshot, Mini Player, keyboard `.tip`.

#### Touch Gestures (`usePlayerGestures.ts`)
- **Single tap (unlocked):** `chrome.toggle()` (`3 s` auto-hide).
- **Double-tap left `36%` / right `36%` (VOD & Live-with-DVR):** `−10 s` / `+10 s` with existing `.ripple` and `700 ms` chaining.
- **Long-press (`480 ms`, VOD):** temporary `2×` speed with top-center pill (`"2× hız"`); restores previous rate on release.
- **Horizontal drag (`|dx| > |dy| * 1.3`, slop `12 px`):** seek preview pill, commits on release.
- **Vertical edge-swipe (NEW — Brightness left `25%`, Volume right `25%`):**
  - Activates on `|dy| > |dx| * 1.3` and `|dy| >= 16 px`. Requires `touch-action: none` on `[data-tier='mobile'] .gestures`.
  - Sensitivity: dragging across `60%` of player height spans the full range.
  - **Left edge — Brightness:** session-only range `20%–150%` (default `100%`, never mutates `settings.picture`).
    - `< 100%`: adjusts `.brightnessDimmer` overlay (`background: var(--player-scrim-base); opacity: (100 - level) / 100;`, capped at `0.8`, zero GPU filter cost).
    - `> 100%`: applies `filter: brightness(${level}%)` on `<video>`.
    - If a native bridge `window.OzgurceizleMobile?.setBrightness(0..1)` exists later, delegate directly and leave dimmer at `0`.
  - **Right edge — Volume:** range `0%–100%`, updates `video.volume` / `muted` (or delegates to native audio bridge if exposed).
  - **Vertical level indicator (`.gestureMeter`):** anchored opposite the active thumb (`right: var(--spacing-5)` for left-edge brightness, `left: var(--spacing-5)` for right-edge volume, vertically centered).
    - Dimensions: `width: 2.75rem`, `height: 10rem`, `border-radius: var(--radius-full)`, `background: color-mix(in srgb, var(--player-scrim-base) 88%, transparent)`, `border: 1px solid var(--player-border)`.
    - Contents: top Phosphor icon (`Sun` or `SpeakerHigh`/`SpeakerSlash`), centered `4 px` vertical track with `transform: scaleY(norm)` fill in `--player-accent` (`transform-origin: bottom`), bottom `%` readout (`tabular-nums`, `--font-size-xs`).
    - Auto-hides `800 ms` after release. **Does not** wake the full control bar.

#### Screen Lock
- Tapping top-bar Lock sets `isLocked = true`.
- While locked: `.chrome`, `.center`, `.sidePanel`, and all seek/swipe/`2×` gestures are disabled.
- Tapping anywhere while locked reveals only `.unlockPill` (bottom-center above safe area, `min-height: 3rem`, `padding-inline: var(--spacing-5)`, `border-radius: var(--radius-full)`, `border: 1px solid var(--player-accent)`, `background: color-mix(in srgb, var(--player-scrim-base) 90%, transparent)`, `LockSimple` icon + `"Kilidi aç"`) for `2500 ms`.
- Tapping `.unlockPill` unlocks and shows controls for `3 s`.
- Hardware `Back` while locked flashes `.pill` (`"Ekran kilitli — önce kilidi aç"`) for `1800 ms` and does **not** exit playback.

#### Bottom Sheets (`menuPlacement: 'sheet'`)
- `PlayerSettings`, `AudioSubtitlePanel`, `EpisodesPanel`, and `ChannelsPanel` all open as Astryx `BottomSheet` (`height="hug"`, `max-height: 72dvh`, rounded top corners `var(--radius-page)`).
- Visible drag handle at top: `width: 2.25rem`, `height: 0.25rem`, `border-radius: var(--radius-full)`, `background: var(--color-border-emphasized)`, centered with `margin-block: var(--spacing-2) var(--spacing-1)`.
- Row `min-height: 2.75rem` (`44 px`); bottom padding includes `env(safe-area-inset-bottom)`.
- Playback continues behind the sheet.

#### Rotate / Fullscreen & Portrait Split Feasibility
- **Fullscreen orientation lock:** On `data-tier="mobile"`, entering fullscreen calls `screen.orientation?.lock?.('landscape').catch(() => {})` (graceful no-op on iOS Safari where `webkitEnterFullscreen` handles orientation). Exiting fullscreen or closing the player calls `screen.orientation?.unlock?.()`.
- **Portrait split layout feasibility:**
  - Today, `Player.tsx:1525` mounts inside `<Dialog isOpen variant="fullscreen" padding={0}>`, owning the full viewport while `App.tsx` hides `DetailPage`.
  - **Feasible without refactoring `App.tsx`:** Inside `Player.tsx`'s `<Dialog>`, when `deviceTier === 'mobile' && !isFullscreen` and `(orientation: portrait)`, switch the wrapper to a vertical flex column:
    - Top: sticky `16:9` `<PlayerStage>` (`flex: 0 0 auto; aspect-ratio: 16 / 9; width: 100%;`).
    - Bottom: scrollable `PlayerPortraitInfo` (`flex: 1 1 auto; overflow-y: auto; background: var(--color-background-body);`) showing title, episode/channel subtitle or EPG now/next, quick action strip (Ses/Altyazı, Kilit, Gönder, Listeler), synopsis, and inline episode/channel list.
    - Rotating to landscape or tapping Fullscreen hides `PlayerPortraitInfo` and expands `<PlayerStage>` to `100vw × 100dvh`.
  - **Scope caveat:** On Android phones, VOD runs in native `PlayerActivity.kt` (per `.team/PLAN.md`), so the web portrait split applies to Android Live TV WebView and hosted mobile web/PWA. Implement as an independent optional sub-step (Step 10b) so core mobile gestures, lock, PiP, and bottom sheets ship first.

---

### 2.4 Desktop (`desktop`)

Profile contract: `hideDelayMs: 2500`, `controlScale: 'compact'`, `menuPlacement: 'popover'`, `thumbnails: 'full'`, `heavyEffects: true`.

#### Minimal Translucent Control Bar (`heavyEffects: true` Only)
- **Top bar** (fades with `.chrome`): floating pill top-left containing Back (`2rem × 2rem`) + Title & episode/channel subtitle (`--font-size-sm`, weight `600`, `max-width: 48ch`, truncated). Optional status pill top-right (`PlaybackStats` / recording dot).
- **Floating frosted bottom dock:**
  ```css
  inset: auto var(--spacing-3) var(--spacing-3) var(--spacing-3);
  max-width: 82rem;
  margin-inline: auto;
  padding: var(--spacing-1-5) var(--spacing-3) var(--spacing-2);
  border-radius: var(--radius-container); /* 12px */
  border: 1px solid color-mix(in srgb, var(--player-ink) 12%, transparent);
  background: color-mix(in srgb, var(--player-scrim-base) 68%, transparent);
  backdrop-filter: blur(14px) saturate(140%);
  -webkit-backdrop-filter: blur(14px) saturate(140%);
  box-shadow: var(--shadow-high);
  ```
- **Compact density:** icon buttons `2rem × 2rem` (`32 px`), icon `1.125rem` (`18 px`), `border-radius: var(--radius-inner)`.
  - Hover: `background: color-mix(in srgb, var(--player-ink) 12%, transparent)`.
  - Active: `background: color-mix(in srgb, var(--player-ink) 20%, transparent)`.
  - Focus-visible: `outline: 2px solid var(--player-accent); outline-offset: 2px`.
- **Timeline** (top edge of the dock): hit height `var(--spacing-6)` (`1.5rem`), track `3 px` expanding to `5 px` on hover/focus/drag, thumb `0.75rem` (`12 px`) hidden until hover/focus/drag.
- **Control row order:**
  - Left: Play/Pause (`K`), `−10 s` (`J`), `+10 s` (`L`), Mute (`M`) + inline Volume slider (`5rem`) + optional boost badge (`%150`), `TimeText` (or `LiveEdge` `"CANLI"` / `"Canlıya dön"`).
  - Right: Prev/Next Episode (series), Episodes/Channels toggle, Audio & Subtitles popover (`C`), Picture & Audio Effects popover, Settings popover, Shortcuts (`?`), Mini Player / PiP (`P`), **Theater Mode (`T`)**, Fullscreen (`F`).

#### Hover Frame Preview on Timeline
- Existing `useThumbnail` (`thumbnails.ts`, `192×108`, `10 s` buckets) enabled when `profile.thumbnails === 'full'` and `(canSeek || dvrCapable)`.
- Preview card uses `backdrop-filter: blur(10px)`, `border: 1px solid var(--player-border)`, `border-radius: var(--radius-inner)`, and tabular-nums timestamp (or `−MM:SS` on live DVR).

#### Menus (`menuPlacement: 'popover'`)
- `PlayerSettings`: Astryx `DropdownMenu` anchored `placement="above"`, `alignment="end"`, `menuWidth={240}`.
- `AudioSubtitlePanel`: Astryx `Popover` anchored `placement="above"`, `alignment="end"`, `width={520}`, **`presentation="popover"`** (explicitly prevents fallback to bottom sheet on narrow desktop windows).
- `EpisodesPanel` / `ChannelsPanel`: docked right panel (`width: min(26rem, 36vw)`) with frosted surface (`backdrop-filter: blur(16px)`).

#### In-Player Shortcuts Overlay (`ShortcutsOverlay.tsx`)
- Triggered by `?` key (or a compact `?` icon in the desktop dock) inside `.centerOverlay` so it remains visible in OS fullscreen.
- Frosted dark card (`max-width: 38rem`, 2-column grid, grouped: `"Oynatma"`, `"Zaman ve Sarma"`, `"Görünüm"`, `"Canlı TV"`). Includes `T` (Sinema modu), `P` (Mini oynatıcı), `F` (Tam ekran), `D` (İstatistikler), `S` (Ekran görüntüsü), `?` (Bu pencere).
- Closed by `?` or `Esc`. Update `web/src/ShortcutsDialog.tsx` to match.

#### Mini Player (`miniPlayer.ts` + `data-mini="true"`)
- On Desktop Tauri (`isDesktopTauri()`), toolbar button and `P` key toggle `toggleMiniPlayer()` directly (fallback to Web PiP in browser mode).
- When `isMiniPlayer === true`, `.surface[data-mini="true"]` strips secondary controls (volume slider, `±10 s`, effects, screenshot, shortcuts, theater button), tightens dock padding to `var(--spacing-1-5)`, and keeps Play/Pause, compact timeline, Restore Window, and Close.

#### Theater / Cinema Mode (`theaterMode` — New, Distinct from Legacy `cinemaMode`)
- **Storage:** `localStorage` key `'ozgurceizle.player.theater.v1'` (boolean, default `false`).
- **Normal windowed desktop (`theaterMode === false && !fullscreenActive && !isMiniPlayer`):**
  - Outer shell backdrop: `color-mix(in srgb, var(--color-background-body) 94%, transparent)`.
  - Player stage constrained to `max-width: min(76rem, calc(100vw - var(--spacing-12)))`, `max-height: calc(100dvh - var(--spacing-10))`, `border-radius: var(--radius-container)`, `border: 1px solid var(--color-border)`, centered with breathing room around the player.
- **Theater mode (`theaterMode === true && !fullscreenActive && !isMiniPlayer`):**
  - Outer shell backdrop dims to pure dark `var(--player-scrim-base)`.
  - Padding, `max-width`, border, and `border-radius` collapse: `width: 100%; height: 100%; max-width: 100%; max-height: 100%; border-radius: 0; border: 0;`. Video spans edge-to-edge across the application window.
- **Toggle:** `T` key (when not typing and no menu open) and dedicated Theater icon button in the dock (`aria-pressed={theaterMode}`, tooltip `"Sinema modu (T)"` / `"Sinema modundan çık (T)"`).
- **Interactions:**

| Action | Resulting State |
|---|---|
| Enter Fullscreen (`F`) while in Theater | Goes OS fullscreen; saved `theaterMode` persists underneath |
| Exit Fullscreen (`F` or `Esc`) | Restores saved `theaterMode` |
| Press `T` while in OS Fullscreen | Exits OS fullscreen and lands in `theaterMode = true` |
| Enter Mini Player (`P`) while in Theater | Suspends theater frame (`data-mini="true"` wins) |
| Exit Mini Player | Restores saved `theaterMode` |
| Press `Esc` while in Theater (windowed) | Does **not** exit Theater Mode; follows `Overlay/Panel → Fullscreen → Close Player` |

---

### 2.5 Live TV Experience (All Devices)

- **Channel splash → now/next banner (`LiveBanner.tsx`):**
  - While `status === 'loading' && !started`: render `<LiveBanner channel={activeLiveChannel} mode="splash" scale={profile.controlScale} isLive />` (suppress generic `LoadingOverlay`).
  - On first frame (`started === true`): switch to `mode="banner"` for `5000 ms` (TV) or `3500 ms` (mobile & desktop), then unmount.
  - Collision guard: if `chromeVisible` or any `sidePanel` becomes active, immediately hide `mode="banner"`.
  - Manual recall: pressing `I` / remote `Info` re-opens `mode="banner"` for `5000 ms` without showing the control bar.
- **`"CANLI"` badge & `"Canlıya dön"` (`LiveEdge.tsx`):**
  - Static red dot (`var(--color-error)` with `var(--color-error-muted)` outer ring) — **zero** pulsing infinite animation.
  - When lag behind live edge is `>= 10 s`: display tabular-nums lag (`−MM:SS`) next to the `"Canlıya dön"` button. Pressing it (or `End`) jumps to `liveTarget()` and resumes play.
- **DVR seek back:**
  - Read `video.seekable` last range (`dvrStart`, `dvrEnd`, `dvrSpan = dvrEnd - dvrStart`).
  - When `isLive && dvrSpan >= 15`: render `<PlayerTimeline minTime={dvrStart} duration={dvrEnd} liveDvr />`, formatting preview labels as `−MM:SS` relative to `dvrEnd` (or `"CANLI"` within `5 s` of `dvrEnd`). Clamp all seeks (`seekBy`, `commitSeek`, double-tap, TV hold-seek) to `[dvrStart, dvrEnd - 2]`.
  - When `isLive && dvrSpan < 15`: hide `<PlayerTimeline>`; show `LiveEdge` only; on TV, `ArrowLeft` / `ArrowRight` zap channels.

---

## 3. CSS Strategy (`:root[data-tier=...]` & Performance Guardrails)

### 3.1 Attribute Wiring
- `web/src/main.tsx`: set `document.documentElement.dataset.tier = resolvedTier` on boot and inside `ThemedRoot`'s `useEffect` (alongside `data-tv`). If the user enables `settings.tvLayout` on desktop, resolve tier to `'androidtv'`; when turned off, restore the detected `deviceTier`.
- `web/src/player/HlsPlayer.tsx`: mirror onto `.surface`:
  - `data-tier={tier}`
  - `data-scale={profile.controlScale}`
  - `data-effects={profile.heavyEffects ? 'full' : 'none'}`
  - `data-theater={theaterMode}`
  - `data-mini={isMiniPlayer}`
  - `data-locked={isLocked}`

### 3.2 Tier Custom Properties in `web/src/player/player.module.css`

All sizing flows through CSS custom properties scoped to `:global(:root[data-tier='...'])` so JSX never forks:

| Variable | `mistick` / `androidtv` (`large`) | `mobile` (`touch`) | `desktop` (`compact`) |
|---|---|---|---|
| `--player-btn-size` | `3.25rem` | `2.75rem` | `2rem` |
| `--player-icon-size` | `1.5rem` | `1.375rem` | `1.125rem` |
| `--player-bar-pad-x` | `var(--spacing-8)` | `var(--spacing-4)` | `var(--spacing-3)` |
| `--player-bar-pad-y` | `var(--spacing-6)` | `var(--spacing-3)` | `var(--spacing-2)` |
| `--player-gap` | `var(--spacing-3)` | `var(--spacing-2)` | `var(--spacing-1)` |
| `--player-track-h` | `var(--spacing-2)` | `var(--spacing-1)` | `3px` |
| `--player-track-h-active` | `var(--spacing-2-5, 0.625rem)` | `var(--spacing-1-5)` | `5px` |
| `--player-thumb-size` | `1.25rem` | `1.125rem` | `0.75rem` |
| `--player-time-size` | `var(--font-size-lg)` | `var(--font-size-xs)` | `var(--font-size-xs)` |
| `--player-panel-width` | `min(24rem, 42vw)` | `100%` (BottomSheet) | `min(26rem, 36vw)` |

### 3.3 Existing Selectors to Modify

| File & Lines | Change |
|---|---|
| `player.module.css:8-16` (`.surface`) | Add media-safe `--player-*` tokens and tier sizing defaults. |
| `player.module.css:70-78` (`.gestures`) | Add `:global(:root[data-tier='mobile']) .gestures { touch-action: none; }` so vertical edge-swipes do not scroll the page. |
| `player.module.css:128-140` (`.chrome`) | Solid dark gradient on TV/mobile; transparent outer + floating frosted `.bottom` dock (`backdrop-filter: blur(14px) saturate(140%)`) **only** under `:global(:root[data-tier='desktop'])`. |
| `player.module.css:153-161` (`.backFloating`) | Integrate into `.topBar` layout per tier; hide on TV unless pointer is active. |
| `player.module.css:263-314` (`.control`, `.volumeSlider`, `.hideCompact`, `.hideTouch`, `@media`) | Replace coarse-pointer guesses with explicit `:global(:root[data-tier='...'])` visibility rules. Keep narrow `@media (max-width: ...)` only as a desktop narrow-window fallback. |
| `player.module.css:373-376` (`.stepButton`) | Show only on `data-tier='mobile'`; hide on `mistick`, `androidtv`, and `desktop`. |
| `player.module.css:380-463` (`.timeline`, `.track`, `.thumb`) | Drive heights and thumb diameter from `--player-track-h`, `--player-track-h-active`, and `--player-thumb-size`. |
| `player.module.css:757-830` (`.pauseInfo`) | Switch scrim/text to `--player-scrim-base` / `--player-ink`; disable fade animation on `mistick`. |
| `player.module.css:869-895` (`.tip`) | Display on `desktop` only. |
| `player.module.css:991-1005` (`.sidePanel`) | Use `width: var(--player-panel-width)`; `backdrop-filter: blur(16px)` on `desktop` only; `animation: none` on `mistick`. |
| `stage.module.css` (new rules) | Desktop `[data-theater='false']` windowed frame vs `[data-theater='true']` edge-to-edge; mobile `[data-portrait-split='true']` sticky `16:9` column. |
| `episodes.module.css` (tier overrides) | TV `min-height: 3.5rem`, `--font-size-lg`, `3px solid var(--player-accent)` focus ring + dark halo; disable smooth transitions on `mistick`. |
| `tv.css:5-9` | Scope global white `4px` outline as `html[data-tv] :not([data-player-stage] *):focus-visible` so the player's `3px` accent + dark halo ring owns focus cleanly without `!important`. |

**New CSS classes to add in `player.module.css`:** `.topBar`, `.topTitle`, `.topSubtitle`, `.topClock`, `.remoteHints`, `.seekChip`, `.seekChipDelta`, `.seekChipTier`, `.gestureMeter`, `.gestureMeterTrack`, `.gestureMeterFill`, `.brightnessDimmer`, `.unlockPill`, `.shortcutsCard`.

### 3.4 Performance Guardrails (Non-Negotiable)
1. **Zero `backdrop-filter` / `filter: blur(...)`** on `mistick`, `androidtv`, and `mobile`. Permitted **only** inside `:global(:root[data-tier='desktop'])` / `[data-effects='full']`.
2. **Zero infinite `@keyframes` animations** anywhere in the player (no pulsing `"CANLI"` dot, no animated shimmer).
3. **`mistick` zero-motion rule:** `:global(:root[data-tier='mistick'])` forces `transition: none; animation: none;` on focus rings, `.sidePanel`, `.pauseInfo`, and `.chrome` so D-pad scrubbing stays responsive on 1 GB RAM / low-end GPUs.
4. **Astryx tokens only:** every color, spacing, radius, and duration must use `var(--color-*)`, `var(--spacing-*)`, `var(--radius-*)`, `var(--font-size-*)`, `var(--duration-*)`, or `var(--shadow-*)`.

---

## 4. Component Plan & Safe `HlsPlayer.tsx` Refactoring

### 4.1 Recommended Refactoring of `HlsPlayer.tsx` (98 KB / 1980 lines)

Before adding TV, mobile, and desktop UI features, extract three focused units (plus optional engine extraction in Package 02):

| New Module | Extracted From | Responsibility |
|---|---|---|
| `web/src/player/usePlayerKeys.ts` | `HlsPlayer.tsx:1265-1330` | All keyboard & TV remote shortcuts, hold-to-accelerate seek state machine, live non-DVR zap, 3-stage `Back` stack, desktop `T` / `?` |
| `web/src/player/PlayerControlBar.tsx` | `HlsPlayer.tsx:1808-1953` | Tier-aware `.topBar`, `.bottom`, `<Transport>`, action buttons, TV `.remoteHints`, desktop Theater/Mini, mobile Lock/PiP |
| `web/src/player/SettingsSidePanel.tsx` | New | TV right-side drawer rendering `SettingsSection[]` and `AudioSubtitlePanel` with D-pad focus trap |
| `web/src/player/useHlsEngine.ts` *(recommended for Pkg 02)* | `HlsPlayer.tsx:955-1235` | HLS lifecycle, buffering, quality guard, codec filter, offline polling, stall watchdog |

### 4.2 Wave-Based Implementation Order (No Overlapping File Edits)

#### Wave A — Foundation (Package 02 + TV Live Bugfix)
1. **`web/src/main.tsx`, `web/src/tv.css`**: Write `document.documentElement.dataset.tier` from `deviceProfile.ts` (overriding to `'androidtv'` when `settings.tvLayout` is true on desktop). Scope `tv.css` focus outline with `:not([data-player-stage] *)`.
2. **`web/src/player/useAutoHide.ts`, `web/src/player/player.types.ts`**: Pass `uiProfile(tier).hideDelayMs` into `useAutoHide`. Extend `HlsPlayerProps` with `theaterMode`, `onTheaterToggle`, `isMiniPlayer`, `onMiniPlayerToggle`, `liveBanner`, and `onStartedChange` (do **not** alter `cinemaMode`).
3. **`web/src/TvApp.tsx`**: Pass `liveList`, `liveIndex`, and `onLiveSelect` to `<Player>` (`TvApp.tsx:661-686`) so `ChannelsPanel` works on TV.

#### Wave B — CSS & Sub-Components (Parallel: Agent 1 + Agent 2)
4. **Agent 1 — `web/src/player/player.module.css`, `web/src/player/episodes.module.css`, `web/src/player/stage.module.css`**: Implement Section 3 completely (tier CSS variables, media-safe dark tokens, TV focus ring, `mistick` zero-motion, desktop floating frosted dock, theater framing, and new overlay classes).
5. **Agent 2 — `web/src/player/SettingsSidePanel.tsx`, `web/src/player/ShortcutsOverlay.tsx`, `web/src/player/PlayerOverlays.tsx`, `web/src/player/PlayerTimeline.tsx`, `web/src/player/LiveEdge.tsx`**:
   - Create `SettingsSidePanel.tsx` (TV right drawer for Audio/Subtitles & Settings).
   - Create `ShortcutsOverlay.tsx` (desktop frosted `?` overlay inside `.centerOverlay`).
   - Add `SeekChipView` (TV hold-seek target chip), `GestureMeterView` (mobile brightness/volume meter), and `LockOverlay` (mobile unlock pill) to `PlayerOverlays.tsx`.
   - Add optional `minTime`, `liveDvr`, and `previewOverride` props to `PlayerTimeline.tsx`.
   - Show tabular-nums `−MM:SS` lag next to `"Canlıya dön"` in `LiveEdge.tsx`.

#### Wave C — Menu Unification & LiveBanner Wiring
6. **`web/src/player/PlayerSettings.tsx`, `web/src/player/AudioSubtitlePanel.tsx`**: Replace `useMediaQuery(TOUCH_QUERY)` with `uiProfile(deviceTier).menuPlacement`. Force `presentation="popover"` on desktop `AudioSubtitlePanel`. Add optional controlled `onRequestSidePanel` / `isOpen` props so TV `ArrowUp` opens Audio/Subtitles in the unified `sidePanel` slot.
7. **`web/src/Player.tsx`**: Wire `LiveBanner` splash (`loading && !started`) → banner (`5 s` TV / `3.5 s` mobile & desktop). Wrap `EpisodesPanel` and `ChannelsPanel` in `BottomSheet` when `menuPlacement === 'sheet'`. Add `theaterMode` state + `localStorage` persistence (`ozgurceizle.player.theater.v1`) + Fullscreen / Mini Player transition rules.

#### Wave D — TV Remote UX & `HlsPlayer.tsx` Refactor (Package 05)
8. **`web/src/player/usePlayerKeys.ts`, `web/src/tv.ts`, `web/src/player/HlsPlayer.tsx`**: Extract `usePlayerKeys.ts` implementing the full TV key map, hold-to-accelerate seek, non-DVR live Left/Right zap, 3-stage `Back` stack, and desktop `T` / `?` keys. Remove duplicate player arrow interception from `tv.ts:323-348`. Add `useLiveDvr` (`video.seekable` sliding-window reader) in `HlsPlayer.tsx`.
9. **`web/src/player/PlayerControlBar.tsx`, `web/src/player/HlsPlayer.tsx`**: Extract `PlayerControlBar.tsx` with tier-driven top bar, controls, TV `.remoteHints`, desktop Theater/Mini buttons, and mobile Lock/PiP buttons. Wire unified `activeSidePanel` union state so menus never pause playback.

#### Wave E — Mobile Gestures, Lock & Optional Portrait Split (Package 06)
10. **10a — `web/src/player/usePlayerGestures.ts`, `web/src/player/HlsPlayer.tsx`, `web/src/Player.tsx`**: Add vertical left/right edge-swipe (brightness dimmer + volume) with `16 px` deadzone, `isLocked` state + unlock pill + `Back` guard, and `screen.orientation.lock('landscape')` on mobile fullscreen.
11. **10b *(optional)* — `web/src/player/PlayerPortraitInfo.tsx`, `web/src/Player.tsx`, `web/src/player/stage.module.css`**: Render sticky `16:9` player top + scrollable info/episodes/channels pane when `deviceTier === 'mobile' && !isFullscreen` and viewport is portrait.

#### Wave F — Desktop Polish & Shortcuts Sync (Package 07)
12. **`web/src/ShortcutsDialog.tsx`, `web/src/player/HlsPlayer.tsx`**: Document `T` (Sinema modu) and `?` (Oynatıcıda kısayollar) in `ShortcutsDialog.tsx`. Verify frosted floating bar, `2.5 s` hide, hover thumbnails, `data-mini="true"` stripped UI, and theater/fullscreen/mini state transitions.

---

## 5. Per-Device QA Acceptance Checklist

### 5.1 TV & Mi Stick (`mistick` & `androidtv`)
- [ ] `document.documentElement.dataset.tier` reports `'mistick'` on low-memory/4-core/720p TV boxes and `'androidtv'` on higher-spec TVs.
- [ ] Controls respect overscan safe insets (`2rem` horizontal, `1.5rem` vertical); icon buttons are `52×52 px`; auto-hide triggers after `5 s` of inactivity.
- [ ] Focused control shows crisp `3px` `--player-accent` ring with `1px` dark halo; ring remains legible over pure white video frames.
- [ ] Zero `backdrop-filter` rules and zero infinite `@keyframes` animations exist on TV tiers; on `mistick`, focus/panel/chrome transitions are `none`.
- [ ] `OK` plays/pauses when controls are hidden or unfocused; activates focused control when bar or panel has focus.
- [ ] `ArrowUp` opens Audio & Subtitles right-side panel (`'av'`) on both VOD and Live (falls back to Settings when live has no extra tracks).
- [ ] `ArrowDown` opens Episodes panel (VOD series) or Channels panel (Live TV, including from `TvApp`) pre-focused on the active item.
- [ ] Opening any side panel **never** pauses playback; bottom chrome hides while the panel is open.
- [ ] Holding `ArrowLeft`/`ArrowRight` on VOD (or DVR Live) scrubs without firing continuous seeks, accelerates `×1 → ×3 → ×6 → ×12`, shows `.seekChip`, commits one seek on release, and cancels cleanly on `Back`.
- [ ] On non-DVR Live TV, `ArrowLeft`/`ArrowRight` zap previous/next channel; `ChannelUp`/`ChannelDown` always zap regardless of DVR.
- [ ] `Back` stack operates strictly in order: clear search / close panel → hide visible controls → exit player.

### 5.2 Mobile (`mobile`)
- [ ] Controls auto-hide after `3 s`; all interactive controls meet `44×44 px` minimum touch target with notch/home-indicator safe-area padding.
- [ ] Double-tap left/right `36%` seeks `±10 s` with ripple animation and chains repeated taps within `700 ms`.
- [ ] Vertical swipe on left `25%` adjusts brightness (`20%–150%`); vertical swipe on right `25%` adjusts volume (`0%–100%`). Both show the opposite-side `.gestureMeter` pill without opening the full control bar.
- [ ] Long-press (`480 ms`) on VOD engages `2×` speed with `"2× hız"` pill and restores previous rate on release.
- [ ] Lock button hides all chrome, disables all gestures, shows only `"Kilidi aç"` pill on tap (`2.5 s`), and blocks hardware `Back` with a toast.
- [ ] PiP button is visible and functional in portrait and landscape whenever browser/WebView supports PiP.
- [ ] Settings, Audio/Subtitles, Episodes, and Channels all open as bottom sheets with a visible drag handle while playback continues.
- [ ] Entering fullscreen attempts landscape orientation lock and unlocks cleanly on exit/close.
- [ ] *(If Step 10b shipped)* Portrait mode shows sticky `16:9` video on top and scrollable info/episodes/channels below; rotating to landscape expands to full viewport.

### 5.3 Desktop (`desktop`)
- [ ] Controls auto-hide after `2.5 s` of pointer idle.
- [ ] Bottom bar renders as a floating compact translucent dock with `backdrop-filter: blur(14px) saturate(140%)`; top bar fades cleanly with chrome.
- [ ] Hovering the timeline shows the `192×108` frame preview and timestamp (or `−MM:SS` on Live DVR).
- [ ] Settings and Audio/Subtitles open as anchored popovers above their buttons (never bottom sheets, even in narrower windows).
- [ ] Pressing `?` inside the player (including OS fullscreen) toggles `ShortcutsOverlay`; `Esc` or `?` closes it.
- [ ] Mini Player button and `P` key open Mini Player directly on desktop Tauri; `data-mini="true"` strips secondary controls cleanly.
- [ ] Theater Mode toggles via `T` key and dock button, persists across reload, dims outer chrome to `--player-scrim-base`, expands video edge-to-edge, restores properly after exiting Fullscreen/Mini Player, and is unaffected by `Esc`.
- [ ] Switching app theme to Light mode preserves dark scrim and crisp white ink over video overlays.

### 5.4 Live TV (All Devices)
- [ ] Opening or zapping a live channel displays `LiveBanner` `mode="splash"` until the first frame, then `mode="banner"` (`5 s` TV / `3.5 s` mobile & desktop).
- [ ] Opening controls or any side panel immediately dismisses `mode="banner"`.
- [ ] `"CANLI"` badge displays a static red dot (no pulsing animation).
- [ ] Lagging `>= 10 s` behind live edge shows `−MM:SS` lag and `"Canlıya dön"` button; pressing it returns to the live edge.
- [ ] When a live stream exposes `>= 15 s` in `video.seekable`, the DVR timeline allows seeking back within `[dvrStart, dvrEnd - 2]`.
- [ ] `0–9` tunes channel by number after `2 s`; `Backspace`/`MediaLast` returns to the previous channel.
