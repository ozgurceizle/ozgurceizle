**Status: partial — 1/5 sağlayıcı eklendi.**

Canlı video akışını doğrulayamadığım siteleri projeye eklemedim.

| Provider ID | Site | Tür | Canlı doğrulama |
|---|---|---|---|
| `infilmizle` | infilmizle.com | Film + Dizi | Batman ve Drive araması, popüler içerikler, House of the Dragon bölümleri, HotStream HLS ve seyret2.store video segmenti |

İlk video segmenti HTTP 200 döndürdü. 6.797.516 baytlık TS dosyasının ilk baytı `0x47` olarak doğrulandı.

### Elenen adaylar

| Site | Neden |
|---|---|
| filmmakinesi.to | HTTP 403 |
| filmizlesene.com | Reklam yönlendirmesi |
| hdfilmcehennemi.land | SetPlay akışı çözülemedi |
| hdfilmcehennemi.is | Cloudflare |
| 720pizle | Bağlantı ve DNS hataları |
| filmanya.com | RapidVid çözücü sonuç vermedi |
| filmizleyin.net | VK Video çözülemedi |
| hdcehennemi.com | İnfilmizle ile aynı içerik ve oynatıcı bağlantısı |
| filmcix.com | Akış doğrulanamadı |
| fullfilmizlede.com | PlayTurka akışı doğrulanamadı |
| filmizzle.com | HTTP 500 |
| filmbol.org | İndirme odaklı |

### Değiştirilen dosyalar

- `src-tauri/src/providers/infilmizle.rs`
- `src-tauri/src/providers/infilmizle_fixture.html`
- `src-tauri/src/providers/mod.rs`
- `src-tauri/src/aggregator.rs`
- `src-tauri/examples/massprobe.rs`

### Test sonuçları

| Komut | Sonuç |
|---|---|
| `cargo fmt --check` | ✅ Geçti |
| `cargo clippy --all-targets --locked -- -D warnings` | ✅ Geçti |
| `cargo test --lib --locked` | ✅ 264 başarılı, 25 ignored |
| `cargo test --lib --locked infilmizle -- --include-ignored` | ✅ 2 başarılı |

**Commit:** `f2b32f2` — Filmci Abi film ve dizi sağlayıcısını canlı akış testleriyle ekle.

Push yapılmadı. Çalışma dizini temiz.

**Bilinen riskler:** HotStream bağlantıları ve site HTML yapısı değişebilir. Beş sağlayıcı hedefinin dört tanesi eksik kaldı.