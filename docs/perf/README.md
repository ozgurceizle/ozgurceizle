# Oynatıcı performans ölçümü (bench)

Oynatıcı cihaz başına yeniden tasarlanmadan **önce** ve **sonra** aynı düzenekle ölçmek için.
Gerçek arayüz sürülür (profil seçimi → film → oynat; Canlı TV → kanal → CH), yayınlar yerel ve belirlenimcidir.

## Ne ölçülür

| Metrik | Nasıl |
| --- | --- |
| TTFF | Oynatmayı başlatan son eylem → yeni kaynağın ilk sunulan karesi (`requestVideoFrameCallback`) |
| Kanal değiştirme | Canlı oynatıcıda PageDown (kumandada CH) → yeni kanalın ilk karesi; istenen kanalın değiştiği doğrulanır |
| Girdi → çizim | ArrowRight / ArrowLeft / Enter (TV, masaüstü) ya da dokunma (telefon) → sonraki çizim; medyan ve p95. Event Timing (≥16 ms) JSON'da |
| Düşen kare % | 60 sn girdisiz izlemede `getVideoPlaybackQuality` farkı |
| Takılma | Aynı pencerede başlayan `waiting` sayısı ve toplam süresi |
| Uzun görev | Long Tasks API, adet ve toplam ms |
| JS heap | CDP `Runtime.getHeapUsage` (pencere sonu) |
| Tampon | Pencere sonunda ileri / geri tampon (sn) |
| React commit | 10.–40. sn arası, girdi yokken commit sayısı (DevTools kancası taklidiyle) |
| Soak (isteğe bağlı) | `--soak <dk>`: uzun izlemede takılma, düşen kare, GC sonrası heap büyümesi |

Profiller: `desktop` (1920×1080), `androidtv` (1280×720, TV UA, CPU 4×), `mistick` (TV UA, CPU 8×, medya ağı 12 Mbps / 40 ms), `mobile` (390×844, dokunma, telefon UA, CPU 4×). Her profil varsayılan 3 koşu, rapor medyandır.

## Çalıştırma

```sh
npm run bench:media                     # bir kez: yerel HLS (ffmpeg gerekli, ~1,5 dk, ~470 MB, gitignore'da)
npm run bench -- --label baseline       # 4 profil × 3 koşu (~25 dk); Vite açık değilse kendisi açar
npm run bench -- --label after --profiles desktop,mistick --runs 3
node scripts/bench/compare.mjs docs/perf/baseline.json docs/perf/after.json --out docs/perf/diff.md
npm run bench -- --label soak --profiles mistick --runs 1 --soak 20
```

Diğer seçenekler: `--window 60` (sn), `--switches 3`, `--headed`, `--app http://127.0.0.1:1420`, `--port 8787`.
Chromium: `%LOCALAPPDATA%\ms-playwright\chromium-1243` (indirilmez); başka yol için `BENCH_CHROME`.
Yayın sunucusu tek başına: `node scripts/bench/serve.mjs` → uygulama `http://127.0.0.1:1420/?bench=http://127.0.0.1:8787`.

Oynatıcı arayüzü değişince yalnızca `scripts/bench/drive.mjs` güncellenir (seçiciler rol/ad/metinle yazılı).
Raporda ölçülen oynatıcı dosyalarının git blob özeti bulunur; `compare.mjs` hangi dosyaların değiştiğini yazar.

## Sınırlar (önemli)

- **CPU kısma bir Mi Stick'in yerini tutmaz.** `Emulation.setCPUThrottlingRate` yalnızca sayfanın ana iş parçacığını yavaşlatır; video çözme (donanım), GPU birleştirme, bellek baskısı ve termal kısma gerçekteki gibi değildir. Masaüstü GPU'su videoyu rahat çözdüğü için **düşen kare % burada iyimserdir**. Sonuçları cihazlar arası değil, **aynı profilde önce/sonra** karşılaştırın.
- **Android TV'deki yerel oynatıcı (Kotlin `PlayerActivity`, Media3/ExoPlayer) bu bench'in kapsamında değildir.** Tarayıcıda `OzgurceizlePlayer` köprüsü yoktur, her profil web oynatıcısını (hls.js) ölçer.
- Uygulama Vite **geliştirme** kipinde çalışır (React dev derlemesi, StrictMode): mutlak süreler sürüm paketinden yüksektir; karşılaştırma için tutarlıdır.
- Kısıtlar uygulama açıldıktan sonra uygulanır (açılış süresi ölçülmez). Ağ kısıtı yalnızca medya sunucusundadır.
- Yerel dışı ağ istekleri (afiş, TMDB, YouTube) kesilir; bu yüzden ekranlar görselsizdir.

## Gerçek cihazda elle ölçüm (adb)

```sh
adb connect <tv-ip>:5555
adb shell dumpsys gfxinfo com.ozgurceizle.app reset      # sayaçları sıfırla, sonra 60 sn izle
adb shell dumpsys gfxinfo com.ozgurceizle.app            # "Janky frames", 50/90/95/99. yüzdelik kare süreleri
adb logcat -c && adb logcat -v time | findstr /i "ExoPlayerImpl PlayerActivity"   # oynatıcı olayları (EventLogger açıksa renderedFirstFrame da görünür)
adb shell dumpsys meminfo com.ozgurceizle.app            # bellek (PSS), uzun izlemenin başında ve sonunda
adb shell top -m 5 -d 2 | findstr ozgurceizle            # CPU
```

TTFF ve kanal değiştirme için: OK/CH tuşuna basılan an (logcat `KeyEvent` / uygulama logu) ile `renderedFirstFrame` arasındaki fark; her ölçümü 3 kez tekrarlayıp medyanı alın. Web oynatıcısını cihazda incelemek için `chrome://inspect` ile WebView'e bağlanıp Performance sekmesi kullanılabilir.
