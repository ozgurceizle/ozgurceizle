Checking formatting, clippy, and unit tests in `src-tauri` now; I'll run the live provider tests once this finishes.
Fixed the clippy range-contains lint in `dramakolik.rs` and re-running `cargo fmt --check`, `cargo clippy`, and `cargo test --lib --locked`.
Running the proxy unit tests and live provider tests (`dramakolik` and `turkceanime`) now; `dramakolik` has already passed and `turkceanime` is finishing its live byte verification.
Yarım kalan üç sağlayıcı canlı olarak doğrulandı: `dramakolik` ve `turkceanime` (eski `toruko.rs`) proje stiline göre yeniden yazılıp paylaşılan Tau Video yardımcısına bağlandı, `cizgitv` ise büyük ölçüde YouTube gömmesi kullandığı için kaldırıldı. Tüm biçimlendirme, clippy, birim ve canlı akış byte testleri geçti ve değişiklikler commit edildi (`dd77d07`, push edilmedi).

### Önemli notlar
- **`dramakolik` düzeltmesi:** Önceki taslak yalnızca DOM'daki ilk 3 `[data-slug][data-ep]` öğesini okuyordu. Sayfadaki `TVSeries` JSON-LD (`numberOfEpisodes`) eklenerek tam bölüm listesi (60 / 40 bölüm) çıkarıldı; `?ep=10` ve `?ep=60` gömmeleri canlı doğrulandı.
- **Paylaşılan Tau Video yardımcısı:** Diğer sağlayıcı dosyalarına dokunmama kuralı nedeniyle [animecix.rs](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle-dizi/src-tauri/src/providers/animecix.rs) değiştirilmedi; `parse_tau_video` ve `resolve_tau_video` [common.rs](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle-dizi/src-tauri/src/providers/common.rs) içine eklendi ve [turkceanime.rs](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle-dizi/src-tauri/src/providers/turkceanime.rs) tarafından kullanıldı.
- **`web/` değişikliği yapılmadı.** UI alias / anime listesi için eklenecek yeni sağlayıcılar:
  - `dramakolik` — anime **değil** (Asya / kısa dizi, Türkçe altyazı ve dublaj)
  - `turkceanime` — **anime** (Türkçe altyazılı ve dublajlı anime)

---

## Report

Status: done

| provider id | site | type | live verification |
| --- | --- | --- | --- |
| `dramakolik` | `https://dramakolik.co` | dizi (Asya / kısa dizi, anime değil) | Popüler: 30 kart (ana sayfada 54 tekil slug). Arama/detay/akış: **Yengenin İntikamı** (60 bölüm; ep 1 ve ep 10, `dramakolik.co`, HLS `#EXTM3U` + TS ilk byte `0x47`, 1 TR altyazı), **Tabuttaki Öpücük** (40 bölüm; ep 1, `dramakolik.co`, MP4 `ftyp`, 1 TR altyazı). |
| `turkceanime` | `https://turkceanime.com` | anime (dizi, **anime**) | Popüler: 53 kart. Arama/detay/akış: **Ranma 1/2** (37 bölüm, çok sezonlu; S3E9, `irtau1-r2.tauv1.workers.dev`, Tau Video 1080p MP4 `ftyp`), **Naruto: Shippuuden** (24 bölüm; S1E1, `krimhilde-1.cfd` 480p MP4 `ftyp` + `turkceanime.com` HLS 480p TS ilk byte `0x47`). |

