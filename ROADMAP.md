# Yol haritası

Katkı vermek isteyenler buradan bir iş seçebilir. Başlamadan önce [CONTRIBUTING.md](CONTRIBUTING.md)'yi oku.
Aynı işe iki kişi girmesin diye, başladığın maddeyi bir Issue'da yaz ("bunu ben alıyorum").

Zorluk: 🟢 kolay · 🟡 orta · 🔴 zor

---

## 1. Bilinen hatalar

Bu hatalar 29.11.2026 tarihindeki testlerde bulundu (`massprobe` ve arama testleri).

- [ ] 🔴 **Yanlış içerik eşleşmesi (Dune, Clayface).** Kartlar yalnızca başlığa ve yıla göre
  birleştiriliyor (`aggregator.rs` → `merge_lists`, `years_compatible`).
  - Aynı Türkçe adı taşıyan iki film tek kartta birleşiyor. "Dune: Çöl Gezegeni" adı hem 1984
    hem 2021 yapımı film için kullanılıyor, 1984 kartı açılınca 2021 filmi oynuyor.
  - Yılı olmayan kaynaklar (ör. DiziPal'in "Dune" kartı) her yıla uyumlu sayılıyor.
  - **Çözüm önerisi:** TMDB eşleştirmesi (aşağıdaki 3. bölüm). TMDB ID'si tutan kartlar
    birleştirilmez; ID yoksa yılı bilinmeyen kaynak yalnızca tek aday varsa eklenir.
- [ ] 🟡 **Vizyona girmemiş filmler.** Clayface (2026) gibi henüz çıkmamış filmler bazı sitelerde
  sahte ya da başka bir video ile yükleniyor. HDFilm VIP'teki fragman-only sayfalar da kaynak gibi
  görünüyor. TMDB çıkış tarihi gelecekteyse kart "Yakında" olarak işaretlenmeli ve oynatılmamalı.
- [ ] 🟢 **Açıklama, oyuncular, tür eksik.** Arama ve keşfet kartlarında `description` hep boş;
  detay sayfası da çoğu sağlayıcıda yalnızca kısa açıklama veriyor, oyuncu/yönetmen/tür/süre yok.
  TMDB'den doldurulabilir (bkz. 3. bölüm), ya da sağlayıcıların detay sayfalarındaki
  `itemprop="actor"`, JSON-LD (`actor`, `director`, `genre`, `duration`) alanları okunabilir.
- [ ] 🟢 **HDFilm VIP "yakında" filmleri** listeye karışmaya devam ediyor
  (`providers/hdfilmvip.rs` → `strip_upcoming`). Testte 5 filmden 3'ü fragman çıktı.
- [ ] 🟡 **Proxy, bazı segmentlere gelen Range isteğinde 502 dönüyor** (`proxy.rs` →
  `handle_stream_proxy`). Range isteği önbellekteki segmentten karşılanabilir ya da upstream
  `206` vermediğinde tam yanıt kesilerek döndürülebilir.
- [ ] 🟢 **Güncelleme penceresinde sürüm notu boş.** `release.yml` sürümü sabit bir metinle
  oluşturuyor; `latest.json` içindeki `notes` boş geliyor. Notlar commit geçmişinden ya da
  `CHANGELOG.md`'den üretilebilir.
- [ ] 🟢 **Arama "dolgu" sonuçları.** Bir site eşleşme bulamayınca "son eklenenler"
  listesini döndürüyor; 6'dan uzun listeler eleniyor ama kısa dolgu listeleri hâlâ görünüyor
  (ör. "Kuruluş Osman" aramasında ilgisiz tek sonuç).

## 2. Eklenecek kaynaklar (sağlayıcılar)

Hepsi test edildi; erişilebilir ama her birinin bir engeli var. Ayrıntılı notlar her maddenin
altında. Yeni sağlayıcı yazma adımları [CONTRIBUTING.md](CONTRIBUTING.md#yeni-bir-kaynak-site-eklemek) içinde.

- [ ] 🟡 **Çizgimax** (`cizgimax.online`, çizgi film/anime). Kod hazır (`providers/cizgimax.rs`)
  ama kayıtlı değil. Yeni bölümlerde `var servers = JSON.parse(atob(...))` bloğu yok, sunucular
  başka bir yolla yükleniyor; o yol bulunmalı. VidMoly sunucuları oynuyor, Google Drive ve Dzen
  oynamıyor.
- [ ] 🔴 **DiziWatch** (`diziwatch.app`, anime ağırlıklı). Oynatıcı adresi şifreli
  (PBKDF2-SHA512 + AES-256-CBC) ve HLS listesi küçük bir proof-of-work ister
  (`sha256("{N}|{salt}|{gate.n}")`). Arama: `POST /api/mj` (`Origin` ve `Sec-Fetch-Site:
  same-origin` başlıkları gerekli).
- [ ] 🔴 **AnimeciX** (`animecix.tv`) — istekler imzalı başlık istiyor.
- [ ] 🔴 **TRAnimeİzle** (`tranimeizle.live`) — oynatıcı API'si belirsiz, Turnstile olabilir.
- [ ] 🟡 **Yabancı Dizi** (`yabancidizi.news`) — arama çalışıyor (`POST /search?qr=`),
  oynatıcı uç noktası `/ajax/service` Cloudflare 520 dönüyor.
- [ ] 🔴 **Sezonluk Dizi** (`sezonlukdizi.cc`) — Filemoon dışındaki kaynaklar reCAPTCHA arkasında.
  Filemoon çözücüsü yazılırsa kısmen eklenebilir.
- [ ] 🟡 **Film Kovası** (`filmkovasi.co`) — ana kaynak TMDB ID ile `vidsrc.me` gömüyor;
  vidsrc çözücüsü yazılırsa eklenebilir (TMDB işiyle birlikte gider).
- [ ] 🔴 **Cloudflare arkasındakiler:** hdfilmcehennemi.nl, filmmakinesi.to, webteizle.info,
  anizm.net, FullHDFilm (kod `providers/fullhdfilm.rs` içinde duruyor). Cloudflare'i aşmadan
  çalışmıyorlar; tarayıcı tabanlı bir çözüm (WebView'de çerez alma) gerekir.
- [ ] 🟡 **HDFilmizle** — kod duruyor (`providers/hdfilmizle.rs`), ama video sunucuları
  (Vidrame) kapalı ya da servis sağlayıcılarca engelli. Yeni sunucu adresleri bulunursa geri açılabilir.
- [ ] 🟢 **Embed çözücüleri:** Filemoon, StreamWish, Voe, Dood. Bunlar `net.rs` →
  `resolve_embed` içine eklenirse birçok sitenin "alternatif" kaynakları da oynar.

## 3. TMDB entegrasyonu (öncelikli)

Yukarıdaki eşleşme ve eksik bilgi hatalarının çoğunu çözer.

- [ ] 🟡 Rust tarafında küçük bir TMDB istemcisi (`src-tauri/src/tmdb.rs`): başlık + yıl ile
  arama, Türkçe (`language=tr-TR`) açıklama, oyuncular, tür, süre, çıkış tarihi, afiş.
  API anahtarı kullanıcının ayarlarından alınmalı ya da anahtar gerektirmeyen bir ara katman
  kullanılmalı; anahtar repoya konmamalı.
- [ ] 🟡 Kart birleştirmede TMDB ID'si kullanmak (`merge_lists`).
- [ ] 🟢 Detay ekranında oyuncu listesi, tür etiketleri, süre, IMDb/TMDB puanı.
- [ ] 🟢 Çıkış tarihi gelecekte olan filmleri "Yakında" olarak göstermek.

## 4. Uygulama özellikleri

- [x] İzleme geçmişi, listeler, rastgele mod, panik tuşu, canlı TV (topluluk katkıları, PR #1–#3).
- [ ] 🟢 Listeleri ve izleme geçmişini cihazlar arasında dışa/içe aktarma (JSON dosyası).
- [x] Dizide "sonraki bölüm" otomatik geçişi (native Android oynatıcıda da). Android: kontrollerle
  birlikte "Sonraki bölüm" düğmesi, bölüm bitince 8 sn geri sayım (OK hemen geçer, başka tuş durdurur),
  kumandada ⏭ tuşu.
- [x] Android oynatıcıda kaynak değiştirme menüsü. Sağ üstte "Kaynak" düğmesi (kumandada Menü tuşu);
  seçilen kaynak aynı saniyeden devam eder. Android kodu değişen PR'lar CI'da derlenip test APK'sı
  ekleniyor (`.github/workflows/android.yml`).
- [ ] 🟢 Ayarlar ekranı: varsayılan dil (dublaj/altyazı), altyazı boyutu, kapatılacak kaynaklar.
- [ ] 🟡 Chromecast / DLNA ile televizyona gönderme.
- [ ] 🟢 İngilizce arayüz çevirisi.

## 5. Test ve altyapı

- [ ] 🟢 `massprobe` testini haftada bir GitHub Actions'ta çalıştırıp sonucu Issue olarak açmak;
  bir site bozulunca hemen fark edilir.
- [ ] 🟢 Sağlayıcı ayrıştırıcıları için kayıtlı HTML örnekleriyle birim testleri
  (`parse_cards`, `parse_details` gibi saf fonksiyonlar).
- [ ] 🟢 `cargo clippy -D warnings` ve `cargo fmt --check` adımlarını CI'a eklemek.
