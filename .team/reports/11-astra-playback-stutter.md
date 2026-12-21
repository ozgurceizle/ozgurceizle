## Status: partial

Donmaya yol açabilecek üç somut kod yolu düzeltildi. Kotlin derlemesi, Rust ve web testleri geçti. Gerçek cihaz doğrulaması ve depo genelindeki biçim kontrolü henüz tamamlanmadı.

### Bulunan nedenler — etki sırasıyla

| Öncelik | Neden | Düzeltme |
|---|---|---|
| 1 | Proxy, devam eden ön indirmeyi segment tamamen inene kadar bekliyordu. | Gelen baytlar doğrudan oynatıcıya aktarılıyor. 10 saniyelik sessizlik sınırı ve tamamlanınca önbellekleme eklendi. |
| 2 | Mi Stick'te kısa ileri tampon ve proxy bellek tüketimi. | Native tampon 30–60 saniye, 24 MiB oldu. Android proxy önbelleği 40 MiB'tan 16 MiB'a indirildi. |
| 3 | Canlı yayında küçük düzeltme hareketleri gerçek oynatma ilerlemesi sayılıyordu. | Stall ve nudge olaylarına özel, sınırlı kurtarma mekanizması eklendi. |
| 4 | Native kalite koruması tamponlama süresini temiz oynatma sayabiliyordu. | Kalite yükseltme sayacı ve kare örnekleme kontrolü düzeltildi. |

Native oynatıcı ayrıca ortak OkHttp istemcisine geçirildi. HTTP/2 destekli bağlantılar, bağlantı havuzu, medya yükleri için beş yeniden deneme ve katmana göre başlangıç bant genişliği tahmini eklendi.

### Değiştirilen dosyalar

- `src-tauri/src/proxy.rs`
- `src-tauri/gen/android/app/build.gradle.kts`
- `src-tauri/gen/android/app/src/main/java/com/ozgurceizle/app/PlayerActivity.kt`
- `web/src/player/HlsPlayer.tsx`
- `web/src/player/playerUtils.ts`
- `web/src/player/deviceProfile.ts` — yeni
- [docs/perf/stutter-2026-12.md](docs/perf/stutter-2026-12.md) — bulgular, gerekçeler ve cihaz test planı

### Doğrulama

| Komut | Sonuç |
|---|---|
| `cargo fmt --check` | ❌ Kapsam dışındaki altı dosyada biçim farkı |
| `cargo clippy --all-targets --locked -- -D warnings` | ✅ Geçti |
| `cargo test --lib --locked` | ✅ 258 geçti, 24 ignored |
| `npm run typecheck` | ✅ Geçti |
| `npx vitest run` | ✅ 310 geçti |
| `gradlew :app:compileUniversalDebugKotlin` | ✅ Geçti |

Yeni Rust testleri ilk parçanın gövde tamamlanmadan iletilmesini, sessizlikte hata oluşmasını ve yalnızca tamamlanmış segmentlerin önbelleğe alınmasını doğruluyor.

### Bilinen sorunlar ve riskler

- Paket 12'nin yeni `tvapp/Player.tsx` dosyası bağımsız hls.js kullanıyor. Dosya sahipliği nedeniyle buraya müdahale edilmedi. Yeni canlı yayın ayarları mevcut `HlsPlayer.tsx` yolunda geçerli.
- Rust HTTP/2 desteği kilit dosyası değişikliği gerektirdiğinden etkinleştirilmedi.
- Cargo çalıştırması `src-tauri/gen/schemas/acl-manifests.json` dosyasını yeniden üretti. Otomatik onay incelemesi, başka değişiklikleri silebileceği gerekçesiyle geri alma işlemini reddetti. Üretilen fark çalışma alanında kaldı.
- Canlı yayın tamponunun artırılması gecikmeyi yaklaşık bir segment artırabilir.

### Gerçek cihazda kontrol edilmesi gerekenler

Mi Stick ve Android TV'de aynı içerikle en az 20 dakikalık oynatma, kanal değiştirme, ileri-geri sarma, bellek tüketimi ve kare kaybı karşılaştırılmalı.

```bash
adb logcat -s OzPlayer
adb shell dumpsys meminfo com.ozgurceizle.app
```

**Kod seviyesindeki bekleme sorunları giderildi. Donmanın tamamen ortadan kalktığı henüz gerçek cihazda doğrulanmadı.**