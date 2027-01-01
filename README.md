[![Özgürce İzle fragmanı: izlemek için tıkla](docs/fragman.webp)](https://ozgurceizle.github.io/ozgurceizle/fragman.mp4)

**[▶ Fragmanı sesli izle](https://ozgurceizle.github.io/ozgurceizle/fragman.mp4)** (52 sn)

# Özgürce İzle

Açık kaynaklı, reklamsız film ve dizi istemcisi. Windows, macOS, Linux, Android telefon/tablet ve Android TV'de çalışır.
Rust (Tauri v2) ile yazıldı, arayüzü React ve [Astryx](https://astryx.atmeta.com/) ile yapıldı.

[![Release](https://github.com/ozgurceizle/ozgurceizle/actions/workflows/release.yml/badge.svg)](https://github.com/ozgurceizle/ozgurceizle/actions/workflows/release.yml)
[![Site](https://img.shields.io/badge/site-ozgurceizle.github.io%2Fozgurceizle-black)](https://ozgurceizle.github.io/ozgurceizle/)
[![Lisans: MIT](https://img.shields.io/badge/lisans-MIT-lightgrey.svg)](LICENSE)

<img width="1249" height="753" alt="Ekran Resmi 2026-12-01 11 50 02" src="https://github.com/user-attachments/assets/b6c2bf22-67df-4591-9716-dcb62ef4f46c" />

<img width="1280" height="799" alt="Ekran Resmi 2026-12-01 11 50 30" src="https://github.com/user-attachments/assets/ad91c94a-4893-451f-886a-238ea990f7c9" />

<img width="1280" height="832" alt="image" src="https://github.com/user-attachments/assets/c9d3f8dd-f6a2-4147-9147-95188e1c63f7" />


## İndir

Son sürüm [Releases](https://github.com/ozgurceizle/ozgurceizle/releases/latest) sayfasında:

| Platform | Dosya |
| --- | --- |
| Windows | `*_x64-setup.exe` ya da `*_x64_en-US.msi` |
| macOS (Apple Silicon / Intel) | `.dmg` |
| Windows, ARM işlemcili | `*_arm64-setup.exe` (yeni, denenmedi; x64 kurulum da çalışır) |
| Linux (x64) | `*_amd64.AppImage`, `*_amd64.deb`, `*.x86_64.rpm` |
| Linux, ARM işlemcili | `*_aarch64.AppImage`, `*_arm64.deb`, `*.aarch64.rpm` (yeni, denenmedi) |
| Android (telefon, tablet, TV) | `Ozgurceizle-Android-universal-*.apk` — her cihazda çalışır |
| Android, tek mimari (daha küçük) | `Ozgurceizle-Android-arm64-*.apk` (çoğu telefon/TV), `arm`, `x86`, `x86_64` |
| Samsung TV, LG TV (deneysel) | `.wgt`, `.ipk` — [kurulum](docs/diger-televizyonlar.md) |
| iPhone, iPad, Xbox, Chromebook, yeni Fire TV Stick | Dosya yok, [tarayıcıdan açılır](docs/her-cihaz.md) |

Hangisini seçeceğini bilmiyorsan `universal` APK'yı indir. Aynı APK telefonda normal arayüzü,
televizyonda kumandayla gezilen TV arayüzünü açar. Televizyona kurmak için APK'yı bir USB belleğe ya da "Send files to TV" gibi bir uygulamayla
televizyona atın ve bir dosya yöneticisiyle açın (bilinmeyen kaynaklara izin vermeniz gerekir).

Samsung ve LG paketleri gerçek bir TV'de henüz denenmedi. Aynı ağda Özgürce İzle açık bir telefon ya da
bilgisayar isterler; Samsung ayrıca kendi sertifikanı, LG süreli geliştirici modunu ister.

Uygulaması olmayan cihazlar, aynı ağdaki Android telefonunun ya da bilgisayarının verdiği adresi tarayıcıda açar. O cihaz
ve uygulama açık kalmalıdır. Bu yol da gerçek cihazlarda henüz denenmedi. Hangi cihaz nasıl kullanılır, hangisi
desteklenmez: [cihaz tablosu](docs/her-cihaz.md).

**macOS'ta ilk açılış.** Uygulama Apple'ın ücretli geliştirici imzasını taşımadığı için macOS ilk
açılışta uyarı verir. Uygulamayı Uygulamalar klasörüne sürükledikten sonra simgesine sağ tıklayıp
**Aç**'ı seçin, açılan uyarıda yine **Aç**'a basın (ya da Sistem Ayarları > Gizlilik ve Güvenlik >
**Yine de Aç**). "Hasarlı, Çöp Sepeti'ne taşıyın" uyarısı çıkarsa Terminal'de şunu çalıştırıp
yeniden açın:

```sh
xattr -cr /Applications/Ozgurceizle.app
```

## Özellikler

- **Tek arama, çok kaynak.** Arama ve keşfet listeleri birden çok sitede aynı anda çalışır; aynı
  film tek kartta birleşir.
- **İzlemeden önce kaynak seç.** Her içerik için çalışan kaynaklar dublaj/altyazı, kalite ve site
  bilgisiyle listelenir; tek tıkla önerilen kaynak ya da istediğin kaynak açılır.
- **Kendini günceller.** GitHub'a yeni sürüm gelince uygulama haber verir ve güncellemeyi arka planda
  indirir. Masaüstünde tek tıkla yeniden başlar, Android'de sistem kurulum ekranı açılır.
- **Takılmadan oynatma.** Yerel vekil sıradaki video parçalarını önceden indirir; oynatıcı geniş bir
  tampon tutar, bağlantı kopmalarında kendiliğinden yeniden dener.
- **Çalışan kaynak önce.** Her kaynak oynatılmadan önce denetlenir; bozuk olanlar elenir, açılmayan
  bir kaynakta sıradakine kendiliğinden geçilir.
- **Yerel akış vekili.** `127.0.0.1` üzerinde çalışan küçük bir sunucu, HLS listelerini, altyazıları
  (Türkçe karakterler korunarak WebVTT'ye çevrilir) ve afişleri sitelerin istediği başlıklarla getirir.
- **DNS engeline takılmaz.** Alan adları DNS-over-HTTPS (Cloudflare, ardından Google) ile çözülür.
- **İçerik robotu.** "Bu akşam güldürecek bir şey" gibi isteklerden öneri listesi çıkarır.
- **Televizyon arayüzü.** Android TV'de kumandayla gezilen, televizyon uygulaması düzeninde ayrı bir
  arayüz açılır.

## Geliştirme

Gerekenler: Node.js 22, Rust (stable) ve [Tauri ön koşulları](https://tauri.app/start/prerequisites/).

```sh
npm ci
npx tauri dev       # masaüstünde geliştirme
npx tauri build     # kurulum dosyası üretir
```

Android TV için Android SDK, NDK ve Java 17 gerekir:

```sh
npx tauri android build --apk --target aarch64 armv7 i686 x86_64
```

Windows'ta Geliştirici Modu kapalıysa `scripts/build-android.ps1` aynı işi sembolik bağlantı
kullanmadan yapar.

Kaynak oynatma testleri:

```sh
cd src-tauri
cargo run --release --example massprobe -- 10 5 out.json            # sağlayıcı bazında
cargo run --release --example massprobe -- 0 0 out.json user "Inception" "Breaking Bad"   # arama ile
```

### Proje yapısı

```
src-tauri/src/
  aggregator.rs   arama, birleştirme, kaynak doğrulama
  providers/      site başına kazıyıcılar (MediaProvider)
  proxy.rs        yerel akış / altyazı / görsel vekili
  dns.rs          DNS-over-HTTPS çözücü
web/src/
  App.tsx         masaüstü arayüzü
  TvApp.tsx       Android TV arayüzü, tv.ts kumanda gezintisi
  player/         HLS oynatıcı
```

## Sürüm çıkarmak

PR'ların merge edilmesi tek başına sürüm çıkarmaz; sürüm ne zaman istenirse o zaman çıkar.

**Tek tıkla (önerilen):** GitHub'da **Actions → Yeni sürüm çıkar → Run workflow**. `patch`
(1.4.0 → 1.4.1), `minor` (→ 1.5.0) ya da `major` (→ 2.0.0) seçin veya tam numarayı yazın. İş akışı
sürümü bütün dosyalarda yükseltir (`package.json`, `package-lock.json`, `tauri.conf.json`,
`Cargo.toml`, `Cargo.lock`), `main`'e commit eder, `v*` etiketini oluşturur ve sürüm derlemesini başlatır.

**Elle:** aynı dosyalardaki sürümü artırıp etiket gönderin:

```sh
git tag v1.4.1 && git push origin v1.4.1
```

GitHub Actions bütün platformları derler, dosyaları sürüme ekler ve `release` ortamına bir
dağıtım (Deployments) kaydı düşer. Sürüm numarası artmazsa uygulamalardaki otomatik güncelleme
yeni sürümü görmez.

Güncellemeler imzalıdır: masaüstü uygulaması yalnızca `TAURI_SIGNING_PRIVATE_KEY` gizli anahtarıyla
imzalanmış paketleri kurar, Android APK'ları da aynı sürüm anahtarıyla imzalanır.

## Yol haritası

Bilinen hatalar, eklenmeyi bekleyen kaynaklar (siteler) ve planlanan özellikler
[ROADMAP.md](ROADMAP.md) içinde, zorluk derecesiyle birlikte. Öne çıkanlar:

- **TMDB entegrasyonu:** doğru içerik eşleşmesi (aynı adlı farklı filmler karışmasın),
  Türkçe açıklama, oyuncular, tür ve süre.
- **Yeni kaynaklar:** Çizgimax, DiziWatch, AnimeciX, Yabancı Dizi ve Filemoon/StreamWish/Voe çözücüleri.
- **Hatalar:** vizyona girmemiş filmlerin sahte videoları, eksik içerik bilgileri, proxy Range hatası.

## Katkıda bulunma

Hata bildirimi, yeni kaynak, arayüz iyileştirmesi; her katkı açık. Fork'la, dal aç, `main`'e Pull
Request gönder. Ayrıntılar [CONTRIBUTING.md](CONTRIBUTING.md) içinde, yapılacak işler [ROADMAP.md](ROADMAP.md)'de; hata ve öneriler için
[Issues](https://github.com/ozgurceizle/ozgurceizle/issues/new/choose).

## Sorumluluk reddi

Özgürce İzle hiçbir içerik barındırmaz ve yayınlamaz; yalnızca herkese açık web sitelerindeki
sayfaları cihazınızda okuyan bir istemcidir. İçeriklerin hakları sahiplerine aittir. Uygulamayı
bulunduğunuz ülkenin yasalarına uygun biçimde kullanmak sizin sorumluluğunuzdadır.

Kullanım koşulları, gizlilik ve telif bildirimi:
[Yasal metinler](https://ozgurceizle.github.io/ozgurceizle/yasal.html). Aynı metinler uygulamada
Ayarlar > Hakkında bölümündedir.

## Lisans

[MIT](LICENSE)
