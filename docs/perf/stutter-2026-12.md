# TV oynatma kesintileri · Aralık 2026

Öncelik sırası kod yollarına ve olası etkiye dayanıyor. Gerçek cihazda kesinti süresi veya sıklığı henüz ölçülmedi. 1 Gbit erişim hızı tek bir CDN isteğinin gecikmesini, yerel önbellek isabetini veya donanım çözücünün kare hızını göstermiyor.

## 1. Proxy ve ilk bayt

Eski `proxy.rs` içinde normal GET, oynatma listesi kontrolünden sonra akıyordu. Hazır önbellek isabeti de hızlıydı. Sorun, oynatıcının sürmekte olan ön indirmeye yetişmesiydi. `take_segment` içindeki `pending.await`, `fetch_segment` bütün gövdeyi biriktirene kadar ilk baytı bile vermiyordu. Ek bekleme o indirmenin kalan süresiydi. Üstelik gövdenin 25 saniyelik toplam süresi, veri gelmeye devam ederken bile dolabiliyordu. Başarısız ön indirmeyi normal GET izleyebiliyordu.

### Akış ve bellek düzeltmesi

Ön indirme artık okuduğu baytlarla açık yanıtı isteyen oynatıcıya devrediyor. Oynatıcı kalan parçaları geldikçe alıyor. Tekrar CDN isteği gerekmiyor. Normal GET yolunda da ilk bayt liste başlangıcı olamazsa imza kontrolü erken bitiyor. Başarılı, dizindeki tam segmentlerde Content-Length gönderilmeden akış sonuna kadar okunuyor. Boyut uygunsa ancak temiz EOF görüldüğünde önbelleğe yazılıyor. İstemci bağlantısı kapanırsa devredilen gövde bırakılıyor. Hata veya kesinti kısmi önbellek kaydı üretmiyor.

Ön indirmede başlık bekleme ve gövde okumaları ayrı ayrı 10 saniye ile sınırlı. Normal yolda ilk parça kontrolü ve dizindeki tam segmentlerin sonraki okumaları için de 10 saniye uygulanıyor. Süre her okumada yenileniyor. Yanıt başladıktan sonra sessizlik, gövde hatasıyla aktarımı kesiyor. Bu süreler yönlendirme ve tekrarları içeren uçtan uca bir süre taahhüdü vermiyor. 4xx/5xx ve kısmi yanıtlar tam segment olarak saklanmıyor. Range ve dizin dışı akışlarda ortak istemcinin 20 saniyelik sessizlik sınırı geçerli.

Android'de önceden 40 MiB hazır veri ve her ön indirme için 24 MiB'a kadar ek veri tutulabiliyordu. Dört ileri segment her yeni konumda yeniden planlanabildiğinden toplam etkin iş sayısı da büyüyebiliyordu. Şimdi hazır veri 16 MiB, tek saklama adayı 6 MiB ve eşzamanlı ön indirme sayısı iki ile sınırlı. Masaüstünde değerler 96 MiB, 24 MiB ve dört. Büyük segmentler normal yoldan akabiliyor. Bu sınırlar etkin oynatıcı isteklerini seri hale getirmiyor.

Yerel HTTP testlerinden `segment_forwards_prefix_then_errors_on_idle_without_caching` ilk parçayı gönderdikten sonra susan kaynağı, `segment_caches_only_after_eof` son parçadan önce ve sonra önbelleği kontrol ediyor.

### Ağ ve liste incelemesi

- `net.rs` akışlar için tek bir Lazy reqwest istemcisi kullanıyor. Sunucu başına sekiz boş bağlantı 45 saniye tutuluyor. Bu, eşzamanlı etkin istek sınırı değil. Bağlantı sınırı 8 saniye, okuma sessizliği sınırı 20 saniye, yönlendirme sınırı sekiz adım.
- `dns.rs` DoH sonuçlarını 60–600 saniye saklıyor ve sistem çözümleyicisine dönebiliyor. Segment önbelleği kilidi ağ beklemesi boyunca tutulmuyordu. Bu iki noktada değişiklik gerekmedi.
- Kilitli reqwest 0.12 bağımlılık ağacında HTTP/2 etkin değil. `h2` paketi Cargo.lock içinde yok. Kilit dosyasını değiştirmeden Rust ayağında HTTP/2 açılmadı. Android istemcisinin protokol seçimi ayrı. Yerel HTTP proxy üzerinden CDN bağlantısını Rust kuruyor.
- Liste gövdesi, göreli adresleri son yönlendirme adresine göre çevirmek için sınırlı boyutta tamamen okunuyor. Yeniden yazım aynı listeyi tekrar indirmiyor ve alt segmentlerin yüklenmesini beklemiyor. Canlı liste yenilemeleri ayrı HTTP istekleri. Bayt aralıklı listeler ön indirme dizinine alınmıyor.

## 2. Native VOD

Mi Stick'te 15–30 saniyelik ileri pencere, 20 MiB hedef ve 5 saniyelik geri tampon aynı bütçeyi paylaşıyordu. Uzun CDN gecikmesinde ileri rezerv küçülebiliyordu. Bayta öncelik zaten açıktı ve korundu. Yeni Media3 hedefleri aşağıda. 6 Mbit/s hızında 24 MiB yaklaşık 33,6 saniye veri tutar. Daha yüksek bit hızında süre azalır. Geri sarmada yeni istek gerekebilir.

| Katman | İleri min–maks (s) | Hedef (MiB) | Geri (s) | Başlangıç (Mbit/s) |
|---|---:|---:|---:|---:|
| Mi Stick | 30–60 | 24 | 0 | 4 |
| Android TV | 40–75 | 48 | 5 | 6 |
| Telefon | 30–60 | 35 | 5 | 6 |

