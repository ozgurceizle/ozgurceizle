## Durum

**14 Astra — Sağlayıcı kararlılığı uygulandı.** Clippy ve kütüphane testleri geçti. Proje genelindeki biçim kontrolünde görev kapsamı dışındaki dosyalardan kaynaklanan hatalar kaldı.

## Değiştirilen dosyalar

- `src-tauri/src/aggregator.rs`
- `src-tauri/src/health.rs`
- `src-tauri/src/net.rs`
- `src-tauri/src/providers/` altındaki 23 sağlayıcı dosyası

Proxy, Android ve web dosyalarına dokunmadım. Mevcut API sözleşmelerini korudum.

## Yapılanlar

| Özellik | Sonuç |
|---|---|
| Circuit breaker | 3 ardışık hatadan sonra 90 saniyeden 10 dakikaya kadar artan bekleme, tek deneme isteği ve başarılı yanıtta sıfırlama |
| Progressive sonuçlar | 4 faydalı sağlayıcı yanıtında veya 2,2 saniyelik yumuşak sürede dönüş |
| Önbellek | Geç yanıtların arka planda kaydedilmesi, 3 dakikalık arama önbelleği ve eski popüler sonuçların korunması |
| Akış çıkarma | Sağlık puanına göre sıralama, 4 saniyelik paralel alternatif başlatma, geçici hatalarda tek tekrar ve hata günlüğü |
| HTTP | Paylaşılan bağlantı havuzu, 4 saniye bağlantı ve 7 saniye okuma zaman aşımı, gzip ve Brotli |

### `sintel` aramasının sıfır dönmesi

Normalizasyon ve sorgu uzunluğu sınırı `sintel` sorgusunu bozmuyor. Mevcut kod zaten boş sonuçları önbelleğe almıyordu.

Popüler kataloğun çalışması, sağlayıcıların arama uçlarının da çalıştığını garanti etmiyor. Arama başarısız olduğunda popüler önbellekteki tam başlık eşleşmelerini kullanacak bir geri dönüş ekledim ve test ettim.

Hosted API'deki spesifik sıfır sonucunun kesin nedenini canlı ortamda doğrulayamadım.

## Doğrulama

| Komut | Sonuç |
|---|---|
| `cargo fmt --check` | ❌ Kapsam dışındaki 6 dosyada biçim farkı |
| Değiştirilen dosyalarda `rustfmt --check` | ✅ Geçti |
| `cargo clippy --all-targets --locked -- -D warnings` | ✅ Geçti |
| `cargo test --lib --locked` | ✅ 263 başarılı, 0 başarısız, 24 atlanan |
| `git diff --check` — görev kapsamı | ✅ Geçti |

## Riskler

- Gerçek TV cihazında gecikme ve canlı sağlayıcı performansı henüz ölçülmedi.
- Mevcut Cloudflare engeli için özel 24 saatlik bekleme davranışı korundu.
- Anizm yönlendirme başlığını okuyabilmek için ayrı, paylaşılan HTTP havuzu kullanıyor.
- Genel biçim kontrolünü geçirmek için kapsam dışındaki dosyaların ayrıca düzeltilmesi gerekiyor.