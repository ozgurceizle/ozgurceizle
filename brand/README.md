# Özgürce İzle marka kimliği

![Yatay logo](logo/lockup-horizontal-on-dark-1200.png)

## Fikir

İşaret, bir **oynat üçgeni** ile yukarı açılan bir **kanadın** birleşimi. Üçgenin üst kenarı
kanada dönüşüyor: "izle" ile "özgürce" tek bir şekilde. Kanat reklamsız ve açık kaynak
olmanın verdiği serbestliği anlatıyor; üçgen her ekranda tanınan oynat düğmesi.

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
- Gradyanı döndürme, renklerini değiştirme, işareti esnetme, gölge ya da parlama ekleme.
- Fotoğraf ya da karışık zemin üstünde tek renk (`mark-white`) sürümü kullan.
- Yazı ile işaret arasındaki oranı değiştirme; yeni boyut gerekiyorsa üreticiyi çalıştır.

## Renkler

![Renk paleti](palette.png)

| Ad | Hex | Kullanım |
| --- | --- | --- |
| Bordo | `#7A0008` | Gradyanın başı (sol alt) |
| Kırmızı | `#E50914` | Ana marka rengi, vurgu, düğmeler |
| Kor | `#FF3B44` | Gradyanın sonu (kanat ucu), küçük vurgular |
| Siyah | `#000000` | Koyu zemin: açılış ekranı, TV, ikon zemini, uygulama |
| Kar | `#F5F5F5` | Koyu zeminde yazı |
| Sis | `#9A9A9A` | İkincil yazı, slogan |

Marka gradyanı: `linear-gradient(45deg, #7A0008 0%, #E50914 36%, #FF3B44 100%)`, sol alttan sağ üste.
Marka kırmızı-siyahtır (v2); uygulamanın varsayılan görünümü "Özgürce" de aynı kırmızıyı kullanır.

## Yazı tipi

**Host Grotesk** (SIL Open Font License, `@fontsource-variable/host-grotesk`). Hem logo yazısı
hem uygulamanın bütün temaları bu yazı tipini kullanır. Logo yazısı Host Grotesk **Bold (700)**,
harf aralığı %-2. Başlıklar 600–700, metin 400–500.

## Görünümler (temalar)

Ayarlar → Görünüm'de uygulamanın kendi 30 görünümü var (hepsi Host Grotesk). Her biri bir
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
Varsayılan "Özgürce" (kırmızı-siyah, v2) uygulamayla gelir, ötekiler seçilince indirilir.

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

![Açılış](splash/splash-800x400.gif)

Uygulama açılırken işaret ortada belirir, sola kayar ve "Özgürce İzle" yazısı harf harf
aşağıdan yükselir (yaklaşık 2,4 sn). Uygulama hâlâ hazır değilse altında ince bir yükleme
çizgisi akar. Profil ekranı ya da vitrinin ilk içerikleri gelince açılış ekranı yumuşakça
kaybolur (`web/src/splash.ts`). Hareket azaltma tercihi açıksa animasyonsuz gösterilir.

- `splash/splash-800x400.gif`: GIF önizleme
- `splash/splash-1920x1080.mp4`: tanıtım videosu için
- Uygulamadaki sürüm `web/index.html` içinde satır içi SVG + CSS (JavaScript yüklenmeden görünür).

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
