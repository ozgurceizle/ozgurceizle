# Özgürce İzle marka kimliği

![Yatay logo](logo/lockup-horizontal-on-dark-1200.png)

## Fikir

Yeşil sinema biletinin gözleri, duraklatma simgesini oluşturan iki çizgidir.
Ana işaret tek renklidir. Açılış ve yükleme animasyonları yalnız simgeyi kullanır.

## Logo dosyaları

| Dosya | Ne zaman |
| --- | --- |
| `logo/mark.svg` (+ 256…2048 PNG) | Tek başına işaret: ikon, avatar, favicon. Arka planı yok. |
| `logo/mark-white.svg`, `logo/mark-black.svg` | Tek renk baskı, fotoğraf üstü, filigran |
| `logo/lockup-horizontal-on-dark.svg` | Varsayılan logo: koyu zeminde (uygulama, site, TV) |
| `logo/lockup-horizontal-on-light.svg` | Açık zeminde yatay logo |
| `logo/lockup-stacked-on-dark.svg` / `-on-light.svg` | Kare/dikey alanlar: afiş, açılış, sosyal medya |
| `logo/lockup-horizontal-white.svg` / `-black.svg` | Tek renk yatay logo |
| `logo/wordmark-white.svg` / `-black.svg` | Yalnız yazı (işaret yanında zaten varsa) |

Bütün yazılar path'e çevrilmiştir; font kurulu olmasa da her yerde aynı görünür.

### Kullanım kuralları

- İşaretin çevresinde en az **işaret yüksekliğinin %25'i** kadar boşluk bırak.
- En küçük boyut: işaret tek başına **16 px**, yatay logo **96 px** genişlik.
- Sabit simgeye gölge veya parlama ekleme. Açık zeminde siyah sürümü tercih et.
- Fotoğraf ya da karışık zemin üstünde tek renk (`mark-white`) sürümü kullan.
- Yazı ile işaret arasındaki oranı değiştirme; yeni boyut gerekiyorsa üreticiyi çalıştır.

## Renkler

![Renk paleti](palette.png)

| Ad | Hex | Kullanım |
| --- | --- | --- |
| Orman | `#246238` | Koyu yeşil zemin vurgusu |
| Bilet | `#A3F635` | Ana simge ve seçili eylemler |
| Filiz | `#D0FF80` | Açık yeşil vurgu |
| Siyah | `#000000` | Koyu zemin: açılış ekranı, TV, ikon zemini, uygulama |
| Kar | `#F5F5F5` | Koyu zeminde yazı |
| Sis | `#9A9A9A` | İkincil yazı, slogan |

## Yazı tipi

**Host Grotesk** (SIL Open Font License, `@fontsource-variable/host-grotesk`). Hem logo yazısı
hem uygulamanın bütün temaları bu yazı tipini kullanır. Logo yazısı Host Grotesk **Bold (700)**,
harf aralığı %-2. Başlıklar 600–700, metin 400–500.

## Görünümler (temalar)

Ayarlar → Görünüm'de uygulamanın kendi 31 görünümü var (hepsi Host Grotesk). Her biri bir
renk ile bir **arayüz karakterini** birleştirir; karakter panelleri, düğmeleri, başlıkları,
köşeleri ve boşlukları değiştirir:

| Karakter | Nasıl |
| --- | --- |
| marka | büyük köşe, gölgeli paneller, iri ve sıkı başlıklar |
| sinematik | küçük köşe, düz paneller, büyük harf düğmeler, çok kalın başlıklar |
| cam | yuvarlak köşe, saydam (cam) paneller, yumuşak düğmeler |
| çizgi | çizgili paneller, çerçeve düğmeler, dergi tipografisi |
| yumuşak | hap köşeler, gölgeli paneller, yumuşak düğmeler, geniş aralık |
| sıkı | küçük köşe, çizgili paneller, sıkışık aralık, küçük yazı |
| dergi | düz paneller, ince ve sıkı başlıklar, geniş aralık |
| retro | köşesiz, çizgili paneller, büyük harf düğmeler, aralıklı kalın başlıklar |
| ferah | büyük köşe, çok geniş aralık, büyük yazı |

