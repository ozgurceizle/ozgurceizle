**Status: done**

5 yeni sağlayıcı eklendi. 10 farklı yapımda canlı arama, katalog, bölüm listesi ve video akışı doğrulandı.

**Commit** `92f0a34` · `ekip/yeni-dizi-saglayicilar`

Push yapılmadı. Çalışma dizini temiz.

### Eklenen sağlayıcılar

| Provider ID | Site | Tür | Canlı doğrulama | Akış sunucusu |
|---|---|---|---|---|
| `nowtv` | nowtv.com.tr | Yerli dizi | Yeraltı 27 bölüm, Kıskanmak 33 bölüm | `tdywsbbzdx.erbvr.com` |
| `trtcocuk` | trtcocuk.net.tr | Çizgi film | Rafadan Tayfa 107 bölüm, İbi 106 bölüm | `cdn-v.pr.trt.com.tr` |
| `minikago` | minikago.com.tr | Çizgi film | Alpman 9 bölüm, Altın Öğütler 5 bölüm | `minikago-vod.ercdn.net` |
| `kika` | kika.de | Yabancı dizi | Gong! 10 bölüm, Die Pfefferkörner 232 bölüm | `kika-progressive.ard-mcdn.de`, `ndr-progressive.ard-mcdn.de` |
| `arddoku` | ardmediathek.de | Belgesel | Erlebnis Erde 143 bölüm, Weltspiegel Doku 28 bölüm | `wdr-progressive.ard-mcdn.de`, `pdodswr-a.akamaihd.net` |

HLS kaynaklarında gerçek TS segmenti, MP4 kaynaklarında `ftyp` başlığı doğrulandı.

### Denenen ve elenen siteler

| Site | Eleme nedeni |
|---|---|
| İzle7 / Kanal 7 | Dailymotion akışı Rust istemcisinde sürekli HTTP 403 verdi. |
| TRT 1, TRT 2, TRT Belgesel | İncelenen bölümlerde YouTube embed kullanılıyor. |
| TRT Avaz | MP4 bulundu ancak tam bölüm arşivi doğrulanamadı. |
| Diyanet TV, ÇizgiFilm.tv | YouTube oynatıcısı kullanılıyor. |
| TRT Diyanet Çocuk | Tabii platformuna yönlendiriyor. |
| Minika Çocuk | İki ayrı numaralı dizi doğrulanamadı. |
| Cartoon Network Türkiye | Yayıncı bilgilerine yönlendiriyor. |
| Anizle | Bağlantı sıfırlandı. |
| Animeler.net | TürkAnime’ye yönlendiriyor. |
| Cizgifilmizle.com | Park edilmiş alan adı. |
| A2 TV | TLS sertifika hatası. |

### Değişen dosyalar

- `src-tauri/src/providers/` altında 5 yeni Rust sağlayıcısı ve 5 gerçek HTML/JSON test dosyası
- `src-tauri/src/providers/mod.rs`
- `src-tauri/src/aggregator.rs`
- `src-tauri/examples/massprobe.rs`

Toplam **13 dosya, 1.286 satır** eklendi. Web, Android, proxy ve mevcut sağlayıcıların kodlarına dokunulmadı.

### Test sonuçları

| Komut | Sonuç |
|---|---|
| `cargo fmt --check` | ✅ Geçti |
| `cargo clippy --all-targets --locked -- -D warnings` | ✅ Geçti |
| `cargo test --lib --locked` | ✅ 268 başarılı, 0 başarısız, 29 ignored |
| Beş yeni `#[ignore]` canlı testi | ✅ 5/5 başarılı |
| `git diff --cached --check` | ✅ Geçti |

### Bilinen riskler

- KiKA ve ARD Doku Almanca yayın yapıyor. Türkçe ses ve altyazı doğrulanmadı.
- KiKA’da bazı içerikler bölgesel yayın kısıtlamasına sahip.
- ARD’nin sezonsuz belgesel arşivleri yayın tarihine göre tek sezonda sıralanıyor.
- Minika GO’da numarasız özel bölümler ve tanıtımlar hariç tutuluyor.
- Canlı doğrulama medya baytlarına kadar gerçekleştirildi. Masaüstü oynatıcıda görsel izleme testi yapılmadı.
- Çalışma yalnızca belirtilen worktree ile sınırlandırıldığı için harici Beyin dosyası güncellenmedi.