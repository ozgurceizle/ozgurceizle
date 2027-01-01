# Hangi cihazda nasıl kullanılır?

"Denenmedi", o cihazın gerçeğinde hiç sınanmadı demektir. Denersen sonucu
[Issues](https://github.com/ozgurceizle/ozgurceizle/issues) sayfasına yaz.

## Kendi başına çalışanlar

Kaynakları cihazın kendisi bulur ve oynatır; başka cihaz gerekmez. Dosyalar
[son sürümde](https://github.com/ozgurceizle/ozgurceizle/releases/latest).

| Cihaz | Dosya | Durum |
| --- | --- | --- |
| Windows 10 ve 11 (x64) | `*_x64-setup.exe` ya da `*_x64_en-US.msi` | Destekleniyor |
| Windows 11, ARM işlemcili | `*_arm64-setup.exe` | Denenmedi. Çalışmazsa x64 kurulumu kullan |
| macOS, Apple Silicon ve Intel | `*_aarch64.dmg`, `*_x64.dmg` | Destekleniyor |
| Linux (x64) | `*_amd64.AppImage`, `*_amd64.deb`, `*.x86_64.rpm` | Destekleniyor |
| Linux, 64 bit ARM | `*_aarch64.AppImage`, `*_arm64.deb`, `*.aarch64.rpm` | Denenmedi. Ubuntu 22.04 üzerinde derlenir, daha eski sistemde açılmayabilir |
| Android telefon ve tablet, Android TV, Google TV | `Ozgurceizle-Android-universal-*.apk` | Destekleniyor |
| Fire TV (Fire OS 6 ve üstü) ve Fire tablet | Aynı APK | Denenmedi |

## Evde açık bir telefon ya da bilgisayar isteyenler

Bu cihazlarda kaynakları bulan kısım çalışmaz. İşi aynı ağdaki Özgürce İzle yapar: **Android telefon, Android tablet,
Windows, macOS ya da Linux bilgisayar.** O cihaz ve uygulama izleme boyunca açık kalmalıdır; kapanırsa izleme durur.
Telefonda uygulama ekranda kalmalı, çünkü arka plana geçince Android bağlantıyı kesebilir. Görüntü evdeki ağda kalır,
bizim bir sunucumuzdan geçmez.

| Cihaz | Nasıl | Durum |
| --- | --- | --- |
| iPhone, iPad | Safari | Denenmedi |
| Xbox One, Series X/S | Microsoft Edge | Denenmedi |
| PlayStation 4 | İnternet tarayıcısı | Denenmedi |
| Chromebook | Chrome | Denenmedi |
| Vega OS'lu Fire TV Stick | Silk tarayıcısı | Denenmedi |
| Hisense (VIDAA) ve tarayıcısı olan başka TV'ler | TV'nin tarayıcısı | Denenmedi. Eski tarayıcı sayfayı açamayabilir |
| Tarayıcısı olan akıllı ekranlar | Tarayıcı | Denenmedi |
| Samsung, Tizen 5.5 ve üstü | [Deneysel paket](diger-televizyonlar.md#samsunga-kurmak) ya da TV'nin tarayıcısı | Denenmedi |
| LG, webOS 5 ve üstü | [Deneysel paket](diger-televizyonlar.md#lgye-kurmak) ya da TV'nin tarayıcısı | Denenmedi |

Sayfa şimdiye dek yalnız bilgisayardaki Chromium'da, bu cihazların kimliği taklit edilerek sınandı. Bu, Safari'nin ya da
bir konsolun videoyu oynatacağını göstermez.

## Desteklenmeyenler

- **Roku:** Tarayıcısı yok, Android uygulaması da açmaz. Roku kanalımız yok.
- **Apple TV:** Tarayıcısı yok, uygulamamız yok.
- **Nintendo Switch, PlayStation 5:** Adres yazabileceğin bir tarayıcı uygulamaları yok.
- **Tarayıcısı olmayan başka cihazlar** ve 32 bit ARM Linux.

Bu cihazların bağlı olduğu televizyona bir Android TV kutusu ya da bilgisayar takmak çalışan bir yoldur.

## Tarayıcıdan açmak

1. Android telefonunda ya da bilgisayarında Özgürce İzle'yi aç, **Ayarlar > Televizyonlar**'daki izin anahtarını aç. Bu ekran
   açık kalsın.
2. Öbür cihazı aynı ağa bağla. Windows güvenlik duvarı sorarsa özel ağlara izin ver. Misafir ağı cihazları birbirinden
   ayırabilir.
3. Ekranda yazan adresi öbür cihazın tarayıcısına yaz. Biçimi `http://192.168.x.x:47330/` gibidir; başında `https` olmaz.
4. 6 haneli kod telefonda ya da bilgisayarda görünür. Kodu sayfaya yaz. Kod 2 dakika geçerlidir.

Dokunmatik cihazda ve bilgisayarda normal arayüz, televizyonda ve konsolda kumandayla gezilen arayüz açılır. Yanlışı açıldıysa
adresin sonuna `?tel` ya da `?tv` ekle.

**Adres değişirse** sayfa açılmaz. Modem telefonuna ya da bilgisayarına yeni adres vermiş olabilir: aynı ekrandaki yeni adresi
aç ve yeniden bağlan. Modemde o cihaza sabit adres ayırırsan bu yaşanmaz. 60 gün açmadığın tarayıcı da yeniden bağlanmak ister.

**Yalnız güvendiğin ev ağında aç.** Sayfa şifresiz `http` ile gelir ve tarayıcı, adresteki cihazın gerçekten senin olduğunu
anlayamaz. Adres başka bir cihaza geçmişse ya da başka bir Wi-Fi'daysan o adresi açma: oradaki cihaz bu sayfada saklananları
(bağlantı anahtarı, izleme geçmişi, profiller) okuyabilir. Böyle bir şey olduysa tarayıcıdan o adresin site verilerini sil,
Ayarlar > Televizyonlar'dan cihazı kaldır ve yeniden bağla. Kullanmadığın cihazları da oradan kaldır.

**Olmayanlar:** indirme, kendi IPTV listen, debrid anahtarı girme ve uygulama ayarlarının bir kısmı yalnız uygulamada. Sayfa yalnız
ev ağında açılır, dışarıdan açılmaz. Bağladığın cihazı aynı ayardan kaldırabilirsin.

## ARM bilgisayarlar

Windows ve Linux ARM paketleri yenidir ve gerçek bir ARM bilgisayarda
denenmedi. GitHub'ın ARM makinelerinde derlenirler. Derleme bozulursa o sürüm ARM paketi olmadan çıkar; site bir önceki ARM
paketini sürüm numarasıyla gösterir.

- ARM'lı Windows'ta x64 sürümü kullanıyorsan bir şey yapman gerekmez: güncelleme, işlemciye değil kurulu uygulamanın türüne
  bakar ve x64 kalır. ARM paketine geçmek istersen `*_arm64-setup.exe` dosyasını elle kur; `.msi` kurduysan önce onu kaldır.
- ARM paketleri güncellemeyi kendi dosyalarından okur (`latest-windows-aarch64.json`, `latest-linux-aarch64.json`).
