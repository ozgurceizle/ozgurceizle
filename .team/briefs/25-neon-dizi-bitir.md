# 25 Neon: yarım kalan dizi/anime sağlayıcılarını bitir

Workdir: `C:\Users\kullanici\Desktop\Projeler\ozgurceizle-dizi` (git worktree, branch `ekip/yeni-dizi-saglayicilar`). Work only here. You may run shell commands (cargo, curl, git).

## Your task
Astra hit its quota mid-task and left **uncommitted work in progress** for three providers (see `git status`):
- `src-tauri/src/providers/dramakolik.rs` (+ `dramakolik_sample.html`) — dramakolik.co, Asian dramas (Kore/Asya dizisi, Türkçe altyazı).
- `src-tauri/src/providers/toruko.rs` (+ `src-tauri/tests/fixtures/toruko.html`) — turkceanime.com anime, Tau Video player (`tau-video.xyz`; `animecix.rs` already resolves Tau Video `tau-video.xyz/api/video/<id>` → MP4: reuse that pattern/helper rather than copying).
- `src-tauri/src/providers/cizgitv.rs` (+ `cizgitv.html`) — cartoon site (find its base URL in the file).
Registration lines in `mod.rs` / `aggregator.rs` / `examples/massprobe.rs` are partially added (only 2 of 3).

1. For each: verify the site works live today (search, popular, details with seasons/episodes, a stream whose bytes are real: m3u8 + first TS segment byte 0x47, or MP4 `ftyp`). If a site does not work, delete its files and registration and say why.
2. Rewrite the code to the project's normal readable style (toruko.rs is minified one-liners; it must look like other providers, e.g. `animecix.rs`, `koreanturk.rs`): proper formatting (`cargo fmt`), clear names, doc comments where non-obvious. Move fixtures next to the provider like other providers do (`src-tauri/src/providers/<id>_*.html`), not `tests/fixtures`. Give `toruko` a clear id (`turkceanime`) and Turkish display name.
3. Each provider: unit test on its fixture + `#[ignore]` live test (search → details → extract_stream → fetch first bytes).
4. Anime providers: add the new anime provider id to `ANIME_PROVIDERS` sets in `web/src/Discover.tsx` and `web/src/aniskip.ts` (just the id string). Add display aliases in `web/src/sourceNames.ts` `SOURCES` (pick unused star/Japanese/Korean style names, like existing entries).
5. Run from `src-tauri`: `cargo fmt --check`, `cargo clippy --all-targets --locked -- -D warnings`, `cargo test --lib --locked`, and each live test with `cargo test --lib --locked providers::<id> -- --include-ignored`. All must pass. Then `git add` and commit with a Turkish message (do not push). Do not touch other providers' files.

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

## Quality bar
Production code, no placeholders/TODOs/mock data/fake success. Never panic on bad HTML or network errors (return empty/None). No prettier.

## Report (end your final message with this)
Status: done|partial|blocked. Table: provider id, site, type, what you verified live (titles, stream host, byte check). Removed providers and why. Files changed. Commands + results.