### Removed providers and why
- **`cizgitv` (`https://www.cizgifilm.tv`)** — `cizgitv.rs`, `cizgitv.html` ve `mod.rs` / `aggregator.rs` / `massprobe.rs` kayıtları silindi. Canlı kontrolde `/cizgi-filmler` üzerindeki ilk 16 yapımın **14'ünde** bölüm başına yalnızca `youtube.com/embed/...` iframe'i vardı (`net::resolve_embed` YouTube URL'lerini reddediyor), **1'inde** (Sünger Bob) desteklenmeyen `player.vimeo.com` / `docs.google.com` vardı ve yalnızca **1'inde** (Kaptan Tsubasa: Rüya Takımı) eski bölümlerde `odnoklassniki.ru` bulundu (yeni bölümleri yine YouTube). Önceki `live_cizgitv` testi Gumball'da `else { continue }` ile 0 akışla sessizce geçiyordu.
- Eski **`toruko.rs`** ve **`src-tauri/tests/fixtures/toruko.html`** silinerek `turkceanime.rs` + `turkceanime_sample.html` olarak sağlayıcı yanına taşındı ve yeniden yazıldı.

### Files changed
- [common.rs](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle-dizi/src-tauri/src/providers/common.rs) — `parse_tau_video`, `resolve_tau_video` ve birim testi eklendi.
- [dramakolik.rs](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle-dizi/src-tauri/src/providers/dramakolik.rs) — okunabilir stile yeniden yazıldı, JSON-LD `TVSeries` ile tam bölüm sayısı eklendi, `DramaKolikProvider` olarak adlandırıldı (`priority = 4`), birim + `#[ignore = "live"]` testleri eklendi.
- [dramakolik_sample.html](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle-dizi/src-tauri/src/providers/dramakolik_sample.html) — `TVSeries` JSON-LD bloğu eklendi.
- [turkceanime.rs](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle-dizi/src-tauri/src/providers/turkceanime.rs) — `toruko.rs` okunabilir stile yeniden yazıldı (`id = "turkceanime"`, `name = "Türkçe Anime"`, `priority = 4`), `common::resolve_tau_video` + doğrudan `/hls?u=...` desteği + `net::resolve_embed` yedeği, birim + `#[ignore = "live"]` testleri eklendi.
- [turkceanime_sample.html](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle-dizi/src-tauri/src/providers/turkceanime_sample.html) — fixture `tests/fixtures/` altından sağlayıcı yanına taşındı ve genişletildi.
- [mod.rs](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle-dizi/src-tauri/src/providers/mod.rs) — `cizgitv` kaldırıldı, `dramakolik` ve `turkceanime` alfabetik eklendi.
- [aggregator.rs](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle-dizi/src-tauri/src/aggregator.rs) — `CizgiTv` kaldırıldı, `DramaKolikProvider` ve `TurkceanimeProvider` eklendi.
- [massprobe.rs](file:///C:/Users/kullanici/Desktop/Projeler/ozgurceizle-dizi/src-tauri/examples/massprobe.rs) — `cizgitv::CizgiTv` kaldırıldı, `dramakolik::DramaKolikProvider` ve `turkceanime::TurkceanimeProvider` eklendi.

### Commands + results
- `cargo fmt` + `cargo fmt --check` → exit 0 (geçti)
- `cargo clippy --all-targets --locked -- -D warnings` → exit 0 (uyarısız geçti)
- `cargo test --lib --locked` (sandboxed) → 269 passed, 2 failed (`proxy::range_tests::range_through_proxy` ve `proxy::memory_tests::playlist_lookalike_is_streamed_and_real_playlist_rewritten`, sandbox loopback engeli nedeniyle HTTP 400).
- `cargo test --lib --locked` (ağ erişimiyle) → exit 0 (**271 passed; 0 failed; 29 ignored**)
- `cargo test --lib --locked providers::dramakolik -- --include-ignored --nocapture` → exit 0 (**3 passed; 0 failed**)
- `cargo test --lib --locked providers::turkceanime -- --include-ignored --nocapture` → exit 0 (**3 passed; 0 failed**)
- `git commit -m "DramaKolik ve Türkçe Anime sağlayıcılarını tamamla, cizgitv'yi kaldır"` → exit 0 (`dd77d07`, çalışma ağacı temiz, push edilmedi)
