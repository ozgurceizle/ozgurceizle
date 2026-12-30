# Hesap ve eşitleme planı

Durum: 1, 2 ve 3. aşama yerelde bitti. Sunucuya bir şey kurulmadı; sunucu adresi (`VITE_ESITLEME_SUNUCU`) verilmeden derlenen sürümde hesap bölümü görünmez.

## Ne olacak

Telefon, bilgisayar ve TV aynı izleme geçmişini, "Devam et" rafını, listeleri, favorileri ve takip edilen dizileri paylaşır.

- E-posta, parola ve Google girişi yok. İlk cihazda "Eşitlemeyi aç"a basmak yeter.
- İkinci cihaz karekodla ya da kısa kodla eklenir. İki ekranda aynı sayı görünür, kullanıcı onaylar.
- Uygulama bir kez kurtarma kodu verir. Bütün cihazlar kaybolursa hesap bu kodla açılır.
- Sunucu yalnız şifreli kutu saklar. Ne izlendiğini sunucu da, sunucuyu ele geçiren de okuyamaz.
- Sunucu kapanırsa uygulama aynen çalışır, yalnız eşitleme durur.

Cihazların hepsi ve kurtarma kodu birlikte kaybolursa veri geri gelmez. Bizim de açamamamızın bedeli budur ve kurulum ekranında açıkça yazılır.

## "Kendi çekirdeğimiz" ne demek

Protokol, sunucu, istemci ve eşleştirme bizim olur; yeni paket eklenmez.

| Parça | Kullanılan |
|---|---|
| İstemci şifreleme | Tarayıcının kendi WebCrypto'su |
| İstemci depolama | IndexedDB ve mevcut kayıt katmanı |
| Sunucu | Node'un yerleşik `http`, `crypto` ve `sqlite` modülleri, npm paketi yok |
| Karekod | Kendi küçük üreticimiz, bilinen örneklerle test edilir |

İki sınır var:

1. **Şifreleme algoritması icat edilmez.** P-256, HKDF ve AES-256-GCM kullanılır. Ev yapımı algoritma güvenliği artırmaz, düşürür.
2. **Mevcut Rust paketleri kalır.** Tauri, TLS ve HTML ayrıştırma baştan yazılırsa uygulama daha güvensiz ve daha kırılgan olur.

Seçimler denendi: P-256 imza, anahtar değişimi ve dışarı verilemeyen anahtarların saklanması Chrome 80, 109, 119 ve güncel sürümde çalışıyor. Ed25519 119 ve öncesinde olmadığı için kullanılmıyor.

## Anahtarlar

- **Cihaz anahtarları:** Her cihaz biri imza, biri anahtar değişimi için iki P-256 çifti üretir. Özel anahtarlar dışarı verilemez biçimde saklanır.
- **İçerik anahtarı:** Kayıtları şifreleyen rastgele 256 bitlik anahtar. Her cihaz için ayrı sarılır.
- **Kurtarma:** Hesabın ayrı bir kurtarma anahtar çifti vardır. Özel yarısı, 128 bitlik rastgele kurtarma kodundan türeyen anahtarla şifrelenip sunucuda durur. Kodun kendisi sunucuya gitmez.
- **Cihaz listesi imzalıdır:** Yeni cihazı ancak mevcut bir cihaz ya da kurtarma anahtarı imzalayarak ekler. Cihazlar bu zinciri doğrular, böylece sunucu gizlice cihaz ekleyemez.
- **Cihaz çıkarma:** İçerik anahtarı yenilenir ve kalan cihazlara sarılır. Çıkarılan cihaz sonraki kayıtları okuyamaz; daha önce indirdiklerini unutturmak mümkün değildir.

## Eşleştirme

1. TV karekod ve kısa kod gösterir. Kod 5 dakika ve tek kullanım geçerlidir, deneme sayısı sınırlıdır.
2. Telefon karekodu okur ya da kodu yazar; iki cihaz açık anahtarlarını değiştirir.
3. İki ekranda, iki anahtardan hesaplanan altı haneli sayı çıkar. Taraflar anahtarlarına önce özetle bağlanır, sonra açar; araya giren sunucu sayıyı deneyerek tutturamaz.
4. Kullanıcı sayıların aynı olduğunu onaylar. Telefon TV'yi imzalar ve içerik anahtarını ona sarar.

## Kayıtlar

- Her film, dizi, liste öğesi ve takip ayrı kayıttır. Kayıt adı HMAC ile gizlenir, içerik şifrelenir ve boyutu sabit basamaklara tamamlanır.
- Hesap, kayıt adı, anahtar dönemi ve sürüm şifrelemeye bağlanır; sunucu kayıtların yerini değiştiremez.
- Yazma "elimdeki sürüm hâlâ güncelse" koşuluyla yapılır. Çakışmada cihaz yeni kaydı alır, birleştirir, yeniden yazar.
- Silme, silindi işaretiyle yayılır. **Geçmişin 80 kayda kırpılması silme sayılmaz**, yoksa bir cihaz ötekilerin geçmişini siler.
- TV saatleri yanlış olabildiği için sıra, sunucu saatine göre düzeltilmiş mantıksal saatle belirlenir.
- Oturuma özel vekil adresler ve oynatma bağlantıları gönderilmez.
- Cihaz gördüğü son sıra numarasını saklar. Sunucu eski bir yedeğe dönerse fark edilir ve cihazdaki yeni kayıt korunur.

