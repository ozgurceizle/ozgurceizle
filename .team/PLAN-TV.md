# TV sürümü: baştan, hafif, akıcı (2026-12-21)

Lider: Claude. Ekip: Astra (Codex: çekirdek, native, motor, hata ayıklama), Neon (agy: araştırma, tasarım, ekranlar).

## İstek
Kullanıcının istekleri:
- TV'de kumanda geçişleri çok akıcı olmalı ("yağ gibi"), uygulama hiç kasmamalı ve çok az bellek kullanmalı.
- 1 Gbit bağlantıda bile donan oynatıcı düzelmeli; oynatıcı güzel olmalı.
- TV'de bir ayarlar sayfası olmalı.
- Sağlayıcılar stabil çalışmalı.
- TV için ayrı bir sürüm yapılmalı; arayüz baştan yazılmalı ve UI kütüphanesi tamamen değişmeli.
- Tasarım, gerçek TV uygulamaları (Netflix, Google TV, Apple TV, Prime) incelenerek yapılmalı.

## Mevcut durum
- **Oynatıcılar:** Android'de (TV ve telefon) film ve dizi native Media3 ile oynar (`PlayerActivity.kt`). Canlı TV, WebView içindeki `HlsPlayer.tsx` (hls.js) ile oynar.
- **Proxy:** `src-tauri/src/proxy.rs` içinde segment önbelleği, SEGMENT_TIMEOUT ve tek yeniden deneme var.
- **Mevcut TV arayüzü:** `web/src/TvApp.tsx` + `tv.ts` (geometrik D-pad) + `tv.css`, tamamı React/Astryx üzerinde. `MainActivity.kt` UA'ya `OzgurceizleTV` ekler.

## Mimari kararlar
1. **Ayrı TV girişi.**
   - `web/src/main.tsx`, `tv.ts` içindeki `isTv` (UA `OzgurceizleTV` veya `?tv=1`) ile karar verir.
   - TV ise `import('./tvapp/boot')`, değilse `import('./desktopMain')` (eski main içeriği, Astryx CSS dahil).
   - TV yolu React, Astryx ve hls.js'den hiçbirini statik olarak yüklemez.
2. **UI kütüphanesi: SolidJS** (`solid-js`, `vite-plugin-solid`).
   - Sanal DOM yoktur ve sinyaller yalnız değişen düğümü günceller.
   - Kapsam: Solid yalnız `web/src/tvapp/**`. `@vitejs/plugin-react` bu klasörü `exclude` eder. TV kodu TSX'te `jsxImportSource: solid-js` kullanır (dosya başı pragma `/** @jsxImportSource solid-js */` veya ayrı tsconfig).
3. **Odak motoru** (`tvapp/core/focus.ts`): ölçümsüz, model tabanlı.
   - Ekran bir dizi **satırdan** oluşur, her satır bir dizi **öğedir**.
   - ←/→ satır içinde, ↑/↓ satırlar arasında hareket eder. Her satır kendi son sütununu hatırlar.
   - DOM okumaz (getBoundingClientRect yok). Odak değişimi yalnız `transform: translate3d` ile şeridi kaydırır.
   - Tuş tekrarında kare başına en çok bir adım (rAF birleştirme).
4. **Performans bütçesi** (Mi Stick 1 GB RAM hedefi):
   - JS heap < 60 MB.
   - DOM'da raf başına görünür ± 3 kart; raflar dikeyde sanallaştırılır (görünür ± 1 raf).
   - Poster w342, vitrin w1280; `decoding=async`; odak dışı görsel önceden yüklenmez.
   - Animasyon yalnız transform/opacity, 160–200 ms. Blur, box-shadow animasyonu ve backdrop-filter yok.
5. **Veri:** mevcut React'sız modüller yeniden kullanılır (`api.ts`/`webApi.ts`, `history.ts`, `settings.ts`, `lists.ts`, `tmdb` yardımcıları). React hook'ları kullanılmaz; ince adaptörler `tvapp/data/*` altında yazılır.
6. **Oynatma:**
   - Film ve dizi: Android'de native `PlayerActivity` (`nativePlayer.ts`).
   - Canlı TV: `tvapp` içinde hafif hls.js oynatıcı (dinamik import).
   - Native yoksa (tarayıcıda `?tv=1`) web oynatıcı kullanılır.

## Ekranlar
- Profil seçimi
- Ana sayfa: vitrin + raflar
- Filmler, Diziler, Canlı TV
- Arama (ekran klavyesi)
- Detay (kaynak seçimi, sezon/bölüm)
- **Ayarlar:** kaynaklar aç/kapa, varsayılan kalite, altyazı dili ve boyutu, tampon profili, ebeveyn kilidi, önbelleği temizle, hakkında/sürüm
- Sol kenarda daralan menü

## Paketler
| # | Sahip | Konu | Dosyalar | Durum |
|---|---|---|---|---|
| R1 | Neon | TV UI araştırması + uygulanabilir tasarım şartnamesi | .team/tv-design.md | tur 1 |
| A1 | Astra | Donma kök nedeni ve düzeltmesi: native LoadControl/bant genişliği/HTTP bağlantı havuzu, proxy akışı, canlı hls.js ayarları | PlayerActivity.kt, MainActivity.kt, src-tauri/src/proxy.rs, web/src/player/** | tur 1 |
| A2 | Astra | TV iskeleti: giriş ayrımı, Solid kurulumu, odak motoru, kabuk/yönlendirici, veri adaptörleri, Ayarlar ekranı (işlevsel) | web/src/main.tsx, web/src/desktopMain.tsx, web/src/tvapp/**, vite.config.ts, tsconfig*.json | tur 1 |
| N1 | Neon | Ekranlar ve görsel sistem (R1 + A2 üzerine) | web/src/tvapp/screens/**, web/src/tvapp/ui/**, web/src/tvapp/tv.css | tur 2 |
| A3 | Astra | Sağlayıcı kararlılığı: zaman aşımı, devre kesici, sağlık sıralaması | src-tauri/src/aggregator.rs, providers/** | tur 2 |
| C | Claude | Doğrulama, birleştirme, cihaz testi, ölçüm | | |

Tur 1'de A1 ve A2 aynı anda Astra'da çalışır. Dosyaları ayrıktır; cargo'yu yalnız A1 çalıştırır.
