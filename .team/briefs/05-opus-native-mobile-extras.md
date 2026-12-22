# 05 Opus: Native player — review of 01, phone gestures, extras

## Context
Project C:\Users\kullanici\Desktop\Projeler\ozgurceizle ("Özgürce İzle"). Read `.team/PLAN.md`. On Android phones AND TVs,
films/series play in the native Media3 activity
`src-tauri/gen/android/app/src/main/java/com/ozgurceizle/app/PlayerActivity.kt` (payload from `web/src/nativePlayer.ts`).
Commit 2285db0 just added device tiers, codec cap, dropped-frame guard, TV Up/Down side panels, network recovery,
stats overlay, ttff/seek logs (`git show 2285db0`). `tvControls` = TV; phones use the standard (non-television) layout
`res/layout/...`. PiP on phones already exists. Orientation is `sensorLandscape` in AndroidManifest.

## Your task
A. **Review commit 2285db0** with fresh eyes: leaks (callbacks/handlers/listeners not removed in onStop/onDestroy),
   races (network callback on a binder thread touching the player — must post to main), wrong tier math, focus
   traps in the side panel, back-key handling with the panel open, guard fighting with the user's quality setting.
   Fix real bugs only; list what you fixed.
B. **Phone gestures** (only when `!tvControls`), on the PlayerView, without breaking tap-to-show-controls:
   - Double-tap left/right third: −/+10 s, consecutive taps accumulate (−20, −30…), with a ripple/label feedback.
   - Vertical swipe on the left half: screen brightness (window `screenBrightness`, not system setting); right half:
     media volume (AudioManager STREAM_MUSIC). Show a vertical level indicator (icon + bar) while swiping.
   - Long-press: temporary 2× speed while held, with a "2× hız" pill; restore previous speed on release.
   - Screen lock button in the controls: when locked, all gestures and controls are disabled; a tap shows only an
     unlock button for 3 s. Back while locked does nothing except show the unlock button.
   - Controller auto-hide on phones: 3000 ms (TV stays 5000 ms).
   - Portrait/landscape: keep `sensorLandscape` default but allow a rotate button that toggles to portrait (video
     fitted at top) and back; remember nothing across sessions.
C. **Extras in native** (both TV and phone):
   - Sleep timer: payload field `sleepMinutes` (number|null, optional) from web settings if the web side has a sleep
     setting (read `web/src/sleep.ts` and `web/src/Player.tsx` sleep timer to mirror options: e.g. 15/30/45/60/end of
     episode); plus a menu item "Uyku zamanlayıcısı" in the MENU dialog to set/cancel it during playback. On expiry: fade
     volume over 10 s, pause, report progress.
   - Subtitle offset: menu item "Altyazı zamanlaması" with −/+ 0.25 s steps applied live without interrupting playback
     (Media3: wrap the text output — e.g. delay cues by re-timing in a custom `TextOutput`/`SubtitleView` handling, or
     use `exo.setSubtitleOffset`-equivalent if available in this Media3 version; check the version in build.gradle.kts).
   - Skip intro / credits: optional payload fields `introStart`, `introEnd`, `creditsStart` (seconds, optional). If set,
     show a focusable "Girişi atla" button during the intro (on TV it takes focus automatically, OK skips) and start the
     existing auto-next countdown at `creditsStart` instead of at STATE_ENDED. Web side: populate these in
     `web/src/nativePlayer.ts` from whatever `Player.tsx`'s intro logic uses (read `web/src/intro.ts`,
     `web/src/introDetect.ts`, `web/src/aniskip.ts`; only use data that can be obtained without the web player running —
     e.g. saved manual marks; if nothing is available synchronously, pass nothing and say so).
   - Preload next episode: when 90 % watched and a next episode exists, ask the web side to resolve the next stream
     early (a new bridge call, `window.__ozNativePrefetchNext`) and cache it in nativePlayer.ts so `__ozNativeNext`
     opens instantly. Keep it simple and safe (cache keyed by episode url, expire after 10 min).

## You own (only edit these)
`PlayerActivity.kt`, `MainActivity.kt` (bridge methods only), `src-tauri/gen/android/app/src/main/res/**`,
`AndroidManifest.xml` only if strictly needed, `web/src/nativePlayer.ts`. Do not touch other web files (other agents
work on HlsPlayer.tsx, Player.tsx, playerUtils.ts, history.ts concurrently). Do not commit.

## Verify
`cd src-tauri/gen/android; .\gradlew.bat :app:compileUniversalDebugKotlin` must succeed; `npx tsc --noEmit -p .` passes.

## Quality bar
Production code, Turkish user-facing strings, English code comments as in the file, no TODOs, every listener/handler
cleaned up, no work on the UI thread that can jank. Split into your own sub-agents if useful.

## Report (final message, under 500 words)
Status, review findings fixed, files changed, verification output, not verified, web-side needs.
