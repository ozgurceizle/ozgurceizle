**Status: partial — 4 yeni çalışan film sağlayıcısı eklendi.**

Commit `42815d5` oluşturuldu. Dal temiz, push yapılmadı.

### Canlı doğrulama

| Sağlayıcı | Site | Tür | Doğrulanan içerik ve akış |
|---|---|---|---|
| `filmanya` | filmanya.com | Film | Matrix, Bir Uzay Serüveni · Vidmoxy → myimgbox.org · HLS + TS |
| `filmizleyin` | filmizleyin.net | Film | Odyssey, Bone Lake · vd1.okcdn.ru · HLS + TS |
| `filmcix` | filmcix.com | Film | Matrix, Batman (1989) · vmpx.online · HLS + TS |
| `blender` | video.blender.org | Film | Spring, Sintel · MP4 HTTP 206 + `ftyp` |

Dördünde de arama, popüler liste, detay ve en az bir gerçek oynatılabilir akış doğrulandı.

### Çözücüler ve elenen siteler

- **Vidmoxy:** İç içe iki JavaScript paketini açan ortak çözücü eklendi. Gerçek oynatıcı örneğiyle test edildi.
- **RapidVid:** `_p8` desteği zaten ortak `net.rs` içindeydi. Filmanya’daki denenen üç bağlantı HTTP 404 döndürdü.
- **VK:** Filmizleyin’de incelenen 11 film OK.ru kullanıyordu. VK Video HTTP 429 döndürdüğü için yeni çözücü doğrulanamadı.
- **fullfilmizlede.com:** PlayTurka şifreli API yanıtı nedeniyle elendi.
- **hdfilmcehennemi.land:** SetPlay bağlantısı HTTP 404 döndürdü.

### Değişen dosyalar

- `src-tauri/src/providers/` altında dört sağlayıcı ve beş test örneği
- `providers/mod.rs`, `aggregator.rs`, `net.rs`
- `examples/massprobe.rs`

Toplam 13 dosya, 780 satır eklendi.

### Test sonuçları

| Komut | Sonuç |
|---|---|
| `cargo fmt --check` | ✅ |
| `cargo clippy --all-targets --locked -- -D warnings` | ✅ |
| `cargo test --lib --locked` | ✅ 269 geçti, 29 atlandı |
| Dört sağlayıcının `--ignored` canlı testleri | ✅ 4/4 |
| `git diff --cached --check` | ✅ |

**Bilinen riskler:** Filmanya’nın RapidVid kaynakları ve FilmCix’in bazı film bağlantıları çalışmayabiliyor. Blender alternatif bir açık film kataloğu ve Türkçe ses garantisi bulunmuyor. İstenen dört sağlayıcı hedefine ulaşıldı ancak VK, PlayTurka ve SetPlay çözücüleri tamamlanmadı.