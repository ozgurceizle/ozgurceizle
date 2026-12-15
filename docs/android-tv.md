# Android TV ve Mi Stick

## Kumanda

| Ekran | Tuş | İşlem |
|---|---|---|
| Raf | OK | İçerik detayını açar |
| Raf | OK basılı | 550 ms sonra doğrudan oynatır |
| Dizi detayı | Bölümler | Sezon seçimine gider. Uzun sezonlarda 20 bölümlük aralık seçilebilir |
| Oynatıcı, kontroller kapalı | OK | Duraklatır veya devam eder |
| Oynatıcı, kontroller kapalı ya da odak oynat düğmesinde | Sol / sağ | Hedef zamanı gösterir. Tuş bırakıldığında sarar |
| Oynat düğmesi | Aşağı | Alt seçeneklere geçer |
| Oynatıcı | Geri | Önce görünür kontrolleri gizler, ardından oynatıcıdan çıkar |

## Mimari

TV kataloğu React ve Astryx ile WebView içinde çalışır. İlk açılışta varsa son kayıtlı katalog gösterilir ve sağlayıcılar arka planda yenilenir. Arama ve katalog istekleri birbirini geçersiz kılmaz. Kumanda kullanılırken yeni meta veri ve yaş işareti taramaları bekler.

Android TV film ve dizi oynatımında Media3 kullanır. TV kumandası PlayerActivity içinde yönetilir. Android, televizyon modunda layout-television kaynağını seçer. Otomatik kalitede düşük bellekli cihazlarda 1080p tercih sınırı uygulanır. Bu ayar tek çözünürlüklü bir yayını dönüştürmez. 16–32 MiB tampon hedefi yalnızca medya yükleyicisi içindir. Uygulamanın toplam bellek sınırı değildir.

İncelenen Google örnekleri [JetStream oynatıcı](https://github.com/android/tv-samples/blob/main/JetStreamCompose/jetstream/src/main/java/com/google/jetstream/presentation/screens/videoPlayer/VideoPlayerScreen.kt) ve [film detayı](https://github.com/android/tv-samples/blob/main/JetStreamCompose/jetstream/src/main/java/com/google/jetstream/presentation/screens/movies/MovieDetailsScreen.kt).

## Gezinme ölçümü

Masaüstü Edge, 1280 × 720, Vite geliştirme sunucusu, `/?tv&n=600` ve sahte TMDB verisiyle ilk rafta 100 ms aralıkla 10 sağ ve 10 sol hareketi denendi. Her keydown işlenirken çağrılan getBoundingClientRect sayısı ölçüldü. Tarayıcının sonraki karede yaptığı çizim bu ölçüme dahil değildir.

| Ölçüm | 6228492 | TV değişiklikleri |
|---|---:|---:|
| Ekran ağacındaki raf kartı | 138 | 74 |
| 20 tuşta konum ölçümü | 11.760 | 1.320 |
| Odak değişimi | 20 | 20 |
| İlk karta geri dönüş | Evet | Evet |

Dikey gezinmede en alt raftan yukarı çıkarken sabit menüyle aynı hizaya gelen kartlar menü öğesi sayılıyordu. Menü artık kendi işaretiyle tanınıyor. Aynı katalogda dokuz rafın tamamı iki yönde sırayla geçildi ve ilk rafın ardından üst menüye ulaşıldı.

## Fiziksel cihazda doğrulama

Bu adımlar henüz fiziksel cihazda uygulanmadı. Aynı cihaz, içerik, ağ ve kalite tercihiyle eski ve yeni sürümü karşılaştır.

1. Soğuk açılışta ve önbellek doluyken ilk OK ile profil seçilebildiğini kontrol et.
2. En az altı raf geç. Detay açıp Geri ile aynı karta dön. Arama sürerken ana sayfaya geç.
3. Uzun bir sezonda aralık değiştir. Bir bölüm başlat, ilerle, geri dön ve kaldığın yerden sürdür.
4. On dakika oynat. Uzun sarma, kaynak değişimi, altyazı ve sonraki bölümü dene. İlk kare süresini ve yeniden tamponlama sayısını kaydet.
5. Beş açma ve kapatma döngüsü boyunca işlem belleğini karşılaştır. WebView ve video çözme performansını ayrı değerlendir.
