# Samsung, LG ve Fire TV

Bütün cihazların tablosu ve tarayıcıdan açma: [her-cihaz.md](her-cihaz.md).

| Televizyon | Dosya | Durum |
| --- | --- | --- |
| Android TV, Google TV | `Ozgurceizle-Android-universal-*.apk` | Tek başına çalışır |
| Fire TV (Fire OS 6 ve üstü) | Aynı APK | Android TV ile aynı uygulama, Fire TV'de ayrıca denenmedi. Vega OS kullanan yeni Fire TV Stick'ler Android uygulaması açmaz; onlarda [tarayıcıdan açma](her-cihaz.md#tarayıcıdan-açmak) denenebilir. |
| Samsung, Tizen 5.5 ve üstü (2020 ve sonrası) | `Ozgurceizle-Samsung-Tizen-imzasiz-*.wgt` | Deneysel, evde açık bir telefon ya da bilgisayar ister |
| LG, webOS 5 ve üstü (2020 ve sonrası) | `Ozgurceizle-LG-webOS-*.ipk` | Deneysel, evde açık bir telefon ya da bilgisayar ister |

**Samsung ve LG paketleri gerçek bir televizyonda henüz denenmedi.** Paketlerin yapısı ve sayfanın
bilgisayardaki Chrome'da açıldığı denetlendi; kurulum, kumanda ve video TV'de sınanmadı. Denersen sonucu
[Issues](https://github.com/ozgurceizle/ozgurceizle/issues) sayfasına yaz.

## Baştan bilmen gerekenler

- **Bir telefon ya da bilgisayar açık kalmalı.** Samsung ve LG'de filmi bulan ve aktaran kısım TV'de
  çalışmaz; işi aynı ağdaki Özgürce İzle uygulaması yapar. Uygulama kapanırsa izleme durur. Telefonda
  uygulama ekranda açık kalmalı: arka plana geçince Android bağlantıyı kesebilir.
- **Samsung kendi sertifikanı ister.** İmzasız paket kurulmaz. Sertifikayı kendi Samsung hesabınla
  alırsın ve yalnız kimliğini (DUID) yazdığın TV'lerde geçerlidir. Bu yüzden herkes için hazır imzalı
  paket veremiyoruz.
- **LG'de geliştirici modunun süresi dolar.** Süre bitince mod kapanır ve uygulama TV'den silinir.
  Bitmeden uzatman gerekir; bittikten sonra uzatılamaz, yeniden kurulur.
- **Bu paketlerde bazı bölümler yok:** kategoriler, kendi IPTV listen ve yayın rehberi, YouTube, fragman
  ve oyuncu bilgisi. Canlı TV'de yalnız herkese açık kanallar görünür.
- İki paket de mağazada yok ve kendini güncellemez. Yeni sürümü aynı yolla üstüne kurarsın.

## Eşleme

1. Telefonda ya da bilgisayarda Özgürce İzle'yi aç, **Ayarlar > Televizyonlar**'da
   **Samsung ve LG TV’lere izin ver** anahtarını aç.
2. TV ile aynı ağda olduğundan emin ol. Windows güvenlik duvarı sorarsa özel ağlara izin ver.
3. Bu ekran açık kalsın. TV'de uygulamayı aç; cihazın bulununca **Telefonuna bağlan** ya da
   **Bilgisayarına bağlan**'ı seç. TV cihazı bulamazsa **Adresi elle yaz**'ı seçip aynı ayarda yazan adresi gir.
4. 6 haneli kod o zaman telefonda ya da bilgisayarda görünür. Kodu kumandayla TV'ye yaz.

Kod 2 dakika geçerlidir. Bağlı TV'leri aynı ayardan kaldırabilirsin.

## Samsung'a kurmak

Gerekenler: bilgisayar, [Tizen Studio](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/installing-tv-sdk.html)
(Samsung Certificate Extension ve TV eklentisiyle), Samsung hesabı.

1. TV'de **Apps** ekranını aç, uygulama ayarlarına gir ve kumandayla `12345` yaz. **Developer mode**'u aç,
   bilgisayarının yerel IP adresini yaz, TV'yi yeniden başlat.
2. Tizen Studio'da **Tools > Device Manager > Remote Device Manager** ile TV'yi ekle ve bağlan.
3. **Tools > Certificate Manager**'da **Samsung > TV** profili oluştur. Yazar sertifikasını Samsung
   hesabınla al, dağıtıcı sertifikasına TV'nin DUID'ini ekle. Sertifika dosyasını ve parolasını sakla:
   sonraki sürümü üstüne kurmak için aynı sertifika gerekir.
4. Device Manager'da TV'ye sağ tıklayıp **Permit to install applications**'ı seç.
5. `.wgt` bir zip dosyasıdır. Boş bir `ozgurceizle-tv` klasörüne aç, sonra kendi profilinle imzala:

   ```sh
   tizen package -t wgt -s PROFIL_ADI -- ozgurceizle-tv
   ```

6. Klasörde oluşan imzalı `.wgt` dosyasını kur. TV'nin adını `sdb devices` gösterir:

   ```sh
   tizen install --name "IMZALI_DOSYA.wgt" -t TV_ADI -- ozgurceizle-tv
   ```

Kurulum sertifika hatası verirse çoğunlukla DUID eksiktir ya da eski sürüm başka sertifikayla
imzalanmıştır; ikinci durumda önce eskisini kaldır.

Kaynak: [sertifika](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/creating-certificates.html),
[TV'ye bağlanma](https://developer.samsung.com/smarttv/develop/getting-started/using-sdk/tv-device.html),
[komut satırı](https://developer.samsung.com/smarttv/develop/getting-started/using-sdk/command-line-interface.html).

## LG'ye kurmak

Gerekenler: bilgisayar, Node.js, ücretsiz LG geliştirici hesabı.

1. TV'de LG mağazasından **Developer Mode** uygulamasını kur, hesabınla gir, **Dev Mode Status**'u aç.
   TV yeniden başlar.
2. Bilgisayarda LG'nin komut satırı aracını kur ve TV'yi ekle:

   ```sh
   npm install -g @webos-tools/cli
   ares-setup-device --add tv -i "host=TV_IP_ADRESI" -i "port=9922" -i "username=prisoner"
   ```

3. TV'deki Developer Mode uygulamasında **Key Server**'ı aç. Aşağıdaki komut sorunca TV'de yazan
   6 karakterlik parolayı gir:

   ```sh
   ares-novacom --device tv --getkey
   ```

4. Paketi kur ve aç:

   ```sh
   ares-install --device tv Ozgurceizle-LG-webOS-vSURUM.ipk
   ares-launch --device tv com.ozgurceizle.tv
   ```

Kalan süre Developer Mode uygulamasında **Remain Session** satırındadır; **EXTEND** ile uzat. TV ağa
bağlı olmadan on kez yeniden başlarsa da mod kapanır ve uygulama silinir.

Kaynak: [geliştirici modu](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app),
[komut satırı](https://webostv.developer.lge.com/develop/tools/cli-dev-guide).

## Paketleri kendin üretmek

```sh
npm ci
npm run tv:tizen   # release/tv/Ozgurceizle-Samsung-Tizen-imzasiz-v….wgt
npm run tv:webos   # release/tv/Ozgurceizle-LG-webOS-v….ipk
```

Ek araç gerekmez. Hesap özelliği için `VITE_ESITLEME_SUNUCU` ortam değişkeni verilir; yoksa hesap bölümü
görünmez. Logo değişirse simgeleri `node scripts/tv-paket.mjs simgeler` yeniden üretir.

TV'deki sayfa `file://` üzerinden açılır ve Chromium orada `type="module"` betiklerini yüklemez. Bu yüzden
betik, Vite'ın parçalarını klasik betiğe çevirir ve yazı tiplerini stilin içine gömer.
