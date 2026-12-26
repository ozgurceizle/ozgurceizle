# Yol haritası

Katkı vermek isteyenler buradan bir iş seçebilir. Başlamadan önce [CONTRIBUTING.md](CONTRIBUTING.md)'yi oku.
Aynı işe iki kişi girmesin diye, başladığın maddeyi bir Issue'da yaz ("bunu ben alıyorum").

Zorluk: 🟢 kolay · 🟡 orta · 🔴 zor

---

## 1. Bilinen hatalar

Bu hatalar 29.11.2026 tarihindeki testlerde bulundu (`massprobe` ve arama testleri).

- [x] **macOS'ta indirilen uygulama açılmıyordu** (yalnızca derleyen bilgisayarda çalışıyordu).
  *Çözüldü (#15): imzasız paket indirilince karantinaya alınıp "hasarlı" sayılıyordu; paket artık ad-hoc imzalı, README'de ilk açılış adımları ve `xattr -cr` var. Bir Mac'te yeni sürümle denenmeli.*
- [x] 🔴 **Yanlış içerik eşleşmesi (Dune, Clayface).** Kartlar yalnızca başlığa ve yıla göre
  birleştiriliyor (`aggregator.rs` → `merge_lists`, `years_compatible`).
  *Çözüldü:* `merge_lists` aynı adlı farklı yıl/türdeki yapımları ayrı kartlarda tutar ve her birinin kendi kopyalarını doğru şekilde birleştirir; bilinmeyen yıl bilinen sürüme eklenmez, TMDB eşleştirmesi tür ve yılla doğrulanır ve içerik sayfasından "Yanlış eşleşme mi?" ile elle düzeltilebilir.
- [x] 🟡 **Vizyona girmemiş filmler.** Clayface (2026) gibi henüz çıkmamış filmler bazı sitelerde 
  sahte ya da başka bir video ile yükleniyor. HDFilm VIP'teki fragman-only sayfalar da kaynak gibi
  görünüyor. TMDB çıkış tarihi gelecekteyse kart "Yakında" olarak işaretlenmeli ve oynatılmamalı.
  *Yapıldı:* çıkış tarihi gelecekte olan film vitrin, TV'de OK ve rastgele mod dahil hiçbir yoldan oynatılmıyor; TV kartlarında da "Yakında" (TMDB anahtarı gerekir).
- [x] 🟢 **Açıklama, oyuncular, tür eksik.** İçerik sayfasında TMDB'den dolduruluyor (bkz. 3. bölüm). Arama ve keşfet kartlarında `description` hep boş;
  detay sayfası da çoğu sağlayıcıda yalnızca kısa açıklama veriyor, oyuncu/yönetmen/tür/süre yok.
  TMDB'den doldurulabilir (bkz. 3. bölüm), ya da sağlayıcıların detay sayfalarındaki
  `itemprop="actor"`, JSON-LD (`actor`, `director`, `genre`, `duration`) alanları okunabilir.
- [x] 🟢 **HDFilm VIP "yakında" filmleri** listeye karışmaya devam ediyor
  (`providers/hdfilmvip.rs` → `strip_upcoming`). Testte 5 filmden 3'ü fragman çıktı.
  *Çözüldü:* site aynı filmleri "Son Eklenen Filmler" altında da listeliyordu; "Yakında Gelecekler"
  bölümündeki filmler artık sayfanın her yerinde eleniyor.
- [x] 🟡 **Proxy, bazı segmentlere gelen Range isteğinde 502 dönüyor** (`proxy.rs` →
  `handle_stream_proxy`). Range isteği önbellekteki segmentten karşılanabilir ya da upstream
  `206` vermediğinde tam yanıt kesilerek döndürülebilir.
  *Çözüldü:* ikisi de yapıldı; Range'de hata veren ya da bağlantıyı kesen sunucuda tam dosya istenip kesiliyor.
- [x] 🟢 **Güncelleme penceresinde sürüm notu boş.** `release.yml` sürümü sabit bir metinle
  oluşturuyor; `latest.json` içindeki `notes` boş geliyor. Notlar commit geçmişinden ya da
  `CHANGELOG.md`'den üretilebilir. *Çözüldü (#6):* `.github/scripts/release-notes.mjs`.
- [x] 🟢 **Arama "dolgu" sonuçları.** Bir site eşleşme bulamayınca "son eklenenler"
  listesini döndürüyor; 6'dan uzun listeler eleniyor ama kısa dolgu listeleri hâlâ görünüyor
  (ör. "Kuruluş Osman" aramasında ilgisiz tek sonuç).
  *Çözüldü:* bir eşleşme varsa ilgisiz başlıklar düşüyor; sitenin ana sayfasındaki "son eklenenler"den
  gelen ilgisiz başlıklar da düşüyor. "Kuruluş Osman" örneği aslında dolgu değil: filmizle açıklamalarda da
  arıyor. Hiçbir başlık eşleşmiyorsa arama sonuçlarının üstünde "tam eşleşme bulunamadı" uyarısı çıkıyor.

- [x] **Dizilerde bazı sezonların bölümleri "Kaynakta yok" görünüyor.** Örnek: *Lost* —
  7 sitede bulunmasına rağmen (DiziBOX +6) içerik sayfasında 5. sezonun 17 bölümünün hepsi
  "Kaynakta yok". TMDB bölüm listesi geliyor ama sağlayıcının bölüm listesiyle eşleşmiyor.
  Olası nedenler:
  - Sağlayıcının dizi sayfası yalnızca ilk sezon(lar)ı gösteriyor, diğer sezonlar ayrı sayfada ya da
    sonradan yükleniyor (`season_urls`) ve hepsi çekilmiyor (sayfa/zaman sınırı).
  - Birleştirilmiş kartta bölüm listesi yalnızca ana sağlayıcıdan alınıyor; diğer 6 sitenin
    bölümleri birleştirilmiyor.
  - Sezon/bölüm numarası URL'den yanlış ayrıştırılıyor (ör. `5-sezon` yerine farklı kalıp).
  Nereden başlamalı: `DetailPage.tsx` → `Episodes` (TMDB ↔ sağlayıcı eşleşmesi), sağlayıcıların
  `parse_details` / sezon sayfası toplama kodu; `cargo run --example smoke` ile Lost'u deneyin.
  Beklenen: bir sezon ana kaynakta yoksa diğer kaynaklardan (`alternate_matches`) bölüm aranması.
  *Çözüldü:* DiziBOX sezon sayfalarında bölümler `div#category-posts` içindeydi, kod yalnız
  `section#…` arıyordu; Lost'ta 1. sezon dışındaki her şey düşüyordu. Ayrıca ana sitede eksik kalan
  bölümler artık diğer sitelerden tamamlanıyor (en az iki sitede varsa; `fill_missing_episodes`).
  Denemek için: `cargo run --example seasoncheck -- "Lost"`.

## 2. Eklenecek kaynaklar (sağlayıcılar)

Hepsi test edildi; erişilebilir ama her birinin bir engeli var. Ayrıntılı notlar her maddenin
altında. Yeni sağlayıcı yazma adımları [CONTRIBUTING.md](CONTRIBUTING.md#yeni-bir-kaynak-site-eklemek) içinde.

- [x] **Çizgimax** (`cizgimax.online`, çizgi film/anime). Kayıtlı. Yeni bölümlerde sunucular
  `/api/np-resolve/` ile bir Tau video kimliğine çözülüyor; 480p/720p/1080p düz MP4 geliyor, Türkçe
  `.ass` altyazı AnimeciX bölüm listesinden alınıp vekilde WebVTT'ye çevriliyor. Eski bölümlerde
  VidMoly oynuyor. Kalan: bazı bölümlerin tek sunucusu sitenin kendi `mrc` vekili; o da sitede 502
  veriyor.
> 🔒 ile işaretli siteler bir erişim korumasının (Cloudflare, reCAPTCHA, iş kanıtı) arkasında;
> bunlar için ayrı çalışma gerekiyor.

- [ ] 🔒 **DiziWatch** (`diziwatch.app`, anime ağırlıklı). Oynatıcı adresi şifreli
  (PBKDF2-SHA512 + AES-256-CBC) ve HLS listesi küçük bir proof-of-work ister
  (`sha256("{N}|{salt}|{gate.n}")`). Arama: `POST /api/mj` (`Origin` ve `Sec-Fetch-Site:
  same-origin` başlıkları gerekli).
- [x] **AnimeciX** (`animecix.tv`) — *Eklendi (07.12.2026):* açık `secure/` JSON uçları (arama, `related-videos`, `episode-videos`); Tau Video `/api/video/<id>` ile doğrudan MP4.
- [x] **TRAnimeİzle** (`tranimeizle.live`) — açık JSON API; kendi HLS sunucusu (1080p/720p/480p, `wid` çerezi), sezonlar tek dizide. Uygulamada ayrı **Anime** bölümü (v1.12.0).
- [ ] 🔒 **Yabancı Dizi** (`yabancidizi.news`) — arama çalışıyor (`POST /search?qr=`),
  oynatıcı uç noktası `/ajax/service` Cloudflare 520 dönüyor; ana sayfa da artık (02.12.2026)
  Cloudflare doğrulama sayfası gösteriyor.
- [ ] 🔒 **Sezonluk Dizi** (`sezonlukdizi.cc`) — Filemoon dışındaki kaynaklar reCAPTCHA arkasında.
  Filemoon çözücüsü yazılırsa kısmen eklenebilir.
- [x] 🟡 **Film Kovası** (`filmkovasi.co`) — *Eklendi (02.12.2026):* DRFilm ile aynı tema;
  oynatıcı adresleri sayfada `atob("…")` JSON listesinde. Filmlerin yaklaşık yarısı ok.ru
  (`odnoklassniki.ru` adresi artık ok.ru'ya çevriliyor), bunların çoğu oynuyor. Kalanlar YouTube
  fragmanı, Dailymotion, vidsrc, closeload ve filmizle1: bunlar için çözücü yazılırsa oran artar.
  Düşük öncelikli (6): diğer kaynaklarda olmayan filmlerde devreye girer.
- [ ] 🔒 **Cloudflare arkasındakiler:** hdfilmcehennemi.nl, filmmakinesi.to, webteizle.info,
  anizm.net, FullHDFilm (kod `providers/fullhdfilm.rs` içinde duruyor). Cloudflare'i aşmadan
  çalışmıyorlar.
- [ ] 🟡 **HDFilmizle** — kod duruyor (`providers/hdfilmizle.rs`), ama video sunucuları
  (Vidrame) kapalı ya da servis sağlayıcılarca engelli. Yeni sunucu adresleri bulunursa geri açılabilir.
- [ ] 🟡 **Kapatılan kaynaklar** — kodları duruyor, uygulama sormuyor: DiziPal (site kapalı), Filmizle
  (adres başka siteye yönleniyor), FilmEkseni (video sunucusu 403), FullHDFilm (istemciyi doğrulamaya
  takıyor), HDFilmCenneti (bağlantı kesiliyor). Site düzelirse `aggregator.rs` listesine geri eklenir.
- [ ] 🟢 **Embed çözücüleri:** Filemoon, StreamWish, Voe, Dood. Bunlar `net.rs` →
  `resolve_embed` içine eklenirse birçok sitenin "alternatif" kaynakları da oynar.
  *Not (30.11.2026):* şu an kayıtlı sitelerin film sayfalarında bu sunucuların hiçbiri geçmiyor; çözücü,
  bunları kullanan bir site (ör. Sezonluk Dizi → Filemoon) eklenirken birlikte yazılmalı.

### Yasal ve ücretsiz kaynaklar

İçeriği lisanslı ya da kamu malı olan, ücretsiz kaynaklar. Bunlar kaynak listesine
eklendiğinde uygulama, korsan sitelerin kapanmasından etkilenmeyen bir temel katalog kazanır.

- [x] **Internet Archive** (`archive.org`, `feature_films` ve `classic_tv` koleksiyonları):
  kamu malı filmler ve diziler; resmî arama API'si (`advancedsearch.php`) ve doğrudan MP4.
- [x] 🟡 **YouTube'daki resmî ücretsiz yayınlar:** kanal sahiplerinin kendi yüklediği tam
  diziler ve filmler (TRT, yapım şirketlerinin resmî kanalları). YouTube Data API ile kanal
  listesi; oynatma gömülü YouTube oynatıcısıyla.
  *Yapıldı:* yedi resmî kanal (Arzu Film, Erler Film, Full Yeşilçam Filmleri, Avşar Film,
  Türk Filmleri, TRT Arşiv, Unutulmayan Diziler). Anahtarsız: kanalın en çok izlenen ve en son
  yüklenen 15'er videosu (açık Atom beslemeleri). Ayarlardan ya da derlemede `YOUTUBE_API_KEY`
  ile YouTube Data API anahtarı verilirse kanal başına yüzlerce video. Kalan: bölümlerin dizi
  olarak gruplanması, Android/TV'de kumandayla oynatıcı denetimi.
- [x] 🟢 **Ücretsiz yayın (FAST) kanalları:** canlı TV listesine, yayıncıların herkese açık
  yayınladığı reklamlı kanallar (iptv-org'daki `isGeoBlocked` olmayan, lisanslı FAST yayınları).
  *Yapıldı:* `live.rs` (`public_fast_channels` / `merge_public_fast`) coğrafi kısıtlamasız yasal FAST yayınlarını `PAY_BRANDS` filtresi ve canlılık denetimiyle canlı TV listesine ekler.
- [x] 🟡 **Kısa film ve belgesel arşivleri:** NASA, Kültür Bakanlığı ve benzeri kurumların
  herkese açık video arşivleri.
  *Yapıldı:* `providers/legal.rs` (`LegalArchiveProvider`, `"NASA & Belgesel"`) resmî ve anahtarsız NASA Images & Video API (`images-api.nasa.gov`) üzerinden doğrudan MP4 ve altyazı sunar.
- [x] **Show TV** (`showtv.com.tr`) — *Eklendi (07.12.2026):* yasal ve ücretsiz yerli diziler; katalog/arama (`/diziler`, `/diziler/arsivdeki-diziler`, `/arama?ara=`), JSON-LD bölüm listesi ve `data-hope-video` üzerinden DRM'siz HLS/MP4 + Türkçe VTT altyazı (`providers/showtv.rs`).
- [x] **Kanal D** (`kanald.com.tr`) — *Eklendi (07.12.2026):* yasal ve ücretsiz yerli diziler; dizi/arşiv katalogları (`/diziler`, `/diziler/arsiv`), sezon sayfalı bölüm listesi ve `contentUrl` üzerinden DRM'siz HLS akışları (`providers/kanald.rs`).
- [x] **ATV** (`atv.com.tr`) — *Eklendi (07.12.2026):* yasal ve ücretsiz yerli diziler; güncel ve eski diziler (`/diziler`, `/eski-diziler`), bölüm listesi ve `videojs.tmgrup.com.tr/getvideo` üzerinden DRM'siz HLS/MP4 + Türkçe SRT altyazı (`providers/atv.rs`).

## 3. TMDB entegrasyonu ve yeni arayüz

İlk aşama arayüz tarafında yapıldı (`web/src/artwork.ts`, `tmdbData.ts`, `DetailPage.tsx`,
`PersonPage.tsx`). TMDB istekleri şu an tarayıcı tarafından atılıyor; anahtar derlemede
`VITE_TMDB_API_KEY`'den (GitHub secret `TMDB_API_KEY`) ya da Ayarlar → Görseller (TMDB)
penceresinden geliyor.

**Yapılanlar**

- [x] Üst menülü yeni masaüstü düzeni (yan menü kaldırıldı; ayarlar dişli menüsünde).
- [x] Kenardan kenara vitrin: TMDB arka plan görseli + Türkçe/İngilizce logo, yoksa ad.
- [x] Yatay içerik kartları: arka plan görseli + logo; TMDB'de yoksa afiş.
- [x] Tam ekran içerik sayfası: tür, süre, yaş sınırı, puan, slogan, Türkçe açıklama
  (yoksa İngilizce), yaratıcı/yönetmen, senaryo, kanal, yapım şirketi, ülke, dil, seri adı,
  anahtar kelimeler, sıradaki bölümün yayın tarihi.
- [x] Dizi bölümleri: sezon seçici; her bölümde TMDB görseli, adı, yayın tarihi, süresi,
  puanı, açıklaması; sağlayıcıdaki bölümle sezon/bölüm numarasından eşleşir, kaynakta
  olmayan bölüm "Kaynakta yok", yayınlanmamış olan "Yakında" görünür.
- [x] Oyuncu kadrosu, fragman/video oynatma (YouTube gömme), benzer içerikler
  (kataloğda olanlar "Uygulamada" etiketli ve önde).
- [x] Oyuncu/yönetmen sayfası: fotoğraf, biyografi (Türkçe, yoksa İngilizce), doğum tarihi
  ve yaşı, doğum yeri, bilinen işleri, fotoğraflar, sekmeli filmografi; tıklanan yapım
  kataloğdaysa açılır, değilse TMDB sayfası açılır ve "Uygulamada ara" ile aranabilir.
- [x] Sayfalar arası geri dönme (içerik → oyuncu → başka içerik → geri).

**Kalanlar**

- [x] 🟡 TMDB isteklerini Rust tarafına taşımak (`src-tauri/src/tmdb.rs`): anahtar
  uygulama paketinde açıkta durmaz, önbellek diske yazılır, istekler sınırlanır.
  *Çözüldü:* TMDB isteği `tmdb_request` Tauri komutuyla Rust'tan yapılıyor; disk önbelleği
  ve istek aralığı ekleniyor.
- [x] 🟡 Kart birleştirmede TMDB ID'si kullanmak (`merge_lists`); 1. bölümdeki Dune hatası.
  *Yapıldı:* `models.rs` (`MediaItem.tmdb_id`) ve `aggregator.rs` (`merge_lists`): farklı TMDB ID'li yapımlar asla birleştirilmez, aynı TMDB ID ve türdeki yapımlar başlık farklı olsa da birleştirilir.
- [x] 🟡 Eşleşmeyi doğrulama: başlık + yılla yapılan TMDB aramasının yanlış içeriği
  seçtiği durumlar için içerik sayfasında "Yanlış eşleşme mi?" düğmesi ve elle seçim.
  *Yapıldı:* "Yanlış eşleşme mi?" TMDB adaylarını listeler, seçilen kayıt önbelleğe elle eşleşme olarak yazılır; "Otomatik eşleşmeye dön" ile geri alınır.
- [x] 🟢 Çıkış tarihi gelecekte olan filmleri kartlarda da "Yakında" olarak göstermek
  (içerik sayfasında Oynat düğmesi "Yakında" yazıyor ama yine de açılıyor).
  *Çözüldü:* kartlarda "Yakında" etiketi; ayrıntı ve seri eşleşmesinde oynatma düğmesi devre dışı.
- [x] 🟡 Telefonda içerik sayfası: bölüm satırları dar ekranda sıkışıyor; dikey yerleşim
  ve kaydırılabilir sezon sekmeleri.
  *Çözüldü:* mobil vitrin yüksekliği, oyuncu görselleri ve üst bar dar ekran için ayarlandı.
- [x] 🟢 Oynatıcıda TMDB bölüm adı ve görseli (bölüm seçme menüsünde, "Sıradaki bölüm"
  kartında), oynatıcı açılırken arka plan görseli.
  *Yapıldı:* görselli bölümler paneli, duraklatma ekranında TMDB bölüm adı ve açıklaması, yükleme ekranında arka plan ve logo, "Sıradaki" kartında TMDB bölüm görseli (`Player.tsx`).
- [x] 🟢 "Devam et" şeridinde bölüm görseli (kaldığın bölümün TMDB görseli).
  *Yapıldı:* kalınan bölümün TMDB görseli (`useEpisodeStill`).
- [x] 🟢 Tür sayfaları: içerik sayfasındaki tür etiketine basınca o türdeki içerikler.
  *Yapıldı:* etikete basınca "Tümü" sayfası o tür filtresiyle açılır (TMDB tür adı uygulamadaki türe eşlenir).
- [x] 🟢 Koleksiyon sayfası (ör. bütün "Yüzüklerin Efendisi" filmleri, sıralı).
  *Yapıldı:* içerik sayfasında serinin filmleri çıkış sırasıyla ayrı şeritte.
- [x] Kartlarda tür etiketleri ve Keşfet'te türe göre şeritler (Aksiyon, Komedi…).
  *Keşfet'te türe göre şeritler ve tür filtresi yapıldı (#11; türler sitelerin sayfalarından). Kartlarda tür etiketi henüz yok.*
- [x] 🟢 Fragmanın Tauri WebView'de açılmadığı durumlar için (YouTube 153 hatası)
  "YouTube'da aç" seçeneği (`tauri-plugin-opener`).
  *Yapıldı:* fragman penceresinde "YouTube'da aç" bağlantısı (tarayıcıda açılır; `tauri-plugin-opener` eklenmedi).
- [x] 🟢 Oyuncu sayfasında sosyal hesaplar (Instagram, X) ve IMDb bağlantısı.
  *Yapıldı:* IMDb, Instagram, X, Facebook, web sitesi ve TMDB bağlantıları.
- [x] 🟢 İçerik sayfasında kullanıcı yorumları (TMDB reviews) ve "Nerede izlenir"
  (TMDB watch providers, TR).
  *Yapıldı:* TMDB yorumları ve Türkiye için "Nerede izlenir" (JustWatch verisi).
- [x] 🟢 Logosu karanlık olan içerikler için okunurluk (açık gölge ya da beyaz logo tercihi).
  *Yapıldı:* koyu logo ölçülüp beyaza çevrilerek gösterilir (kart, vitrin, içerik sayfası).
- [x] Listeye sürükle-bırak: yan menü kalkınca kayboldu; sürükleme başlayınca açılan
  bir "Listeye bırak" çekmecesi.
  *Yapıldı (#15): sürükleme başlayınca sağda "Listeye bırak" çekmecesi.*
- [x] 🟢 Arama sonuçlarında TMDB'den kişi araması ("Tom Hanks" yazınca oyuncu kartı).
  *Yapıldı:* sonuçların üstünde kişi kartları.

## 4. TV (kumanda) deneyimi

Amaç: kumandayla izlemeye başlamak için gereken tuş sayısını azaltmak. Şu an bir dizinin
kaldığı bölümünü açmak 3–4 basış istiyor (kart → dizi penceresi → bölüm → kaynak seçici).
Yukarıdan aşağıya önem sırasıyla:

- [x] 🟡 **OK ile kaldığı yerden oynatma.** Kartta kısa OK: film kaldığı yerden, dizi
  kalınan ya da sıradaki bölümden, hiç izlenmemişse ilk bölümden açılır
  (`useOzgurceizle.ts` → `playDirect`). OK basılı tutulursa (0,55 sn) eski seçenekler açılır:
  dizide bölüm penceresi, filmde kaynak seçici. Vitrindeki ipucu metni buna göre değişti.
- [x] 🟡 **TV'de kaynak seçiciyi atlamak.** Kartta OK ile açılınca seçici gösterilmez, ilk
  kaynak başlar; açılmazsa oynatıcı sıradakine kendisi geçer (web: `Player.tsx` →
  `fallbackAfterError`, Android: yerel oynatıcı). Seçici, OK basılı tutulunca hâlâ açılır.
  - [ ] 🟢 Gerçek Android TV kumandasında denenmeli: DPAD_CENTER'ın WebView'de `Enter`
    olarak geldiği ve basılı tutunca `keydown` tekrarladığı varsayıldı (`TvApp.tsx`).
- [x] 🟡 **TV içerik sayfası.** Kartta OK'u basılı tutunca açılır. Üstte arka plan + logo ve
  odak hazır bekleyen "▶ Devam et" düğmesi; altında yatay bölüm şeridi (TMDB bölüm görseli,
  adı, açıklaması) ve oyuncu şeridi. Masaüstündeki `DetailPage.tsx` verisini kullanır;
  `TvApp.tsx` şu an eski dizi penceresini (`SeriesDialog`) açıyor.
  *Yapıldı:* kartta OK basılı tutulunca içerik sayfası açılır, odak "Devam et" düğmesinde bekler; bölümler kaynak seçici olmadan oynar. Masaüstündeki sayfanın aynısı; televizyona özel yatay bölüm şeridi yok.
- [x] **Sıradaki bölüme otomatik geçiş** (bkz. 6. bölüm): bölüm bitince 10 saniyelik
  sayaç, OK ile hemen geç, Geri ile iptal. TV'de koltuktan kalkmadan dizi izlemenin şartı.
  *Yapıldı (#11): Android/TV oynatıcısında bölüm bitince 8 sn geri sayım, OK ile hemen geç, başka tuş iptal; kumandada ⏭.*
- [x] 🟡 **Telefonla eşleştirme (QR).** TV'de QR kod; telefonla okutunca TMDB anahtarı,
  listeler ve geçmiş TV'ye aktarılır. TV klavyesiyle uzun anahtar yazmak pratikte imkânsız.
  Mevcut "Cihazlar arası taşı" (`transfer.rs`, `TransferDialog.tsx`) altyapısı kullanılır.
  *Yapıldı:* `TransferDialog.tsx` içinde sıfır bağımlılıklı satır içi SVG QR kod oluşturucu yerel ağ aktarım adresini gösterir.
- [x] 🟡 **Sesli arama.** Android TV kumandasındaki mikrofonla arama (Android
  `SpeechRecognizer` / `RecognizerIntent` için küçük bir Tauri eklentisi). Ekran klavyesiyle
  harf harf yazmak TV'deki en yavaş iş.
  *Yapıldı:* `MainActivity.kt` (`VoiceBridge` / `window.OzgurceizleVoice`, `RecognizerIntent.ACTION_RECOGNIZE_SPEECH`, `tr-TR`) ve web tarafında `ozgurceizle:voice` olayıyla arama kutusuna aktarım (`remoteControl.ts`, `App.tsx`).
- [x] 🟢 **TV kartlarında arka plan görseli ve logo.** TV hâlâ dikey afiş kullanıyor;
  masaüstündeki `BackdropCard` TV boyutuna uyarlanır, vitrin odaktaki kartı izlemeye devam eder.
  *Yapıldı:* TV şeritleri ve ızgaraları yatay kart kullanıyor; vitrin odaktaki kartı izliyor.
- [x] **Belirgin odak.** Odaktaki kart büyür ve kalın, açık renkli çerçeve alır; 3 metreden
  hangi kartın seçili olduğu hemen görünmeli.
- [x] **Oynatıcıda kanal/medya tuşları.** Filmde ve dizide ⏭/⏮ ya da Kanal +/− sonraki/önceki
  bölüme geçer (canlı TV'de zaten kanal değiştiriyor).
- [x] 🟢 **Daha az sekme.** Robot ve Listelerim ana sayfada şerit olur; üst sekmeler
  Ana sayfa, Filmler, Diziler, Canlı TV, Ara olarak kalır.
  *Yapıldı:* Listelerim ve Robot sekmeleri kalktı; listeler ve robotun seçkisi ana sayfada şerit.
- [x] **Tek profilde "Kim izliyor?" ekranını atlamak** (ayarla kapatılabilir).

## 5. Canlı TV ve IPTV

Bugün canlı TV yalnızca iptv-org'un herkese açık Türkçe listesini gösteriyor (`live.rs`,
`LiveTv.tsx`); ücretli markalar elenip kanallar bir kez denetleniyor. Hedef: kullanıcının
**kendi IPTV aboneliğini** (sağlayıcısından aldığı M3U adresi ya da Xtream Codes bilgileri)
ekleyebildiği, yayın rehberi olan tam bir IPTV oynatıcısı. Uygulama kanal dağıtmaz; listeyi
kullanıcı getirir. iptv-org listesindeki ücretli marka filtresi aynen kalır.

**Liste ekleme**

- [x] **Kendi M3U listen.** Ayarlarda "IPTV listesi ekle": adres (`http(s)://…m3u`) ya da
  dosya. Birden çok liste, her birine ad; listeler profil başına saklanır. Ayrıştırıcı
  `live.rs` → `parse_m3u` genişletilerek kullanılır (`tvg-id`, `tvg-logo`, `group-title`,
  `tvg-chno`, `catchup` öznitelikleri).
  *Yapıldı (#13).*
- [x] **Xtream Codes girişi.** Sunucu adresi + kullanıcı adı + şifre;
  `player_api.php` ile canlı kanallar, kategoriler, hesap bitiş tarihi ve aynı anda izleme
  sınırı gösterilir. Şifre işletim sisteminin anahtar zincirinde saklanır (`keyring`).
  *Yapıldı (#13); hesap bitiş tarihi ve bağlantı sınırı görünür.*
- [x] 🟡 **Xtream VOD ve diziler.** Abonelikteki film/dizi kütüphanesi ayrı bir kaynak olarak
  Filmler ve Diziler sayfalarına katılır; TMDB eşleştirmesi ve içerik sayfası aynen çalışır.
  *Yapıldı:* "IPTV Arşivi" bölümü (`IptvLibrary.tsx`, `iptv_vod` komutu). Xtream VOD ve dizileri
  kategorileriyle gelir, dizinin bölümleri `get_series_info`'dan alınır. M3U listesindeki film ve dizi
  dosyaları (`/movie/`, `/series/`, `.mkv`, `.mp4`…) kanallardan ayrılır, "S01 E02" ve "1. Sezon 2. Bölüm"
  adlı kayıtlar tek dizide toplanır. Geçmiş, listeler ve kaldığın yerden devam diğer içeriklerdeki gibi çalışır.
- [x] **Liste yenileme:** açılışta ve elle; değişen kanallar korunur, favoriler kaybolmaz
  (`tvg-id`, yoksa ad + grup ile eşleştirme).
  *Yapıldı (#13).*
- [x] 🟢 **TV'de QR ile liste ekleme:** uzun M3U adresi telefondan gönderilir (bkz. 4. bölüm,
  QR eşleştirme).
  *Yapıldı:* `TransferDialog.tsx` yerel ağ QR koduyla aktarım.

**Yayın rehberi (EPG)**

- [x] **XMLTV desteği.** M3U'daki `url-tvg` ya da elle girilen XMLTV adresi (`.xml`,
  `.xml.gz`); Xtream'de `xmltv.php`. Diskte önbellek, günde bir yenileme.
  *Yapıldı (#13); .gz dahil, 24 saat önbellek.*
- [x] **Kanal kartında "şimdi / sonra":** program adı, kalan süre çubuğu.
  *Yapıldı (#13).*
- [x] 🟡 **Rehber ızgarası:** kanallar satırda, saatler sütunda; TV'de kumandayla gezilir,
  programa basınca kanal açılır ya da hatırlatıcı kurulur.
  *Yapıldı:* Canlı TV → "Rehber": yayındaki programa basınca kanal açılır, sonrakine basınca hatırlatıcı kurulur. Arka uç kanal başına yaklaşan altı programı verdiği için önümüzdeki saatleri gösterir; TV düzenine eklenmedi.
- [x] 🟢 **Program hatırlatıcısı:** başlamadan 5 dk önce bildirim.
  *Yapıldı:* kanal kartında "sonra" satırındaki zil; uygulama açıkken 5 dk önce bildirim.
- [x] 🟡 **Geri izleme (catch-up / timeshift):** listesi destekleyen kanallarda geçmiş
  programları açma (`catchup="default|append|shift|flussonic"` ve Xtream `timeshift`).
  *Yapıldı (arka uç):* `iptv.rs` M3U `catchup`/`catchup-source`/`catchup-days` ayrıştırması ve `iptv_catchup_url` Tauri komutu (`default`, `append`, `shift`, `flussonic`, Xtream `timeshift`).

**İzleme**

- [x] **Kanal numarasıyla geçiş:** kumandada rakam tuşları (`tvg-chno` ya da sıra numarası),
  ekranda yazılan numara 2 sn sonra açılır.
  *Yapıldı (#13).*
- [x] **Son kanala dön** (kumandada "Geri"ye uzun bas ya da ayrı tuş) ve kanal geçmişi.
  *Yapıldı (#13): Geri/Backspace ya da "Son kanal" düğmesi; kanal geçmişi listesi yok.*
- [x] 🟢 **Kanal listesi kaplaması:** oynatıcıdan çıkmadan sol tarafta grup + kanal listesi;
  OK ile geçiş.
  *Yapıldı:* oynatıcıdaki "Kanallar" düğmesi: gruplar, şimdi / sonra; kanal değişince açık kalır.
- [x] **Favori kanallar ve kendi sıralaman;** gizlenen gruplar/kanallar (ör. yabancı dil).
  *Favoriler ve grup gizleme yapıldı (#13); kendi sıralama yok.*
- [x] **Kanal arama** ve gruba göre filtre (Haber, Spor, Çocuk…), çok listeli kullanımda
  liste seçici.
  *Yapıldı (#13); arama ü/u, ç/c farkını yok sayar.*
  *Yapıldı:* masaüstü sayfasında arama, grup ve liste filtresi; TV düzeninde arama. TV düzeninde grup filtresi yok (gruplar satır olarak görünür).
- [x] 🟡 **Akış ayarları:** kanal başına User-Agent / Referer (`#EXTVLCOPT` satırları),
  arabellek süresi, yayın donunca otomatik yeniden bağlanma.
  *Yapıldı:* kanal başına Referer ve User-Agent (`#EXTVLCOPT:http-user-agent`, `proxy_stream_url_with_ua` / `ua=`) vekile iletilir; canlı yayın kopunca oynatıcı kendiliğinden yeniden bağlanır (en çok 6 kez). Arabellek süresi ayarı henüz yok.
- [x] 🟡 **Çoklu ekran:** 2 ya da 4 kanalı aynı anda izleme (masaüstü), sesi seçili
  pencereden.
  *Yapıldı:* Canlı TV → "Çoklu ekran": 2 ya da 4 kanal, ses tıklanan pencereden.
- [x] 🔴 **Kayıt:** izlenen programı ya da rehberden seçilen programı diske kaydetme
  (yalnızca kullanıcının kendi aboneliğinde; HLS segmentleri birleştirilir).
  *Yapıldı:* `src-tauri/src/download.rs` (`iptv_record_start` / `iptv_record_stop`, `recordings/*.ts` canlı HLS kaydı) ve `Player.tsx` "Kaydet" / "Kaydı durdur" düğmesi.

**Güvenilirlik**

- [x] 🟢 **Kanal denetimini listeye uygulamak:** şu an yalnızca iptv-org listesi denetleniyor
  (`CHECK_TIMEOUT`, `CHECK_CONCURRENCY`); kullanıcı listesinde çalışmayan kanallar
  "Yayın yok" olarak işaretlenir ama gizlenmez.
  *Yapıldı (arka uç):* `iptv_check_channels` Tauri komutu (`iptv.rs`, `lib.rs`) sınırlı eşzamanlılık (16) ve 5 sn zaman aşımı ile kullanıcı listelerindeki kanalları denetler.
- [x] 🟢 **Yedek adres:** aynı `tvg-id`'li kanal birden çok listede varsa açılmayan adreste
  sıradakine geçilir.
  *Yapıldı:* aynı `tvg-id` ya da ada sahip kanal başka listede varsa oynatıcı açılmayan adresten ona geçer.

## 6. Uygulama özellikleri

- [x] İzleme geçmişi, listeler, rastgele mod, panik tuşu, canlı TV (topluluk katkıları, PR #1–#3).
- [x] Dizi takibi, arama filtreleri, uyku zamanlayıcısı, istatistikler, telefonda kalite sınırı (PR #4–#5).
- [x] 🟢 Listeleri ve izleme geçmişini cihazlar arasında aktarma: aynı Wi-Fi'da kodla (PR #5).
  Dosyaya dışa/içe aktarma henüz yok.
- [x] Dizide "sonraki bölüm" otomatik geçişi (native Android oynatıcıda da; TV için bkz. 4. bölüm).
- [x] Android oynatıcıda kaynak değiştirme menüsü. *Yapıldı:* sağ üstte "Kaynak" (kumandada Menü), aynı saniyeden devam.
- [x] Ayarlar ekranı: varsayılan dil (dublaj/altyazı), altyazı boyutu, kapatılacak kaynaklar. *Yapıldı:* Ayarlar penceresi (tema, dublaj/altyazı, gizli siteler, bildirim, ses dengeleme); altyazı boyutu oynatıcıda.
- [x] Chromecast ile televizyona gönderme; Chromecast'siz TV'ler için tarayıcıdan açılan TV sayfası. DLNA yok.
- [x] 🟢 İngilizce arayüz çevirisi.
  *Yapıldı:* `web/src/i18n.ts` (`useT`), `settings.ts` dil ayarı (`tr` / `en`) ve Ayarlar penceresinde Türkçe / English seçici.

**İzleme**

- [x] **"Girişi atla" / "Özeti atla".** Dizi başına jenerik başlangıç-bitiş süresi; ilk
  bölümde kullanıcı işaretler, sonraki bölümlerde düğme çıkar. İleride aynı dizinin bölümleri
  arasında ses parmak izi karşılaştırmasıyla otomatik bulma.
  *Yapıldı:* Elle işaretleme ve ses parmak iziyle otomatik bulma (`introDetect.ts`): iki bölüm izlenince
  ortak giriş öğrenilir, sonraki bölümlerde duyulduğu anda "Girişi atla" çıkar. Android/TV yerel
  oynatıcısında henüz yok (ExoPlayer ses verisini web tarafına vermiyor).
- [x] **Jenerikte sıradaki bölüm kartı.** Bitime 30 sn kala köşede "Sıradaki: 2x04" kartı
  (TMDB bölüm görseli ve adıyla).
  *Yapıldı:* Bitime 30 sn kala sağ altta TMDB bölüm görseli (16:9) ve adıyla "Sıradaki: 2x04" kartı (`Player.tsx`).
- [x] **Altyazı görünümü:** yazı tipi, boyut, arka plan kutusu, kenar gölgesi; profil başına saklanır.
- [x] **Dışarıdan altyazı:** dosyadan `.srt`/`.vtt` yükleme ve OpenSubtitles araması
  (TMDB/IMDb kimliğiyle; Türkçe öncelikli).
  *Yapıldı:* Dosyadan .srt/.vtt yükleme yapıldı; OpenSubtitles araması yok (API anahtarı gerekir).
- [x] **Dil tercihi hatırlama:** bir dizide dublaj ya da altyazı seçildiyse sonraki bölümlerde
  aynı seçenek otomatik açılır.
- [x] **Uyku zamanlayıcısı ekranı:** "bu bölüm bitince dur", 15/30/60 dk (oynatıcıda
  `sleep.ts` var, ayar menüsüne ve TV'ye taşınmalı).
  *Yapıldı:* Web oynatıcıda var ("bu bölüm bitince dur" dahil); TV düzeninde ayrı ekran yok.
- [x] **Ses normalleştirme:** reklam/kaynak arasında ses seviyesi sıçramalarını yumuşatan
  Web Audio kompresörü (aç/kapat).
  *Yapıldı:* Ayarlardan açılır (web oynatıcı, sıkıştırıcı).

**Keşif ve kişiselleştirme**

- [x] **İzleme geçmişinden öneri.** İzlenenlerin TMDB türleri, oyuncuları ve
  `recommendations` sonuçları ağırlıklandırılarak "Sana özel" şeridi.
  *Yapıldı:* "Sana özel" şeridi; türler/oyuncular sitelerin sayfalarından (TMDB gerekmez).
- [x] **Beğendim / beğenmedim.** İçerik sayfasında iki düğme; öneri ve robot seçkisi bunu
  hesaba katar, beğenilmeyenler şeritlerden düşer.
- [x] **"İzlendi olarak işaretle"** (içerik, sezon ya da bölüm) ve geçmişten tek tek silme.
- [x] 🟡 **Yayın takvimi.** Takip edilen dizilerin önümüzdeki bölümleri haftalık takvimde
  (TMDB `next_episode_to_air` ve sezon yayın tarihleri).
  *Yapıldı:* Ayarlar menüsü → "Yayın takvimi": takip edilen dizilerin sıradaki bölümleri günlere göre.
- [x] **Masaüstü bildirimi:** takip edilen diziye yeni bölüm gelince sistem bildirimi
  (`tauri-plugin-notification`); şu an yalnızca uygulama içi bildirim var.
- [x] **Arama iyileştirmeleri:** son aramalar, yazarken öneri (TMDB `search/multi`),
  Türkçe karakter ve yazım hatası toleransı ("kurulus osman").
  *Yapıldı:* Son aramalar yapıldı; yazarken TMDB önerisi yok.
- [x] 🟢 **Gelişmiş filtreler:** tür, ülke, dil, süre aralığı, "dublajlı" (kaynak dil bilgisi
  geldikçe), sıralama (puan, yıl, eklenme).
  *Yapıldı:* süre filtresi, "En eskiler" sıralaması ve TMDB `original_language` verisiyle özgün dil filtresi (`App.tsx`); ülke ve "dublajlı" kaynak verisi olmadığı için yok.
- [x] 🟢 **"Bugün ne izlesem?" sihirbazı:** ruh hali, süre ve kiminle izlendiği sorulur, robot
  3 öneri çıkarır.
  *Yapıldı:* ruh hali, süre ve kiminle izlendiğine göre üç öneri; "Başka öneriler".

**Profil ve aile**

- [x] 🟡 **Çocuk profili / ebeveyn denetimi.** Profil başına yaş sınırı (TMDB `certification`),
  sınırı aşan içerik gizlenir; profiller arası geçişte isteğe bağlı PIN.
  *Yapıldı:* profil başına yaş sınırı (TMDB yaş işareti, bilinmeyende tür), profile girişte PIN, profilleri yönetmek için ebeveyn PIN'i.
- [x] 🟢 **Profil başına ayarlar:** dil, altyazı görünümü, kalite sınırı, otomatik oynatma.
  *Yapıldı:* dublaj / altyazı tercihi, bildirim, ses dengeleme, altyazı görünümü, kalite sınırı ve oynatma hızı profil başına. Ses / görüntü ayarları (gece modu, denge, parlaklık…) cihaz geneli.
- [x] 🟡 **Trakt entegrasyonu:** izleme geçmişini ve listeleri içe aktarma, izlenenleri
  otomatik işaretleme (scrobble).
  *Yapıldı:* `web/src/trakt.ts` (OAuth Device Code akışı, geçmiş/izleme listesi içe aktarma, scrobble yardımcıları) ve `SettingsDialog.tsx` Trakt bölümü.
- [x] 🟢 **Letterboxd / IMDb CSV içe aktarma** (izleme listesi ve puanlar).
  *Yapıldı:* Ayarlar menüsü → "Letterboxd / IMDb içe aktar".

**Birlikte izleme ve cihazlar**

- [x] 🔴 **Birlikte izle.** Aynı içeriği iki cihazda eşzamanlı oynatma (oynat/durdur/sar
  senkronu, küçük sohbet). Yerel ağda `transfer.rs` altyapısı, uzaktan bir aktarma sunucusu gerekir.
  *Yapıldı (yerel ağ):* `src-tauri/src/remote.rs` (`/party` oynat/duraklat/zaman eşitleme + sohbet) ve `DiscoveryDialogs.tsx` yerel ağ Birlikte İzle penceresi; uzaktan aktarma sunucusu yok.
  *Yapıldı (internet, sunucusuz, 03.12.2026):* `web/src/party/` — WebRTC DataChannel ile cihazdan
  cihaza, uçtan uca şifreli (DTLS). Sinyal sunucusu yok: bağlantı bilgisi sıkıştırılmış "davet" ve
  "yanıt" kodlarıyla (≈600 karakter) elle paylaşılır; STUN yalnızca adres öğrenmek için. Açılan
  içerik karşı tarafta da açılır, oynat/durdur/sar ve 4 sn'lik konum eşitlemesi (gecikme telafili),
  sohbet. İki sekmeyle doğrulandı (gecikme ~1–40 ms, iki taraf arası fark ~0,1 sn).
  Kalan: Android/TV yerli oynatıcısında senkron yok; çok kısıtlı NAT'larda (simetrik NAT, bazı
  mobil operatörler) doğrudan bağlantı kurulamayabilir — TURN sunucusu gerektirir.
- [x] 🟡 **Telefonu kumanda olarak kullanmak:** aynı ağdaki TV/masaüstü uygulamasını
  telefondan yönetme (arama yazma, oynat/durdur, ses).
  *Yapıldı:* `src-tauri/src/remote.rs` (6 haneli PIN korumalı yerel ağ web kumandası, `remote-command` olayı), `remoteControl.ts`, `Player.tsx` ve `App.tsx`.
- [x] 🟢 **Kaldığı yeri cihazlar arasında eşitleme** (şu an elle "Cihazlar arası taşı" ile).
  *Yapıldı (yerel ağ):* `src-tauri/src/remote.rs` (`GET/POST /sync` PIN korumalı JSON eşitleme ucu).

**Erişilebilirlik ve görünüm**

- [x] **Açık tema** ve sistem temasını izleme (Astryx teması zaten açık modu destekliyor).
- [x] **Klavye kısayolları ekranı** (`?` tuşu): oynatıcı ve gezinme kısayollarının listesi.
- [x] 🟢 **Ekran okuyucu kontrolü:** kartlar, oynatıcı denetimleri ve içerik sayfası için
  etiket ve odak sırası denetimi.
  *Yapıldı:* `App.tsx` ve `DetailPage.tsx` etkileşimli düğmeleri ve kartları için açıklayıcı `aria-label`, `aria-current="page"` ve `aria-pressed` etiketleri eklendi.
- [x] 🟢 **Yoğunluk ayarı:** küçük ekranlar için sıkı, TV için geniş kart ızgarası.
  *Yapıldı:* Ayarlar → Kart boyutu (sıkı / normal / geniş); TV düzenine uygulanmadı.

**Güvenilirlik**

- [x] **Kaynak sağlık puanı.** Her kaynağın son 7 gündeki açılma oranı tutulur; kaynak
  seçici ve otomatik oynatma en sağlıklı kaynakla başlar.
- [x] **"Bu kaynak çalışmıyor" bildirimi:** oynatıcıdan tek tuşla, hangi site/sunucu
  olduğu otomatik doldurulmuş GitHub Issue taslağı.
  *Yapıldı:* Puana işlenir, metin panoya kopyalanır (GitHub Issues için).
- [x] **Çevrimdışı durum ekranı:** internet yokken son katalog önbellekten gösterilir,
  oynatma denemesi açık bir mesajla engellenir.

## 7. Test ve altyapı

- [x] 🟢 `massprobe` testini haftada bir GitHub Actions'ta çalıştırıp sonucu Issue olarak açmak;
  bir site bozulunca hemen fark edilir. *Çözüldü (#6):* `.github/workflows/probe.yml`.
- [x] 🟢 Sağlayıcı ayrıştırıcıları için kayıtlı HTML örnekleriyle birim testleri
  (`parse_cards`, `parse_details` gibi saf fonksiyonlar). *Yapıldı (#14):* `tests/fixtures`.
- [x] `cargo clippy -D warnings` ve `cargo fmt --check` adımlarını CI'a eklemek.

## 8. Yeni fikirler

Henüz kimsenin başlamadığı işler. Başlamadan önce bir Issue açıp "ben alıyorum" yazman yeterli.

**Öncelikli**

- [x] 🟢 **Discord'da "şu an izliyor" durumu.** Discord Rich Presence ile profilde
  "Özgürce İzle'de *Clayface* izliyor · 1:12:30 kaldı", dizide sezon/bölüm, afiş görseli ve
  "Özgürce İzle'yi indir" düğmesi. Ayarlardan aç/kapat (varsayılan kapalı); panik tuşuna
  basılınca ya da gizli modda hemen temizlenir.
  *Yapıldı:* sıfır bağımlılıklı yerel Discord IPC (`src-tauri/src/discord.rs`), "Özgürce İzle'yi indir" düğmesi, Ayarlar'dan aç/kapat, süre bilgisi, gizli mod ve panik tuşunda (`lib.rs` ve `panic.ts`) anında temizleme.
- [x] 🟢 **Geliştirici bölümü.** Ayarlar'a "Hakkında / Geliştirici" kısmı. En üstte uygulamayı
  geliştiren **delphierohikmet** ve web sitesi [zers.dev](https://zers.dev); hemen altında
  **katkıda bulunanların isimleri** (GitHub kullanıcı adı ve profil resmiyle, katkı sayısına göre
  sıralı; GitHub `contributors` API'sinden, internet yoksa son kayıtlı liste). En altta GitHub
  deposu bağlantısı ve sürüm numarası.

**Ses**

- [x] **Ses yükseltici.** Kaynağın sesi kısıksa %100'ün üstüne çıkarma (%300'e kadar).
  Web oynatıcıda Web Audio `GainNode` + kırpılmayı önleyen sınırlayıcı (`DynamicsCompressor`);
  Android/TV'de ExoPlayer için `LoudnessEnhancer`. Seviye içerik başına hatırlanır.
  *Yapıldı: %100–300, ↑ ile ya da "Ses ve görüntü" menüsünden.*
- [x] **Diyalog netleştirme / gece modu.** Konuşma frekanslarını öne çıkaran EQ ve
  patlama seslerini bastıran dinamik aralık daraltma; geceleri komşuyu uyandırmadan izlemek için.
  *Yapıldı.*
- [x] 🟢 **Ses gecikmesi ayarı.** Bluetooth kulaklıkta ses görüntüden geride kalır; ±ms
  kaydırma ve cihaz başına hatırlama.
  *Yapıldı:* `HlsPlayer.tsx` ve `PlayerSettings.tsx` `-500 ms .. +500 ms` aralığı (pozitifte Web Audio `DelayNode`, negatifte mikro-sarma itmesi ve Bluetooth ipucu).
- [x] **Stereo ↔ mono ve sol/sağ denge** (tek kulaklıkla izleyenler, işitme farkı olanlar).
  *Yapıldı: mono ve 5 kademeli denge.*

**Oynatıcı**

- [x] **Ekran görüntüsü:** o anki kareyi panoya ya da dosyaya kaydetme (altyazılı/altyazısız).
  *Yapıldı: S tuşu; panoya ya da PNG, altyazılı/altyazısız.*
- [x] **Kare kare ilerleme** (`,` / `.`) ve **A-B tekrar** (bir sahneyi döngüye alma).
  *Yapıldı: , / . kare kare (24 fps varsayılır), B ile A-B tekrar; hız < / >.*
- [x] **Görüntü ayarları:** parlaklık, kontrast, doygunluk; karanlık filmler için tek tuşla
  "aydınlat". Web'de CSS filtresi, Android'de shader.
  *Yapıldı: parlaklık, kontrast, doygunluk, "Karanlık sahne".*
- [x] **Oynatma hızını hatırlama** (profil başına; belgeselde 1.25×, dizide 1× gibi).
  *Yapıldı: profil ve içerik türü (film/dizi/canlı) başına.*
- [x] 🟡 **Android / TV'de resim içinde resim (PiP).** `PlayerActivity` için PiP modu;
  telefonda başka uygulamaya geçince video küçük pencerede sürsün.
  *Yapıldı:* `AndroidManifest.xml` (`supportsPictureInPicture="true"`) ve `PlayerActivity.kt` (`PictureInPictureParams`, oynat/duraklat eylemi).
- [x] 🟡 **Medya tuşları ve sistem kontrolleri.** Windows/macOS medya paneli ve klavyedeki
  oynat/durdur tuşları (`navigator.mediaSession`): kapak, başlık, ileri/geri.
- [x] 🔴 **Görüntü keskinleştirme / büyütme.** Düşük çözünürlüklü kaynaklar için WebGL ile
  hafif upscale (FSR benzeri); güçsüz cihazlarda kapalı.
  *Yapıldı:* `web/src/player/upscaler.ts` WebGL2/WebGL1 FSR-benzeri RCAS keskinleştirme katmanı ve `PlayerSettings.tsx` "FSR Keskinleştirme (WebGL)" anahtarı (varsayılan kapalı).

**Oynatıcı arayüzü (Netflix tarzı)**

- [x] 🟢 **Yeni ikonlar.** ±10 sn sarma ikonları tek parça dairesel ok + "10"; diğer denetim ikonları
  kalın (bold) ağırlıkta.
- [x] 🟢 **Zaman çizelgesinde önizleme.** Fareyle üstüne gelince o saniyenin küçük resmi (gizli
  ikinci `<video>` ile kare yakalama; birkaç yüz kare önbellekte). TV'de sararken de görünür.
  *Yapıldı:* gizli ikinci video, en düşük kalite, kareler önbellekte. TV'de yok.
- [x] **Duraklatınca bilgi ekranı.** Birkaç saniye sonra video soluklaşır; başlık, sezon/bölüm adı
  ve kısa açıklama görünür (TMDB). Herhangi bir tuşla kaybolur.
  *Yapıldı (5 sn sonra).*
- [x] 🟢 **Yükleme ekranı:** boş siyah yerine içeriğin TMDB arka planı ve logosu, altında
  "Kaynak hazırlanıyor… (DiziBOX)" ve ilerleme.
  *Yapıldı:* oynatıcı açılırken arka plan, logo ve "Kaynak hazırlanıyor… (kaynak)". Oynatıcı açılmadan önceki kaynak arama aşaması eski haliyle.
- [x] 🟢 **Zaman çizelgesinde bölüm işaretleri:** giriş jeneriği, son jenerik ve kaldığın yer
  çizgi üstünde renkli işaret.
  *Yapıldı:* giriş, son jenerik (son 30 sn), kalınan yer ve A-B noktaları.
- [x] **Otomatik sonraki bölüm geri sayımı:** jenerikte 10 sn geri sayım ve "İptal"; 3 bölüm üst
  üste izlenince "Hâlâ izliyor musun?" sorusu (boşa veri harcamasın).
  *Yapıldı: 10 sn geri sayım ve İptal; 3 bölümden sonra "Hâlâ izliyor musun?".*
- [x] **Tek panelde "Ses ve altyazılar":** dublaj/altyazı seçenekleri yan yana iki sütun
  (şu an ayrı menüler).
  *Yapıldı.*
- [x] 🟡 **Oynatıcı içinde bölümler paneli:** sağdan açılan sezon seçici ve görselli bölüm listesi;
  oynatma durmadan bölüm seçme.
  *Yapıldı:* sezon sekmeleri ve TMDB görselli liste; seçince yeni bölüm yüklenir.
- [x] **Biriken sarma göstergesi:** art arda basınca "+30 sn" gibi toplam gösterilir;
  çift dokunmada da aynı.
  *Yapıldı.*
- [x] 🟢 **Altyazı konumu:** denetimler açıkken altyazı yukarı kayar, üst üste binmez; elle
  yukarı/aşağı taşıma.
  *Yapıldı:* altı hazır konum (En alt … Ekranın üstü). Sürükleyerek serbest taşıma yok.
- [x] 🟡 **Android / TV oynatıcısında aynı tasarım.** ExoPlayer'ın varsayılan denetimleri yerine
  özel düzen (`exo_player_control_view.xml`): aynı ikonlar, ortada büyük oynat ve ±10, kumandayla
  uzun basınca hızlanan sarma.
  *Yapıldı:* `exo_player_control_view.xml` özel koyu oynatıcı düzeni (ortada büyük oynat ve ±10 sn, DPAD odak halkaları) ve `PlayerActivity.kt` uzun basınca hızlanan sarma (`10s → 20s → 30s → 60s`).
- [x] **Kısayol ipuçları:** ilk açılışta köşede kısa ipucu ("Boşluk: oynat · ←/→: 10 sn · F: tam ekran").
  *Yapıldı: ilk açılışta bir kez.*

**İndirme ve çevrimdışı**

- [x] 🔴 **İndirip çevrimdışı izleme.** HLS parçalarını indirip tek dosyada birleştirme,
  altyazıyla birlikte; telefonda depolama sınırı ve "izlenince sil" seçeneği.
  *Yapıldı:* `src-tauri/src/download.rs` (HLS `.ts` birleştirme / MP4 + `.vtt` altyazı, `maxMb` depolama sınırı, `deleteAfterWatch`), `Player.tsx` "İndir" düğmesi ve `DiscoveryDialogs.tsx` "İndirilenler" penceresi.
  *Sağlamlaştırıldı (02.12.2026):* indirmeden önce kalite, ses (dublaj/orijinal) ve altyazı seçimi
  (`DownloadChoiceDialog.tsx`, `hlsdl.rs`); AES-128 şifreli yayınlar çözülüyor; parçalar 4'erli,
  5 denemeli; doğrudan MP4'te kopan bağlantı kaldığı yerden (Range) sürüyor. Bitince TS → MP4
  dönüştürme (`remux.rs`, yeniden kodlama yok; seçilen sesler ayrı ses parçası). "İndirilenler"de
  **Oynat**: dosya yerel vekilden (Range destekli, yalnızca kayıtlı dosyalar) uygulamanın kendi
  oynatıcısında, internetsiz açılır. Kalan: HEVC (H.265) yayınlar MP4'e çevrilemiyor, `.ts` kalıyor.

**Keşif**

- [x] 🟢 **Seriler / koleksiyonlar.** Marvel, Harry Potter, Yüzüklerin Efendisi gibi serileri
  doğru izleme sırasıyla gösteren sayfa (TMDB `collection`).
  *Yapıldı:* içerik sayfasındaki seri şeridi (bkz. 3. bölüm).
- [x] 🟢 **Hazır listeler:** IMDb Top 250, Türk sineması klasikleri, ödüllü filmler, kısa filmler
  (90 dk altı).
  *Yapıldı:* Başyapıtlar (IMDb 8+), Klasikler, Türk sineması ve dizileri, Kısa filmler ve "Ödüllü & Başyapıtlar" şeritleri (`Discover.tsx`).
- [x] 🟢 **Oyuncu / yönetmen takibi:** takip edilen kişinin yeni filmi ya da dizisi kaynaklara
  düşünce bildirim.
  *Yapıldı:* oyuncu sayfasında "Takip et"; yeni yapımı kataloğa düşünce bildirim.
- [x] **Rastgele mod filtreleri:** tür, yıl aralığı, süre ve "izlemediklerim".
  *Yapıldı: tür, yerli/yabancı, yıl, Türkçe dublaj, izlemediklerim.*

**Kullanım kolaylığı**

- [x] 🟡 **"Birlikte izle" düğmesi.** İçerik sayfasından tek tıkla
  [birlikteizlee.com](https://birlikteizlee.com/) odası açıp bağlantıyı paylaşma.
  *Yapıldı:* `DetailPage.tsx` eylem çubuğunda `birlikteizlee.com/?q=…` açan "Birlikte izle" düğmesi.
- [x] 🟢 **Çocuk profili için günlük süre sınırı** (dakika) ve yatma saati.
  *Yapıldı:* profil düzenleme ekranında; dolunca oynatma durur.
- [x] 🟢 **Uygulama içinde "Yenilikler" penceresi:** güncellemeden sonra ilk açılışta sürüm notları.
  *Yapıldı:* sürüm değişince ilk açılışta o sürümün notları.
- [x] 🟢 **Mini oynatıcı ayarları:** her zaman üstte, boyut ve köşe konumunu hatırlama.
  *Yapıldı:* `web/src/player/miniPlayer.ts` ve `Player.tsx` ("Mini oynatıcı" düğmesi: masaüstünde `setAlwaysOnTop`, `localStorage`'da boyut/köşe hatırlama ve kapatınca eski pencereyi geri yükleme).

**Dağıtım ve altyapı**

- [x] 🟢 **Hata günlüğü:** çökme ve oynatma hatalarını cihazda dosyaya yazma; "Sorun bildir"
  ile tek dosya halinde paylaşma (kişisel veri olmadan).
  *Yapıldı:* yakalanmamış hatalar ve oynatma hataları; "Sorun bildir → Hata günlüğünü kaydet" ile İndirilenler'e tek dosya.
- [x] 🟡 **Paket yöneticileri:** Windows için `winget`, Linux için Flatpak, macOS için Homebrew cask.
  *Yapıldı:* `packaging/winget/zersjs.OzgurceIzle.yaml`, `packaging/flatpak/com.ozgurceizle.app.yml`, `packaging/homebrew/ozgurceizle.rb`.
- [x] 🟢 **Uygulama boyutu:** büyük JS paketlerini bölme (`TransferDialog` ~700 KB, ana paket ~1,3 MB),
  kullanılmayan avatar stillerini ayıklama.
  *Yapıldı:* kütüphaneler ayrı parçalarda; oynatıcı ve canlı TV gerektiğinde yükleniyor; avatar kütüphanesi (~590 KB) artık açılışta yüklenmiyor, üretilen profil resimleri cihazda saklanıyor.
- [x] Hafif arayüz (v1.12.0): kaydırmada donma giderildi (içerik bilgisi toplu yayın), ekran dışı raflar çizilmiyor, blur ve kart logoları kaldırıldı, TV'de imleç akıcı.