- DefaultHttpDataSource ve varsayılan yeniden deneme politikası yerine tüm kaynak ve etkinliklerde ortak OkHttp kullanılıyor. Beş boş bağlantı iki dakika tutuluyor. TLS üzerinden destekleyen sunucuda HTTP/2, yerel HTTP'de HTTP/1.1 kullanılıyor. Bağlantı 10 saniye, okuma 30 saniye. Bağlantı hatasında yeniden deneme açık. Media3 medya yükleri için asgari deneme tekrarı beş. Kalıcı hataların sınıflandırması Media3'te kalıyor. Önceki istemcide her istekte yeni bağlantı kurulduğuna dair ölçüm yok.
- Başlangıç tahmini artık katmana göre açıkça veriliyor. İstatistikler de oynatıcının kullandığı ölçerden geliyor. Önceki otomatik seçimin her zaman en düşük kaliteyi seçtiği doğrulanmadı.
- Kare örnekleri sıfırlanırken temiz süre sayacı korunuyordu. Duraklama veya yeniden tamponlama sonrası erken kalite yükseltme riski vardı. Sayaç da sıfırlanıyor. Yükseltme için 60 saniyelik temiz süreye ek olarak tam 10 saniyelik pencere ve en az 100 kare gerekiyor. Varsayılan SurfaceView, donanım sınırları, Mi Stick 1080p tavanı ve çözücü başlatma hatasındaki yedek seçim korundu. Yüzey kaynaklı kare kaybı cihazda incelenmeli.

## 3. WebView canlı yayın

Bu dalda eski `bufferProfile(boolean)` düşük bellekli tüm cihazlara 15 saniye geri, 40–60 saniye ileri ve 60 MB hedef veriyordu. WebView, proxy ve çözücü birlikte belleği zorlayabilir. Eski boolean çağrıları korunarak `bufferProfile(tier, kind)` eklendi. Canlı hedefler aşağıda. hls.js asgari süre ve tam segmentler nedeniyle MB hedefini aşabilir.

| Katman | Geri (s) | İleri (s) | En fazla ileri (s) | MB |
|---|---:|---:|---:|---:|
| Mi Stick | 5 | 15 | 30 | 20 |
| Android TV | 10 | 30 | 50 | 40 |
| Mobil | 10 | 25 | 50 | 35 |
| Masaüstü | 30 | 30 | 60 | 60 |

- Tek 6 Mbit/s tahmin ve bant testi yerine canlıda otomatik başlangıç (startLevel -1), test segmenti kapalı, Stick'te 3 ve diğerlerinde 6 Mbit/s tahmin kullanılıyor. Masaüstü dışında canlı otomatik kalite oynatıcı boyutuyla sınırlı. Worker açık, deneysel progressive kapalı kaldı. Canlı hedef üçten dört hedef segment süresine çıktı. Bu, gecikmeyi bir hedef segment kadar artırabilir.
- Canlı segmentte 12 saniye ilk bayt ve 60 saniye toplam bekleme, dört zaman aşımı ve altı hata tekrarı pencerenin gerisinde kalmaya yol açabiliyordu. Yeni değerler 8 ve 20 saniye, iki ve üç tekrar. Liste ve anahtar politikaları korundu.
- Önceden ölümcül olmayan bufferStalledError ve bufferNudgeOnStall göz ardı ediliyor, 0,05 saniyelik hareket ilerleme sayılıyordu. Şimdi hls.js 0,5 saniyelik boşluk toleransı ve 0,1 saniye artışla en çok dört küçük sarma deniyor. Bu olaylarda iki saniyelik kontrolde tek küçük sarma ilerleme sayılmıyor. Altı saniye sonra önce tampon boşluğu kontrol ediliyor. İlk müdahalede süren indirme korunuyor. Pencere kaçtıysa veya sorun sürüyorsa canlı eşleme noktasına dönülüyor. Üç müdahale sonrası hata yolu devreye giriyor.
- Bu ayarlar Player.tsx üzerinden açılan HlsPlayer için geçerli. Paket 12 içindeki `web/src/tvapp/Player.tsx` kendi hls.js örneğini oluşturuyor. Bu yapılandırma ve kurtarma davranışı o oynatıcıya aktarılmadı.

## Cihaz doğrulaması

Aynı sağlayıcı, içerik ve ağda eski ve yeni sürümü hem 1 GB Mi Stick hem Android TV üzerinde karşılaştırın. Soğuk açılış, ileri ve geri sarma, kanal geçişi ve en az 20 dakika kesintisiz oynatma deneyin.

1. VOD için `adb logcat -s OzPlayer` ile cihaz katmanı, ilk kare süresi, sarma süresi ve kalite değişimlerini kaydedin. Her denemede duraklama sayısı ve toplam süresini ayrıca ölçün. Tampon doluyken kare kaybı ile boş tamponu ayırın.
2. `adb shell dumpsys meminfo com.ozgurceizle.app` ile başlangıç, kararlı oynatma ve art arda geçişlerden sonraki PSS değerlerini karşılaştırın. WebView işleyicisini de izleyin. Bayt hedefleri toplam süreç belleğini sınırlamaz.
3. Canlı yayında kısa tampon boşluğu, geç gelen segment, ağ kesilip geri gelmesi ve kullanıcı duraklatması deneyin. Canlı uçtan uzaklığı, kendiliğinden toparlanmayı ve tekrar tekrar sarma olup olmadığını kontrol edin.
4. Doğrudan URL ve yerel proxy ile aynı çok seviyeli kaynağı karşılaştırın. Önbellek isabetleri yerel aktarım hızını CDN hızından yüksek gösterebilir. Kalite artışından hemen sonra gelen kesintileri ayrıca kaydedin.
