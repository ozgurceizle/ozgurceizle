# Ev köprüsü: tel sözleşmesi

Samsung (Tizen) ve LG (webOS) paketlerinde ve uygulaması olmayan cihazların tarayıcısında Rust çekirdeği
çalışmaz. Aynı ağdaki telefon ya da bilgisayar uygulaması köprü olur: katalog, arama, kaynak bulma ve akışın
aktarılması oradan gelir. Tarayıcıya sayfayı da köprü verir. Bu belgede "TV", köprüye bağlanan her cihazdır.
Bu belge istemci ile `src-tauri/src/kopru.rs` arasındaki sözleşmedir. Sürüm: **1**.

## Temel kurallar

- Adres: `http://<cihazın yerel IPv4 adresi>:47330`. Port tektir ve sabittir; port doluysa köprü açılmaz.
- Köprü **varsayılan kapalıdır**. Kapalıyken port dinlenmez: istek "bağlantı reddedildi" ya da zaman
  aşımıyla biter, HTTP yanıtı gelmez.
- `Host` başlığı yerel bir IPv4 adresi ve `:47330` olmalıdır. Alan adı (`localhost` dahil) reddedilir
  (`gecersiz_host`).
- Yalnız köprüyle aynı alt ağdaki cihazlar bağlanabilir; başka ağdan (mobil operatörün ağı dahil) gelen
  bağlantı yanıtsız kapatılır. `100.64.0.0/10` yerel sayılmaz.
