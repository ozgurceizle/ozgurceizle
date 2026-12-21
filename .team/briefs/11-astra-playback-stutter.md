# 11 Astra: TV'de donma — kök neden ve düzeltme

## Context
Project: Özgürce İzle, a Tauri v2 film/dizi/canlı TV app.
- Code layout: Rust backend `src-tauri/src`, React web UI `web/src`, Android shell `src-tauri/gen/android`.
- Read `.team/PLAN-TV.md` (TV edition plan) and `.team/PLAN.md` (earlier player work) first.

On Android TV and Xiaomi Mi TV Stick (1 GB RAM), playback keeps freezing and rebuffering, even on a 1 Gbit connection.
- VOD (film/dizi) plays in the native Media3 player `src-tauri/gen/android/app/src/main/java/com/ozgurceizle/app/PlayerActivity.kt`.
  - Buffer setup is around line 1178: DefaultLoadControl per tier; mistick is 15 s/30 s, 20 MB, back 5 s.
  - Its HTTP stack is `DefaultHttpDataSource` with 15 s connect and 30 s read timeouts.
- Streams usually go through the app's local Rust media proxy `src-tauri/src/proxy.rs`.
  - It rewrites m3u8 and proxies segments with headers/referer.
  - Around line 1811 a segment is fetched under SEGMENT_TIMEOUT and fully buffered into memory (`buf.extend_from_slice`) before anything is sent. It also keeps a segment cache.
- Live TV plays in the WebView with hls.js: `web/src/player/HlsPlayer.tsx` (config near line 1060), with buffer values from `bufferProfile` in `web/src/player/playerUtils.ts` and `deviceProfile.ts`.

## Your task
Find the real causes of the stutter and fix them. Use your own sub-agents for the independent parts: native, proxy, hls.js. Investigate at least:
1. **The proxy path.**
   - Does fully buffering each segment before responding add latency of one segment download per segment, or stall when upstream is slow?
   - Stream bytes through to the client as they arrive: chunked passthrough with a first-byte timeout and an idle timeout instead of a whole-body timeout. Keep caching when the body completes.
   - Check the HTTP client: connection pool and keep-alive per host, HTTP/2, the reqwest client reused rather than built per request, DNS caching, concurrency limits or locks (Mutex held across awaits) that serialize segment requests, and the cache size on a 1 GB device.
   - Check whether playlist rewriting re-fetches or blocks.
2. **Native player.**
   - Replace `DefaultHttpDataSource` with an OkHttp-backed source (`androidx.media3:media3-datasource-okhttp`) using one shared OkHttpClient: connection pool, HTTP/2, sensible timeouts and retry on connection failure. Add the Gradle dependency in `src-tauri/gen/android/app/build.gradle.kts`.
   - Tune LoadControl per tier. A 1 Gbit link fills fast, so a larger time buffer with a byte cap that fits 1 GB devices is better than 15 s. Keep memory safe: use `setTargetBufferBytes` and prioritize the byte cap on mistick.
   - Use a `DefaultLoadErrorHandlingPolicy` with more retries for segment loads.
   - Bandwidth meter initial estimate: start at a sensible quality instead of the lowest.
   - Make sure decoder/surface settings do not cause dropped frames. Check the quality guard logic so it does not oscillate.
3. **Live hls.js.**
   - Review the config: `maxBufferHole`, `nudge*`, `fragLoadPolicy`/retry, `startLevel`, `abrEwmaDefaultEstimate`, `backBufferLength`, worker, and `capLevelToPlayerSize`.
   - Recover from `bufferStalledError` and `bufferNudgeOnStall`.
4. Write down every finding (cause → evidence → fix) in `docs/perf/stutter-2026-12.md`.

Do not change UI layout or unrelated features. Keep the existing tier model and logs (`adb logcat -s OzPlayer`).

## You own (only edit these)
- `src-tauri/src/proxy.rs` (and a new `src-tauri/src/proxy/` submodule if you split it)
- `src-tauri/Cargo.toml` (only if a needed crate feature is missing)
- `src-tauri/gen/android/app/src/main/java/com/ozgurceizle/app/PlayerActivity.kt`
- `src-tauri/gen/android/app/build.gradle.kts`
- `web/src/player/HlsPlayer.tsx` (hls config and recovery only), `web/src/player/playerUtils.ts`, `web/src/player/deviceProfile.ts`
- `docs/perf/stutter-2026-12.md`

Another package (12) is editing `web/src/main.tsx`, `web/src/tvapp/**`, `vite.config.ts` and tsconfig at the same time; do not touch them. You are the only package that runs cargo.

## Contracts to honor
- Proxy URL shapes and query parameters stay the same; callers in `web/src` and the hosted API (`/m/proxy`) depend on them.
- `bufferProfile(tier, kind)` keeps its signature. Existing tests must still pass; update a test only if the behaviour change is intended, and say so.
- Kotlin must compile with the existing toolchain.

## Acceptance criteria
- Segments start streaming to the client before the upstream body ends; a stalled upstream yields an error after the idle timeout rather than hanging.
- A Rust unit or integration test covers streaming passthrough and idle timeout. Tests may use a local test server; look at the existing `stream_timeout_tests` module in proxy.rs.
- The native player uses OkHttp with a shared client; LoadControl per tier is documented in code with the reasoning.
- Proof commands (all must pass):
  - `cd src-tauri && cargo fmt --check && cargo clippy --all-targets --locked -- -D warnings && cargo test --lib --locked`
  - `npm run typecheck`, `npx vitest run`
  - Kotlin compiles. Try `cd src-tauri/gen/android && ./gradlew :app:compileUniversalDebugKotlin` or the closest existing task (list it with `./gradlew :app:tasks --all`). If Gradle cannot run in your sandbox (network), say so plainly.
- `docs/perf/stutter-2026-12.md` lists the causes found and the fixes.

## Quality bar
Production code. No placeholders, TODOs, mock data or fake success paths. Handle errors and edge cases: client disconnects mid-stream, upstream 4xx/5xx, redirect, Range requests. Match the existing style and comment the why. Never use Prettier. Split into your own sub-agents when the parts are independent.

## Report (end your final message with this)
Status: done|partial|blocked. Files changed. Causes found (ranked by impact). How you verified each (commands + results). Known issues or risks. What must be checked on a real device.
