# 24 Astra: dizi sağlayıcıları 2. tur (yabancı dizi, anime, Asya)

Workdir: `C:\Users\kullanici\Desktop\Projeler\ozgurceizle-dizi` (branch `ekip/yeni-dizi-saglayicilar`, has your commit 92f0a34). Work only here.

## Your task
1. **Remove `kika` and `arddoku`** (German-language; this app's audience is Turkish, German results pollute search). Delete their files/fixtures and registrations in a separate commit. Keep `nowtv`, `trtcocuk`, `minikago`.
2. Add **at least 4 working sites for Turkish-dubbed/subtitled foreign series, anime and Asian dramas** — this is what users miss most. Round 1 rejected candidates mostly because of players, so trace players properly and write resolvers where needed (shared, in `net.rs resolve_embed` / `embeds.rs`, small and tested). Ideas: current domains of dizibox/dizimag/dizilab/diziplus/dizimom/hdfilmcehennemi-dizi/yabancidizi-like brands, "jetdizi", "dizigom" siblings, "sezonlukdizi" alternatives, anime: "animeizlesene", "tranimaci", "anime-tr", "animeler" alternatives, "puzzlesubs"-like fansub sites with open players, Asian: "asyafanatikleri", "dizikorea", "kdrama-tr" style sites. Use web search via curl to find what is alive today. Do not duplicate existing providers (list below).
3. Note: another agent is concurrently writing a shared RapidVid / VK Video / PlayTurka / packed-JS resolver in another branch (`ozgurceizle-film`). If you need one of those players, implement it inside your provider file (private fn) rather than in `net.rs`, so the branches merge cleanly; mention it in the report so Claude can dedupe.

The rest of brief 21 (context, research method, acceptance criteria, quality bar, report format) still applies; copied below.

## Context
Project: Özgürce İzle (Tauri v2 Rust backend in `src-tauri`, React web UI in `web/src`). It aggregates Turkish film/series/anime sites and plays their streams in its own player. Each site is a provider: `src-tauri/src/providers/<id>.rs` implementing `MediaProvider` (`trait_def.rs`):
```rust
pub trait MediaProvider: Send + Sync {
    fn id(&self) -> &'static str; fn name(&self) -> &'static str; fn priority(&self) -> u8; fn supports_series(&self) -> bool;
    async fn search(&self, query: &str) -> Vec<MediaItem>;
    async fn get_popular(&self) -> Vec<MediaItem>;
    async fn get_details(&self, url: &str) -> Option<MediaItem>;   // episodes for series
    async fn extract_stream(&self, url: &str) -> Option<StreamResult>;
}
```
Registration: `providers/mod.rs` (`pub mod`) + `aggregator.rs` `Aggregator::new()` list (and the `providers()` list in `examples/massprobe.rs` if it has its own list). Shared helpers: `providers/common.rs` (`build_result`, `variant_from`, `resolve_candidates`, selectors), `net.rs` (`get_html`, `absolute_url`, `resolve_embed` universal embed resolver: VideoPark, FirePlayer clones, ok.ru, vidmoxy, RapidVid, nested iframes; `COOKIE_SITES` for sites needing a cookie jar), `cloudflare.rs` (desktop-only hidden WebView fetch for Cloudflare-protected sites; `is_cf_webview_supported()` false on mobile, so such providers must be hidden on mobile like existing ones). Domain overrides: `sites.json` / `sites.rs`. Study 2-3 existing providers first (e.g. `filmekseni.rs`, `sinemaizle.rs`, `fullhdfilm.rs`, `koreanturk.rs`, `animecix.rs`) and copy their structure, test layout (unit tests on saved HTML fixtures + `#[ignore]` live network tests) and error handling.

Already existing providers (do NOT duplicate a site already covered): kultfilmler, jetfilm, filmmodu, fullhdfilm, hdfilmvip (hdfilmcehennemi.mobi/.vip), drfilm, filmkovasi, diziyou, filmizle, filmekseni, sinemaizle, hdfilmcenneti, puhutv, showtv, kanald, atv, startv, tv2, tv8, dizifon, dizipub (dizibox), dizilla (dizigom), dizipal, dizifilmizle, izlemovie, dizirella, ddizi, koreanturk, diziasya, tranimeizle, animecix, anizm, animeizle, belgeselx, rarefilmm, archive, legal, youtube; dormant: cizgimax, hdfilmizle. Check `git log`/grep for any others (e.g. hdfilmcehennemi.nl, filmmakinesi) before picking.

Known hard ones from earlier research (skip unless you find a clean path): DiziWatch/AsyaWatch (SHA-256 proof-of-work player), TürkAnime/DiziMom/UğurFilm (JS-gated), SezonlukDizi (reCAPTCHA), OpenAnime (bot protection), yabancidizi (520).

## How to research a site
Use `curl -sL -A "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"`; follow redirects (`curl -sIL`) for current domains; look at search endpoints (WordPress `/?s=`, `/wp-json/`, JSON APIs, `__NEXT_DATA__`/`__NUXT_DATA__`), the watch page player iframe → embed → m3u8/mp4 chain. Confirm a real stream: fetch the m3u8 and the first segment (TS starts with 0x47) or MP4 headers, with the Referer the player uses. Only ship a provider whose search, details (episodes for series) and stream extraction actually work live today.

## Acceptance criteria
- Each new provider: search works for at least 2 real titles, popular returns items, details give episodes (series), extract_stream returns a source that plays (verified m3u8/segment or mp4 bytes). Prove each with the `#[ignore]` live test and/or `cargo run --example smoke -- "<title>"` / `searchcheck`.
- Registered in `mod.rs` + `aggregator.rs` (+ massprobe list if separate). Sensible `priority` (new unproven sites after the established ones). Cloudflare sites desktop-only like existing ones.
- From `src-tauri`: `cargo fmt --check` (at least for files you touched: `rustfmt --check <files>`), `cargo clippy --all-targets --locked -- -D warnings`, `cargo test --lib --locked` all pass.
- Commit your work in this worktree's branch with a clear Turkish message (one commit per provider is fine). Do not push.

## Quality bar
Production code. No placeholders, TODOs, mock data or fake success paths. Handle missing fields, changed HTML, timeouts (return empty/None, never panic). Match existing style. Do not use prettier. Do not touch `web/`, Android, proxy, or other providers' files except the registration lists (and `net.rs` `COOKIE_SITES` / `resolve_embed` only if a new embed host genuinely needs a new resolver branch — keep such changes small and tested). Split research of different sites across your own sub-agents in parallel; integrate yourself.

## Report (end your final message with this)
Status: done|partial|blocked. Table: provider id, site, film/dizi/anime, what was verified live (titles, stream host). Sites you tried and rejected, with the reason. Files changed. Commands run + results. Known risks.
