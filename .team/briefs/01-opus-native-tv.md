# 01 Opus: Native Android TV / Mi Stick player (Media3)

## Context
Project C:\Users\kullanici\Desktop\Projeler\ozgurceizle — "Özgürce İzle", Tauri v2 + React. On Android (TV and phone) films and
series play in the native Media3 activity `src-tauri/gen/android/app/src/main/java/com/ozgurceizle/app/PlayerActivity.kt`
(launched from web via `web/src/nativePlayer.ts` → `MainActivity.kt` bridge `OzgurceizlePlayer`). TV layout:
`res/layout-television/exo_player_control_view.xml`. `tvControls` = uiMode television. Read `.team/PLAN.md` first.
The user's goal: Netflix/YouTube-level TV remote experience, and stop treating every TV as the same low-memory device —
an old Mi Stick and a strong Android TV must get different profiles. Existing features must keep working
(accelerated hold-seek 10/20/30/60 s at :408-452/:636-698, PiP on phones, night mode DynamicsProcessing, source fallback
+ refresh, auto-next countdown, progress reporting, subtitles, source menu on MENU key).

## Your task
1. **Device tiers** in `createPlayer()` (:495-574): classify `MISTICK` (TV and (isLowRamDevice or memoryClass ≤ 192 or
   totalMem ≤ 2 GB (ActivityManager.MemoryInfo) or display ≤ 1280 px wide)), `ANDROID_TV` (other TVs), `PHONE`.
   Buffers (min/max ms, target bytes): MISTICK 15_000/30_000, 20 MB, back buffer 5 s; ANDROID_TV 30_000/50_000, 40 MB,
   back 10 s; PHONE 25_000/50_000, 35 MB, back 10 s (`setBackBuffer(ms, retainBackBufferFromKeyframe=true)`).
   Keep bufferForPlayback 2_500 / afterRebuffer 8_000 but lower afterRebuffer to 5_000 on ANDROID_TV/PHONE only if you
   can justify it; otherwise keep. Cap MISTICK at 1080p (and 30fps-friendly: prefer ≤1080p), ANDROID_TV uncapped unless
   codec check says otherwise. Log the chosen tier once with Log.i("OzPlayer", ...).
2. **Codec capability check**: use `MediaCodecList(REGULAR_CODECS)` / `MediaCodecUtil` to find the max supported
   resolution for AVC/HEVC hardware decoders and cap `setMaxVideoSize` accordingly; disallow HEVC/AV1 tracks the device
   can't hardware-decode (`setPreferredVideoMimeTypes` or track selection override) — keep it simple and safe.
3. **Dropped-frame quality guard**: `AnalyticsListener.onDroppedVideoFrames` + `onVideoDecoderInitialized`: if > 5% of
   frames dropped in a 10 s window, lower the max video height one step (2160→1440→1080→720→480); after 60 s clean,
   allow one step back up (never above the tier/codec cap). Show a short Toast only the first time ("Akıcı oynatma için
   kalite düşürüldü").
4. **Remote UX (tvControls only)** while controller hidden:
   - OK = play/pause (exists, keep).
   - **Up** = open audio & subtitle track chooser (a TV-friendly dialog/list with big focusable rows: audio tracks,
     subtitle tracks incl. "Kapalı"; selection via `TrackSelectionOverride`). Video keeps playing.
   - **Down** = open the episode/source list: if the payload has an episode list (check `nativePlayer.ts` payload and
     what MainActivity passes; add an optional `episodes` array to the payload in nativePlayer.ts if the web side has
     them — read `web/src/useOzgurceizle.ts` around playNatively :219/:420 to see what's available, but you may only
     edit nativePlayer.ts on the web side; if passing episodes needs changes in other web files, write exactly what is
     needed in your report instead), else the existing source menu. Video keeps playing; selecting an episode uses the
     existing next-episode/refresh mechanism.
   - Left/Right hold seek stays as is. Controls auto-hide 5 s (exists).
   - Focus ring must be big and clear (check the television layout drawables; make focus ≥ 3dp outline with high contrast).
5. **Network recovery**: register a `ConnectivityManager.NetworkCallback`; when the network returns after a playback
   error/stall, `prepare()` + seek to last position instead of jumping to the next source. Retry the same source up to
   3 times with backoff (1 s, 2 s, 4 s) for network-class errors before moving on. Unregister in onDestroy.
6. **Diagnostics overlay**: toggled from a "Yayın istatistikleri" item (in the source/menu dialog) or the INFO key:
   a small text overlay updated every 1 s: resolution, fps (from Format.frameRate / rendered frames), bitrate
   (bandwidthMeter / format.bitrate), dropped frames total & %, buffered ahead (s), tier. Use Media3's
   `DecoderCounters` / AnalyticsListener; no heavy work on the UI thread.
7. **Startup timing log**: Log.i("OzPlayer", "ttff_ms=...") from `play()` to first `onRenderedFirstFrame`, and
   "seek_ms" for remote seeks — so a real device can be measured with `adb logcat -s OzPlayer`.

## You own (only edit these)
`PlayerActivity.kt`, `src-tauri/gen/android/app/src/main/res/**` (layouts, drawables, values), `web/src/nativePlayer.ts`
(payload fields only, backward compatible). Do not touch MainActivity.kt unless strictly necessary (then say why).
Do not commit. Other agents are editing web files concurrently — touch nothing else.

## Verify
Kotlin must compile. Find the right Gradle task in `src-tauri/gen/android` (e.g. `.\gradlew.bat :app:compileArm64DebugKotlin`
or the flavor that exists; `scripts/build-android.ps1` shows how the project is built; JAVA_HOME/ANDROID_HOME are set).
If a full build needs the Rust lib, compile only Kotlin. `npx tsc` must pass if you touch nativePlayer.ts.
An emulator AVD `ozi_test_36` (phone, x86_64) exists; running it is optional.

## Quality bar
Production code, no TODOs or dead UI, handle errors (every new listener/callback unregistered; no leaks across
onStop/onDestroy). Match existing style (Kotlin, comments in English as in the file, user-facing strings Turkish).
Keep it simple. You may split into your own sub-agents if parts are independent.

## Report (final message)
Status, files changed, the Gradle command and result, what you could not verify, anything needed from web side.
