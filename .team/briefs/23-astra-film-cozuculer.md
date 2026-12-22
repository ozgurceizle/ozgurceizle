# 23 Astra: film sağlayıcıları 2. tur (çözücüler)

Workdir: `C:\Users\kullanici\Desktop\Projeler\ozgurceizle-film` (branch `ekip/yeni-film-saglayicilar`, already has your `infilmizle` commit f2b32f2). Work only here.

## Your task
Round 1 (brief 20, your report `.team/reports/20-astra-film-saglayicilar.md` in the main repo) added only 1 of 5 sites. Most rejections were **missing embed resolvers**, not dead sites. This round: write the resolvers and ship those sites. Target: **at least 4 more working film providers**.
1. `filmanya.com` — "RapidVid çözücü sonuç vermedi": `fullhdfilm.rs` already decodes RapidVid `window._p8` JSON (`cm` HLS, `tm` fallback, `ct` VTT). Find why it differs here (other RapidVid page variant/packer?) and make the shared resolver handle both; move the RapidVid logic into `net.rs resolve_embed` (or a small `embeds.rs` helper — check what `embeds.rs` already holds) so every provider benefits, keeping fullhdfilm working (its tests must still pass).
2. `filmizleyin.net` — VK Video: add a VK (`vk.com/video_ext.php`, `vkvideo.ru`) resolver: the embed page carries `hls`/`url720…` in JSON (`playerParams`/`"hls":`); return HLS or the best MP4 with the needed Referer.
3. `fullfilmizlede.com` — PlayTurka player: trace it (iframe → packed JS/`eval(function(p,a,c,k,e,d)` unpacking — check if `net.rs` already has an unpacker — → m3u8).
4. `hdfilmcehennemi.land` — SetPlay: trace and resolve; if it is the same catalog as the existing `hdfilmvip` provider (hdfilmcehennemi.mobi/.vip), instead add the new domain/resolver to that provider rather than a duplicate.
5. `filmcix.com` — retry stream tracing.
6. If any of these is truly impossible, replace it with another new working movie site (search more: "film izle" Turkish sites at current domains).
Each new resolver: unit test on a saved fixture (redact nothing secret; just HTML/JS) + `#[ignore]` live test.

The rest of brief 20 (context, research method, acceptance criteria, quality bar, report format) still applies; it is copied below.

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
