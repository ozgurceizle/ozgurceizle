# Eşitleme sunucusu

Node 22.13+ veya 24 yeterli. Paket kurulumu ve derleme yok. Proje kökünde çalıştırın.

```sh
node --test sunucu/esitleme/test/
ESITLEME_VERI=veri.db ESITLEME_ALAN=esitle.invalid node sunucu/esitleme/sunucu.mjs
```

Bir veritabanına tek sunucu yazsın. Yerel dosya sistemi ve özel bir veri dizini kullanın. SQLite WAL okuma sırasında yazmaya izin verir. FULL, onaylanan yazımların güç kesintisinde korunması için seçildi. Son kullanım UTC günüyle tutulur. Bakım dakikada bir çalışır.

## Ayarlar

- `ESITLEME_VERI` dosya yolu, `ESITLEME_ALAN` istemcinin imzaladığı genel ad. İkisi de gerekli.
- `ESITLEME_ADRES` varsayılan olarak IPv4 yerel döngü adresi, `ESITLEME_PORT` 8787. TLS'yi yerel ters vekil sonlandırsın ve istek gövdesi ile yanıtı arabelleğe alsın (nginx'te `proxy_request_buffering` ve `proxy_buffering` açık): yavaş bağlantılar sunucuya ulaşmaz. Erişim günlüklerini orada da kapatın. Ham yol ve sorgu korunmalı.
- `ESITLEME_VEKIL=1` yalnız güvenilen vekil gelen `CF-Connecting-IP` başlığını silip doğrulanmış adresi yazıyorsa kullanılmalı. Varsayılan kapalı.
- `esitleme.service` systemd 249 için örnektir. Kod dizini `/opt/esitleme`, ayarlar `/etc/esitleme.conf` içinde satır başına bir `AD=değer`. Birim yalnız yerel trafiğe izin verir. Veri dizinine ayrıca disk kotası tanımlayın.
- `baslat` içindeki `sinirlar` dakikada IP başına `ip=300`, hesap başına `hesap=180`, IP başına hesap açma `ac=8` (günde `acGun=30`), oda açma, katılma ve kurtarma toplamı `oda=30`. Gövde süresi `bekle=10000` ms. Bir adresin aynı anda `acik=16` isteği ve `kuyruk=4194304` bayt okunmamış yanıtı olabilir. IPv6'da adres yerine /64 ağı, sekiz kat payla da /48 sayılır. Günlük hesap sayısı yalnız açılan hesapla artar. `disk=10737418240` veritabanının dolu sayfalarıdır; %90'ında yeni hesap, tamamında kayıt ve eşleştirme alınmaz, okuma sürer. Silinen veri yerini geri verir. `kayit=10000` ve `toplam=20971520` test için düşürülebilir. Toplam, kayıt kutularının base64url karakter sayısıdır.

## Yedek ve dönüş

```sh
ESITLEME_VERI=veri.db node sunucu/esitleme/yedekle.mjs
```

Günde bir kez, veri dizinine erişebilen kullanıcıyla çalıştırın. İsteğe bağlı ilk argüman hedef dizindir. Varsayılan `veri.db.yedek`. VACUUM INTO ile tutarlı kopya alınır, integrity_check geçince yayımlanır. Son 14 kopya tutulur. Yedekleri ve silme dosyasını ayrı, korumalı depoya da alın.

**Eski yedek silinmiş hesapları geri getirebilir.** `veri.db.silinen` yalnız hesap kimliklerinin SHA-256 özetlerini tutar. Bu dosyanın en güncel halini koruyun, ana yedekle geriye almayın. Dosya eksikse mevcut veritabanı açılmaz. Eski bir silme dosyasını sunucu ayırt edemez.

Dönüşte servisi durdurun. Mevcut ana dosyayı ve varsa ona ait `-wal`, `-shm` dosyalarını birlikte ayırın. Seçilen kopyayı ana dosya adına yerleştirin. Sahipliği ve izinleri kontrol edin. Güncel silme dosyası yanında olmalı. Sunucu açılışta silinen hesapları temizleyip dinlemeye başlar. **Yedekten sonra cihaz listesi değişen hesaplar** geriye giden listeyi reddeder ve eşitlemeyi durdurur; bu cihazlarda eşitlemeyi kapatıp yeniden bağlanmak gerekir, cihazdaki veri kalır. Yedekten sonraki cihaz iptalleri ve tek kullanımlık sayılar kaybolabilir. Yeniden erişim vermeden önce cihaz listesini denetleyin ve son kabul edilmiş istekten itibaren en az 10 dakika bekleyin.