Liste ve karakterler `scripts/themes/themes.mjs` içinde; `node scripts/themes/build.mjs` üretir.
Varsayılan "Özgürce" (yeşil ve siyah) uygulamayla gelir, ötekiler seçilince indirilir.

## Ses tonu

Sade, samimi, Türkçe. Slogan: **"Reklamsız. Açık kaynak. Her ekranda."**

## Uygulama ikonları

| Dosya | Nerede |
| --- | --- |
| `app-icon/icon-transparent-1024.png` | Masaüstü (Windows, macOS, Linux) ikonlarının kaynağı, arka planı yok |
| `app-icon/icon-dark-rounded.svg/.png` | Mağaza, web sitesi, sunum: koyu yuvarlatılmış kare |
| `app-icon/play-store-512.png` | Google Play ikonu (Play köşeleri kendisi yuvarlar) |
| `app-icon/android-adaptive-foreground-432.png` | Android adaptive ikon ön katmanı (güvenli alanda) |

Android başlatıcı ikonları (`mipmap-*`) ve adaptive arka plan rengi doğrudan
`src-tauri/gen/android/.../res` içine yazılır.

## TV paketi

| Dosya | Nerede |
| --- | --- |
| `tv/tv-banner-320x180.png` | Android TV başlatıcı afişi (`drawable-xhdpi/tv_banner.png`) |
| `tv/tv-banner-1280x720.png`, `tv/tv-banner.svg` | Yüksek çözünürlük afiş |
| `tv/tv-backdrop-1920x1080.png` | TV ana ekran / mağaza arka planı |

![TV afişi](tv/tv-banner-1280x720.png)

## Sosyal medya

- `social/og-1200x630.png`: bağlantı önizlemesi (Open Graph)
- `social/github-social-1280x640.png`: GitHub depo önizlemesi
- `social/square-1080.png`: profil fotoğrafı

## Açılış animasyonu

![Bilet](splash/ticket.gif)

Bilet yerine oturur, gözleri sırayla açılır ve bir kez göz kırpar. Uygulamada giriş 1,6 saniye sürer.
TV, ekran hazır olduğunda animasyonun sonunu beklemez. Hareket azaltma tercihi açıkken
web uygulamasında sabit simge gösterilir.

| Dosya | Kullanım |
| --- | --- |
| `logo/parts/body.png`, `left.png`, `right.png` | Aynı merkezde üst üste yerleştirilen üç 1024 × 1024 katman |
| `splash/ticket.gif` | Yazısız ve şeffaf 512 × 512 döngü, 60 kare, 2,4 saniye |
| `splash/ticket-loading.gif` | 256 × 256 yükleme döngüsü, 1,2 saniye |
| `splash/ticket-loading.svg` | Astryx Spinner için küçük vektör animasyonu |
| `splash/splash-800x400.gif` | Siyah fonda açılış |
| `splash/splash-1920x1080.mp4` | Tanıtım videosu |

Web açılışı `web/index.html` içinde satır içi SVG ve CSS kullanır. Android oynatıcının
bekleme göstergesi aynı yükleme döngüsünden üretilen 24 küçük kareyi kullanır.

## Yeniden üretme

Bütün dosyalar tek kaynaktan üretilir; elle düzenleme yerine kaynağı değiştirip çalıştır:

```powershell
node scripts/brand/build.mjs
```

- `source/mark-path.txt`: işaretin çizimi
- `source/text.json`: logo yazısı ve sloganın Host Grotesk path'leri; yazıyı değiştirmek için
  `scripts/brand/extract-text.py` içindeki metni düzenleyip `python scripts/brand/extract-text.py`
  çalıştır (`pip install fonttools brotli` gerekir).
- GIF/MP4 için PATH'te `ffmpeg` olmalı.
- Masaüstü ikonları: `npx tauri icon brand/app-icon/icon-transparent-1024.png -o <geçici klasör>`
  ile üretip yalnız masaüstü dosyalarını `src-tauri/icons/` içine kopyala (Android ikonlarını
  üretici yazar; `tauri icon`'un Android çıktısını kullanma).