- Gövdeler UTF-8 JSON'dur. `POST` isteklerinde `Content-Type: application/json` zorunludur.
- Yetki: `Authorization: Bearer <anahtar>`. Çerez kullanılmaz (`credentials: 'omit'`).
- `Origin` tam olarak `http://<Host>` ise istek köprünün kendi sayfasındandır ve geçer. Başka her web sitesinden
  gelen istek (`Origin: http://…` ya da `https://…`, aynı IP'nin başka portu dahil) `kaynak_yasak` ile reddedilir.
  `Origin` taşıyan öbür istekler yalnız `User-Agent` Tizen ya da webOS ise geçer: korumalı iframe de `null` gönderir.
- CORS: öbür kaynaklarda bilinen uçlar `Access-Control-Allow-Origin: *` verir; `Origin: null` ve `file://` çalışır.
  Ön istek (`OPTIONS`) `204` döner; izinli yöntemler `GET, POST, OPTIONS`, izinli başlıklar
  `Authorization, Content-Type`. Yetki Origin'e değil anahtara dayanır.
- Bilinmeyen yanıt alanları yok sayılmalıdır.

## Tarayıcıdan açılan sayfa

`http://<yerel ip>:47330/` uygulamanın kendi ön yüzünü (aynı `dist`) verir. Ayrı kopya yoktur: dosyalar Tauri'nin
gömülü dosyalarından okunur. Geliştirme sürümünde `dist/` klasöründen okunur; klasör yoksa `/` 503 ve düz metin
bir açıklama döner (`npm run build` gerekir).

- Yalnız `GET` ve `HEAD`. Adlar düz ASCII harf, rakam, `.`, `-`, `_` ve `/` olabilir; `.` ile başlayan parça, `%`, `\`
  ve bilinmeyen uzantı 404 alır. Bulunamayan dosya yerine `index.html` verilmez. `/ev/...` hiçbir zaman dosya değildir.
- Başlıklar: `Content-Security-Policy` (betik ve işçi yalnız `http://<Host>/assets/` altından, bir de sayfanın satır içi
  betiğinin özeti; `/proxy` ile aktarılan dosya betik olarak yüklenemez; `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy:
  same-origin`. `assets/` kalıcı saklanır, öbürleri `no-cache`. CORS başlığı yoktur.
- `/proxy`, `/sub` ve `/img` yanıtları `Content-Security-Policy: default-src 'none'; sandbox` taşır: kaynaktan gelen
  bir SVG doğrudan açılsa da köprü sayfasının kaynağında betik çalıştıramaz. Medya olarak kullanımı etkilenmez.
- Köprünün her yanıtı `Cross-Origin-Resource-Policy: same-origin` taşır: başka bir site `no-cors` ile köprüyü sezemez.
  Tek ayrıklık Samsung/LG'nin aldığı `/proxy`, `/sub` ve `/img` yanıtlarıdır; paket bunları kendi kaynağına gömer.
- Sayfada eşlenen cihazın anahtarı yalnız köprünün eşleme anındaki IP'sinde geçer ve 60 gün kullanılmazsa düşer
  (`anahtar_gecersiz`). Denetlenen, `Host` değil bağlantının gerçek yerel adresidir. TV paketinin anahtarı IP'ye bağlı değildir.
- Ekran parçaları da köprüden iner. Parça inmezse (`vite:preloadError`) React arayüzü bağlantı penceresini açar, köprü
  yanıt verince sayfayı yeniden yükler (`KopruKapisi.tsx`, `parcalariIzle`).
- Köprünün adresi sayfanın `location.hostname`idir; sayfa adres sormaz, ağ taramaz. Köprünün IP'si değişirse yeni
  adres açılır. Ayrı kaynak ve ayrı `localStorage` olduğundan orada yeniden eşlenir.
- `http://` güvenli bağlam değildir (127.0.0.1 dışında): `crypto.subtle`, `crypto.randomUUID`, pano, service worker ve
  kamera yoktur. Referrer gönderilmediğinden YouTube `<iframe>`i kendi `referrerpolicy`sini yazmalıdır.

Ön yüzde karar tek yerdedir, `web/src/kopruModu.ts`:

| | |
|---|---|
| `kopruModu()` | Sayfayı köprü mü verdi? Tauri'de, TV paketinde ve geliştirme sunucusunda `false`. |
| `kopruyleCalisir()` | Köprü sayfası ya da TV paketi. |
| `kopruArayuzu()` | `'tv'` ya da `'tel'`: adresteki `?tv` / `?tel`, yoksa önceki seçim, yoksa User-Agent. |
| `arayuzSec(arayuz)` | Öbür arayüzle yeniden açar; seçim tarayıcıda kalır. |
| `kopruIstemcisi()` | `evKoprusu.ts`, kayıtlı eşlemeyle başlatılmış. Tembel parçadır; Tauri'de çağrılmaz. |

`api.ts` köprü sayfasında komutları kendiliğinden köprüye yollar. Eşleme ekranı `sayfaKoprusu()` ile köprüyü alır,
sonra `esleBasla` ve `esleBitir` çağırır. Eşlenmemişken `kopruCagir` beklemede kalır.

## Hata biçimi

```json
{"hata": {"kod": "cok_istek", "mesaj": "Çok fazla istek geldi. Biraz bekle.", "tekrarSn": 12}}
```

`kod` sabittir, karar ona göre verilir. `mesaj` Türkçedir ve gösterilebilir. `tekrarSn` varsa aynı
değer `Retry-After` başlığında da gelir (CORS yüzünden betik başlığı okuyamaz; gövdeyi kullan).
`gecersiz_host`, `ag_disi` ve `kaynak_yasak` yanıtları CORS başlığı taşımaz; betik bunları ağ hatası olarak görür.

| HTTP | kod | Anlamı, TV ne yapar |
|---|---|---|
| 400 | `gecersiz_istek` | JSON ya da alanlar bozuk. Yineleme. |
| 401 | `anahtar_gecersiz` | Anahtar yok, yanlış ya da TV kaldırılmış. Anahtarı sil, yeniden eşle. |
| 403 | `gecersiz_host` | Host yerel IPv4:47330 değil. |
| 403 | `ag_disi` | İstek yerel ağdan gelmiyor (çoğu zaman bağlantı zaten kapatılmıştır). |
| 403 | `kaynak_yasak` | İstek başka bir web sitesinden geliyor. |
| 403 | `esleme_kapali` | Uygulamada Ayarlar > Televizyonlar açık değil. Açtır, yeniden başlat. |
| 403 | `izin_yok` | Komut izin listesinde değil. Yineleme. |
| 403 | `adres_yasak` | Gönderilen içerik adresi http(s) değil ya da yerel ağı gösteriyor. |
| 403 | `kod_yanlis` | Kod yanlış; `kalanDeneme` alanı gelir. |
| 404 | `bulunamadi` | Böyle bir uç ya da dosya yok. |
| 404 | `esleme_yok` | Eşleme isteği yok, iptal edilmiş ya da kullanılmış. Yeniden başlat. |
| 405 | `yontem_yanlis` | Uç bu HTTP yöntemini kabul etmiyor. |
| 408 | `govde_zaman_asimi` | Gövde 10 saniyede gelmedi. |
| 409 | `esleme_mesgul` | Başka bir TV eşleşiyor; `tekrarSn` gelir. |
| 409 | `tv_siniri` | En çok 10 TV bağlanır; uygulamadan birini kaldır. |
| 410 | `kod_suresi_doldu` | 2 dakika geçti. Yeniden başlat. |
| 413 | `govde_buyuk` | Gövde sınırı aşıldı. |
| 415 | `govde_turu` | `Content-Type: application/json` değil. |
| 422 | `desteklenmiyor` | Kullanıcının kendi IPTV listesindeki film/dizi köprüden açılmaz. |
| 429 | `cok_istek` | Hız ya da eşzamanlılık sınırı; `tekrarSn` kadar bekle. |
| 429 | `deneme_bitti` | Cihazın 5. yanlış kodu. Kod iptal edildi; `tekrarSn` gelir. |
| 429 | `esleme_kilitli` | Yanlış kodlardan sonra bekleme süresi; `tekrarSn` gelir. |
| 500 | `ic_hata` | Köprü kaydı yazamadı ya da rastgele sayı üretemedi. |
| 502 | `komut_hatasi` | Komut hata verdi. `mesaj`, uygulamadaki `invoke` reddinin metnidir. |
| 503 | `kopru_kapali` | İstek sürerken köprü kapatıldı. |
| 504 | `zaman_asimi` | Komut süresinde bitmedi. |

## Keşif: `GET` ya da `POST /ev/kim`

Köprünün kendi sayfası `POST` ile sorar: tarayıcı o zaman `Origin` ekler. `Origin` taşımayan istekler ayrı sayılır, çünkü
başka bir site bunları `no-cors` ile yollayıp sınırı tüketebilir.

Anahtar istemez. Kişisel bilgi vermez.

```json
{"urun": "ozgurceizle", "surum": 1, "ad": "Bilgisayar"}
```

`ad` yalnız `"Telefon"` ya da `"Bilgisayar"` olur. TV önce son bilinen adresi, sonra kendi /24'ünü
yalnız 47330 portunda tarar (önerilen: 800 ms zaman aşımı, 16 eşzamanlı istek). `urun` ve `surum`
denetlenmelidir. Birden çok köprü bulunursa kullanıcıya seçtirilir.

Bu yanıtı ağdaki her cihaz verebilir. TV, anahtarını göndermeden önce köprünün onu bildiğini denetler.

## Köprünün kanıtı: `POST /ev/tani`

Anahtar istemez. `sayi` her istekte yeni üretilen 16 rastgele bayttır (32 onaltılık hane).

```json
{"tvId": "9a0b1c2d3e4f5061", "sayi": "00112233445566778899aabbccddeeff"}
```

Yanıt `{"kanit": "<64 onaltılık hane>"}`:

```
kanit = hex(HMAC-SHA256(SHA-256(anahtar), "ozgurceizle-kopru|" + sayi + "|" + ip))
```

`anahtar` eşlemede gelen 64 haneli metindir. `ip`, bağlantının köprü tarafındaki gerçek adresidir; TV kendi
bağlandığı adresle karşılaştırır. Böylece başka bir adresten aktarılan kanıt tutmaz. Kanıt tutmazsa TV o
adrese anahtar göndermez, köprüye ulaşılamıyor sayar. Bilinmeyen `tvId` `anahtar_gecersiz` döner: kayıtlı
adresten geldiyse TV anahtarı unutur, taramada bulunan başka adresten geldiyse yok sayar. TV kanıtı
açılışta, adres değişince ve en çok dakikada bir yeniden ister.

Kanıt TV paketini korur, çünkü onun kodu TV'dedir. Tarayıcıda açılan sayfayı **korumaz**: orada kodu da o adresteki
cihaz verir (bkz. "Saklama ve güvenlik notları").

## Eşleme

### `POST /ev/esle/basla`

Gövde `{}` ya da iPad'de `{"dokunmatik": true}` (iPadOS kendini Mac diye tanıtır). Uygulama ekranda 6 haneli kodu gösterir; kod yanıtta **gelmez**.

```json
{"istek": "5f1c0e6a9b7d4c2e8a3b1d0f6e5c4b3a", "hane": 6, "sureSn": 120, "kalanDeneme": 5}
```

Yeni TV yalnız uygulamada Ayarlar > Televizyonlar açıkken eşlenir (`esleme_kapali`). Aynı anda tek eşleme
vardır. Aynı TV yeniden başlatırsa eski kod geçersiz olur ve yeni kod gelir. Başka bir TV bekliyorsa yeniden
başlatmak süreyi uzatmaz; süre dolunca sıra 30 saniye bekleyene bırakılır. Listede görünen ad (`Samsung TV`,
`iPhone`, `Fire TV`, `Xbox`, `Tarayıcı`…) User-Agent'tan sabit bir listeyle bulunur; User-Agent metni gösterilmez.

### `POST /ev/esle/bitir`

```json
{"istek": "5f1c0e6a9b7d4c2e8a3b1d0f6e5c4b3a", "kod": "042917"}
```

`kod` metindir (baştaki sıfır korunur). Başarı:

```json
{"anahtar": "<64 onaltılık hane>", "tvId": "9a0b1c2d3e4f5061", "ad": "Samsung TV"}
```

`anahtar` bir kez verilir; TV saklar. Yanlış kod:

```json
{"hata": {"kod": "kod_yanlis", "mesaj": "Kod yanlış.", "kalanDeneme": 3}}
```

Kod tek kullanımlık, 2 dakika ömürlüdür ve isteği başlatan cihazdan gelmelidir. Yanlış kodlar cihaz başına
sayılır; iptal etmek, yeniden başlatmak ya da kodun süresinin dolması sayıyı sıfırlamaz. 5. yanlışta o cihaz
60 saniye kilitlenir; yinelenirse süre ikiye katlanır (en çok 15 dakika). Bütün cihazlardan toplam 30 yanlıştan
sonra eşleme herkes için dakikada bir denemeye iner. Sayılar son yanlıştan bir saat sonra unutulur.

### `POST /ev/esle/iptal`

Gövde `{"istek": "..."}`. Yanıt her durumda `{"tamam": true}`. Eşleme ekranından çıkarken çağrılır.

## Bağlantı

- `GET /ev/durum` (anahtarla): `{"tamam": true, "surum": 1, "tvId": "...", "ad": "Samsung TV"}`.
  Açılışta ve "köprü yok" ekranında yeniden denemek için.
- `POST /ev/ayril` (anahtarla, gövde `{}`): `{"tamam": true}`. TV kendini listeden siler; anahtar o anda
  geçersiz olur.

## Komut: `POST /ev/cagir`

```json
{"komut": "search_media", "veri": {"query": "sintel"}}
```

`veri`, uygulamadaki `invoke(komut, veri)` çağrısının ikinci değeriyle aynıdır. Yoksa `{}` sayılır.
Başarı yanıtı her zaman `sonuc` taşır; değer `null` olabilir:

```json
{"sonuc": [{"title": "Sintel", "url": "https://…", "poster": "http://192.0.2.10:47330/img?k=…&u=…", "mediaType": "movie", "providerId": "blender", "providerName": "Blender", "episodes": [], "alternateMatches": []}]}
```

İzin listesi (tamamı):

| komut | veri | sonuc |
|---|---|---|
| `get_providers` | `{}` | `ProviderInfo[]` |
| `get_popular` | `{forceRefresh?: boolean}` | `MediaItem[]` |
| `search_media` | `{query: string}` (1-200 karakter) | `MediaItem[]` |
| `get_media_details` | `{item: MediaItem}` | `MediaItem \| null` |
| `extract_movie_stream` | `{item: MediaItem, forceRefresh?: boolean}` | `StreamResult \| null` |
| `extract_episode_stream` | `{series: MediaItem, episode: EpisodeItem, forceRefresh?: boolean}` | `StreamResult \| null` |
| `live_channels` | `{forceRefresh?: boolean}` | `LiveChannel[]` |

Türler `web/src/types.ts` ile aynıdır. Öbür her komut `izin_yok` döner. `iptv_load`, `iptv_epg` ve
`iptv_vod` da kapalıdır: hesap bilgisi ya da istemcinin seçtiği adresi taşırlar. TV paketinde
kullanıcının IPTV listesi, yayın rehberi, TMDB ve `media_meta` yoktur; istemci bunları gizlemelidir.

İçerik nesnelerindeki `url` alanları (`item`, bölümler, `alternateMatches`) `http(s)` ve genel internet
adresi olmalıdır; aksi halde `adres_yasak`. Adres ayrıca `providerId`'nin kendi sitesinde olmalıdır: başka
siteyi gösteren `url` boşaltılır, içerik öbür kaynaklarından ya da adıyla aranır. TV'nin gönderdiği içerikle
başarısız olan istekler kaynağın sağlık kaydını değiştirmez.

Örnek akış yanıtı:

```json
{"sonuc": {"streamUrl": "http://192.0.2.10:47330/proxy?k=…&u=…&r=…", "referer": "https://…", "quality": "1080p", "isHls": true, "subtitles": [{"file": "http://192.0.2.10:47330/sub?k=…&u=…", "label": "Türkçe", "language": "tr", "default": true}], "sources": []}}
```

## Akış adresleri: `/proxy`, `/sub`, `/img`

- Yanıttaki akış, altyazı ve afiş adresleri, isteğin `Host` adresiyle köprüye çevrilmiş gelir. Olduğu gibi
  `<video>`, hls.js ya da `<img>` içine verilir; `Authorization` gerekmez.
- `k` **yalnız o adrese ve o TV'ye** bağlı imzadır. `u`, `r`, `ua` ya da yol değişirse yanıt `403` olur
  (gövdesiz). Bir adresin `k` değeri başka adrese taşınamaz; `web/src/proxyUrl.ts`'teki gibi
  anahtar değiştirme köprü adreslerinde **yapılmamalıdır**.
- İmza uygulama yeniden açılınca da geçerlidir. Köprünün IP'si değişirse yalnız `http://ip:port` kısmı
  değiştirilir. TV kaldırılırsa adresleri hemen ölür ve süren akış kesilir.
- HLS listelerindeki iç adresler kök göreli (`/proxy?k=…`) ve imzalı gelir.
- Köprü yalnız genel internet adreslerine gider: alan adının çözüldüğü adres ve her yönlendirme de denetlenir.
  Web sayfası (HTML) ya da JSON gelirse `415`.
- TV başına aynı anda 12 akış ve 24 afiş isteği; fazlası `429`.
- `GET` ve `HEAD`, tek parçalı `Range` desteklenir.
- Başka cihazdan eşitlenen `http://127.0.0.1:…/img?…` afişleri köprüde açılmaz. `get_media_details`
  çağrısına böyle bir `poster` giderse ve kaynak yeni afiş vermezse aynı metin geri gelir.

## Sınırlar

| Ne | Sınır |
|---|---|
| `/ev/cagir` gövdesi | 512 KiB |
| Öbür gövdeler | 4 KiB |
| Gövdenin gelme süresi | 10 sn |
| `/ev/cagir` hızı | TV başına dakikada 120 |
| `/ev/cagir` eşzamanlılık | TV başına 6, toplam 12; yer için 10 sn beklenir, sonra `cok_istek` |
| Komut süresi | `extract_*` 90 sn, öbürleri 45 sn |
| `/ev/kim` | cihaz başına dakikada 120; `Origin` taşımayanlar için ayrıca 120 |
| `/ev/tani` | cihaz başına dakikada 120 |
| `/ev/esle/basla` | cihaz başına dakikada 6 |
| `/ev/esle/bitir` | cihaz başına dakikada 20 |
| Geçersiz anahtar | cihaz başına dakikada 20 |
| Bağlı TV | 10 |
| Açık bağlantı | cihaz başına 32, toplam 128; fazlası hemen kapatılır |
| İstek başlığının gelme süresi, boşta bekleme | 15 sn |

İstemci zaman aşımını `extract_*` için 110 sn, öbür komutlar için 65 sn tutmalıdır.

## Örnek

```sh
curl http://127.0.0.1:47330/ev/kim
curl -X POST -H 'Content-Type: application/json' -d '{}' http://127.0.0.1:47330/ev/esle/basla
curl -X POST -H 'Content-Type: application/json' -H 'Authorization: Bearer <anahtar>' \
  -d '{"komut":"get_providers"}' http://127.0.0.1:47330/ev/cagir
```

Elle uçtan uca sınama sunucusu (yalnız 127.0.0.1; sahte kaynak, gerçek köprü). `KOPRU_HLS` `v.m3u8` bulunan
klasör, `KOPRU_KLASOR` köprü kaydının yeri, `KOPRU_DIST` (isteğe bağlı) derlenmiş ön yüzdür:

```sh
KOPRU_HLS=… KOPRU_KLASOR=… KOPRU_DIST=…/dist cargo test --lib uctan_uca_sunucu -- --ignored --nocapture
# Sayfa: http://127.0.0.1:47330/   Yönetim: http://127.0.0.1:47331/{ac,kapat,ekran,durum,kaldir,bitir}
```

## Uygulama tarafı (Tauri komutları)

Ayarlar ekranı bunları kullanır; TV bunlara ulaşamaz.

| komut | veri | sonuç |
|---|---|---|
| `kopru_durum` | yok | `KopruDurumu` |
| `kopru_ayarla` | `{acik: boolean}` | `KopruDurumu`; açılamazsa Türkçe hata metniyle reddedilir |
| `kopru_kod_iptal` | yok | `KopruDurumu` |
| `kopru_ekran` | `{acik: boolean}` | yok; Televizyonlar ekranı açıkken düzenli çağrılır, son çağrıdan 90 sn sonra eşleme kapanır |
| `kopru_tv_kaldir` | `{id: string}` | `KopruDurumu` |

```ts
type KopruDurumu = {
  acik: boolean;          // kullanıcının seçimi
  calisiyor: boolean;     // port gerçekten dinleniyor
  adres: string | null;   // "192.0.2.10:47330", çalışırken
  kod: {kod: string; ad: string; kalanSn: number} | null; // bekleyen eşleme
  tvler: {id: string; ad: string; eklendi: number; sonGorulme: number}[]; // Unix ms
  hata: string | null;    // açık ama çalışmıyorsa nedeni
};
```

Durum değişince ana pencereye içeriksiz `kopru-degisti` olayı gider; ekran `kopru_durum`'u yeniden okur.
Kodun süresi dolunca ayrıca olay gelmez; ekran `kalanSn` ile kendisi kapatır.

## Saklama ve güvenlik notları

- `kopru.json` (uygulama veri klasörü): açık/kapalı seçimi ve TV listesi. TV anahtarının yalnız SHA-256
  özeti yazılır. Her TV için ayrıca adres imzalamaya yarayan rastgele bir değer durur; bu değerle `/ev/cagir`
  çağrılamaz.
- Trafik yerel ağda şifresiz HTTP'dir: ağı dinleyebilen biri anahtarı görebilir.
  Köprünün kanıtı bunu önlemez, yalnız köprü gibi davranan bir cihaza TV paketinin anahtar vermesini önler.
- **Tarayıcıda açılan sayfanın kimliği kanıtlanamaz.** Tarayıcı için kaynak yalnız `http://<ip>:47330`dir. Modem bu
  adresi başka bir cihaza verirse ya da cihaz aynı adresi kullanan yabancı bir ağa girerse, o adresi açan tarayıcı
  saklanan her şeyi (anahtar, izleme geçmişi, profiller, PIN özeti) oradaki sayfaya okutur. Çalınan anahtar köprünün yeni
  IP'sinde geçmez; köprü eski IP'sine dönerse cihaz listeden kaldırılana ya da 60 gün kullanılmayana dek geçer.
  O sayfa tarayıcının önbelleğine kendi `/` dosyasını da bırakabilir; gerçek köprüye dönülünce o çalışır. Düz HTTP'de
  köprü bunu engelleyemez. Kuşku varsa tarayıcıda o adresin site verileri silinir, cihaz listeden kaldırılıp yeniden eşlenir.
  Modemde köprüye sabit IP ayırmak ilk durumu önler.
- Bir kaynak sitenin listesi ya da yönlendirmesi başka bir genel adrese götürebilir; köprü onu da aktarır.
- Uygulamanın kendi vekili (127.0.0.1) yönlendirmeleri ve alan adı çözümünü bu kadar sıkı denetlemez: evdeki
  IPTV sunucuları da yerel adreste olabilir.
- Telefon arka plandayken Android bağlantıyı kesebilir; izlerken uygulama ekranda açık kalmalıdır.