Profiller de eşitlenir. İki cihazın "main" profili ilk eşleşmede sorularak birleştirilir. PIN, tema, performans ve oynatıcı ayarları cihazda kalır.

Bugünkü aktarım, veriyi yazıp sayfayı yeniliyor. Eşitlemede bu olmaz: kayıt katmanına gelen değişikliği ekrana canlı yansıtan bir giriş eklenir. Video oynarken gelen değişiklik ekranı bozmaz.

## Sunucu

- Kendi alt alan adı, kendi kullanıcısı, kendi veritabanı ve bellek/disk sınırı olan ayrı bir servis. Aynı makinedeki öteki sitelere erişemez.
- İstekler cihaz anahtarıyla imzalanır; imza yöntemi, adresi, gövdeyi, zamanı ve tek kullanımlık sayıyı kapsar.
- Hesap başına cihaz, kayıt ve boyut sınırı; hesap açma ve eşleştirmede hız sınırı.
- Erişim kaydı tutulmaz. Yalnız toplam sayılar ve hata sayıları izlenir.
- Günlük yedek alınır. Yedeğin geri yüklenmesi yayından önce denenir.
- "Hesabı sil" sunucudaki her şeyi siler; yedeklerden en geç 14 günde düşer. Bir yıl kullanılmayan hesap silinir.

Sunucu yine de şunları görür: IP adresi, bağlantı zamanı, cihaz sayısı ve yaklaşık veri miktarı. Cloudflare arkasında IP'yi Cloudflare da görür.

### Sunucu kapanırsa ya da uygulama kopyalanırsa

- Her şey önce cihaza yazılır. Sunucu yoksa değişiklikler bekler, gelince gider.
- Sunucu adresi imzalı bir belgeden okunur; taşınınca uygulama güncellemesi gerekmez.
- Ayarlardan başka bir sunucu adresi girilebilir. Sunucu kodu açık olduğu için isteyen kendininkini kurar.
- Açık kaynak olmak veriyi açığa çıkarmaz, çünkü güvenlik kodun gizliliğine dayanmaz. Asıl risk başkalarının sunucuyu bedava kullanmasıdır; bunu yukarıdaki sınırlar tutar. "Bu bizim uygulamamız mı" denetimi kesin yapılamaz, o yüzden ona güvenilmez.
- Sunucu yalnız kişisel izleme kaydı saklar; kaynak listesi, bağlantı ya da video tutmaz.

## Birlikte İzle ile giriş

Öneri: **isteğe bağlı ikinci kapı olsun, zorunlu olmasın.**

- Birlikte İzle hesabı, eşitleme hesabını bulmayı kolaylaştırır. Veriyi açmak için yine onaylı bir cihaz ya da kurtarma kodu gerekir.
- Uygulamaya gerçek kullanıcı numarası ya da e-posta değil, yalnız bu uygulamaya özel takma kimlik verilir.
- Üyelik kendiliğinden açılmaz. Kullanıcı Birlikte İzle'nin kendi sayfasında, neye üye olduğunu görerek onaylar. Habersiz üyelik KVKK açısından sorun olur.
- Asıl bedeli: birlikteizlee.com bu uygulamaya açıkça bağlanır. Uygulama hakkında bir şikâyet o siteyi de etkileyebilir.

Bu yüzden son aşamadadır; önceki aşamalar ona bağlı değildir.

## Aşamalar

| # | İş | Bitti sayılması için |
|---|---|---|
| 1 | Şifreleme ve birleştirme çekirdeği, sunucusuz | Bilinen test vektörleri geçer. Rastgele sırayla işlem yapan üç sanal cihaz hep aynı sonuca varır. Bozulmuş ve yeri değiştirilmiş kayıtlar reddedilir. |
| 2 | Sunucu, yalnız yerelde | Tekrar gönderilen, imzası yanlış ve sınırı aşan istekler reddedilir. Veritabanında okunur başlık bulunmaz. Yedekten dönüş çalışır. |
| 3 | Ekranlar: açma, eşleştirme, cihaz listesi, kurtarma, silme | Telefon, PC ve TV'de kumandayla da tamamlanır. İnternet yokken uygulama aynı hızda açılır. |
| 4 | Bağımsız güvenlik incelemesi | Kodu yazmamış bir göz, sunucuyu düşman sayarak dener. Ciddi bulgu kalmadan yayına geçilmez. |
| 5 | Sunucuya kurulum ve sınırlı deneme | Senin cihazların bir hafta veri kaybı olmadan eşitlenir. |
| 6 | Herkese açma, varsayılan kapalı | Sunucu durdurulunca uygulama etkilenmez. |
| 7 | Aynı Wi-Fi'de doğrudan eşitleme | Şifresiz HTTP ve 4 haneli PIN kullanan bugünkü aktarımın yerini alır. |
| 8 | Birlikte İzle ile giriş, istenirse | Birlikte İzle kapalıyken eşitleme çalışmaya devam eder. |

## Senden gereken kararlar

1. Plan bu haliyle onaylanıyor mu? Onayla 1. ve 2. aşama başlar; ikisi de yalnız bu bilgisayarda çalışır.
2. Birlikte İzle kapısı 8. aşamada kalsın mı, hiç mi olmasın?

Sunucuya kurulum (5. aşama) için ayrıca onay istenir.
