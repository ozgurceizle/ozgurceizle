## Paket 15 — Sinematik TV arayüzü

**Durum: Geliştirme ve tarayıcı doğrulaması tamamlandı.** Mi TV Stick üzerinde performans doğrulaması bekliyor.

![Yeni TV ana ekranı](docs/tv-shots/home-hero.png)

Markanın limon yeşili, karanlık sinematik zemin, beyaz odak halkaları ve kumandaya özel gezinme sistemi uygulandı.

### Tamamlanan ekranlar

Dokuz ekranın tamamı 1920×1080 çözünürlükte kaydedildi ve görsel olarak incelendi.

| Ekran | Görüntü |
|---|---|
| Ana sayfa ve vitrin | [home-hero.png](docs/tv-shots/home-hero.png) |
| Odaklanmış raflar | [home-rails.png](docs/tv-shots/home-rails.png) |
| Genişleyen menü | [nav.png](docs/tv-shots/nav.png) |
| Film detayı | [detail-film.png](docs/tv-shots/detail-film.png) |
| Dizi, sezon ve bölümler | [detail-dizi.png](docs/tv-shots/detail-dizi.png) |
| Türkçe ekran klavyesi | [search.png](docs/tv-shots/search.png) |
| Canlı TV | [canli-tv.png](docs/tv-shots/canli-tv.png) |
| Ayarlar | [ayarlar.png](docs/tv-shots/ayarlar.png) |
| Profil seçimi | [profile.png](docs/tv-shots/profile.png) |

Web oynatıcıya otomatik gizlenen kontroller, ilerleme çubuğu ve duraklatma göstergesi de eklendi.

### Değişen dosyalar

`web/src/tvapp/` altında uygulama kabuğu, ekranlar, stiller, odak motoru, sanallaştırma ve veri adaptörleri güncellendi. `scripts/tv-smoke.mjs` genişletildi.

### Doğrulama

| Komut | Sonuç |
|---|---|
| `npm run typecheck` | ✅ Geçti |
| `npx vitest run` | ✅ 311/311 test |
| `npm run build` | ✅ Geçti |
| `npm run doctor` | ✅ 0 hata, 2 uyarı |
| `npm run tv:smoke` | ✅ Geçti |

### Paket boyutları

| JavaScript | Boyut | Gzip |
|---|---:|---:|
| TV App | 78,11 KB | 29,50 KB |
| Focus ve Solid | 24,25 KB | 9,94 KB |
| Boot | 9,78 KB | 4,45 KB |
| **Toplam statik TV grafiği** | **125,50 KB** | **50,00 KB** |

Statik TV grafiğinde React, Astryx ve hls.js bulunmuyor. HLS yalnızca gerektiğinde dinamik yükleniyor.

### Bilinen eksikler

- Yeni sürüm Mi Stick’e kurulmadı. Beş raf sonrasında **170 MB PSS hedefi henüz doğrulanmadı.**
- Ekran görüntüleri geliştirme kataloğu ve projedeki yerel tanıtım görselleriyle alındı.
- Gerçek yayın, EPG ve native oynatıcı akışları cihazda yeniden test edilmedi.
- Astryx Doctor, CLI yolu ve bileşen kullanımı hakkında iki uyarı verdi.

Ortak Beyin ve devir-teslim kayıtları güncellendi.