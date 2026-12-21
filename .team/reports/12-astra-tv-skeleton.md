SolidJS TV iskeleti hazır. Profil seçimi, kumanda navigasyonu, sanallaştırılmış raflar, katalog ekranları, detay, oynatıcı ve Ayarlar çalışıyor.

**[TV sürümünü aç](http://127.0.0.1:1420/?tv)** · Geliştirme sunucusu açık.

## Paket 12 raporu

**Status: partial** — Tüm otomatik kabul kontrolleri geçti. Android cihaz doğrulaması ve native oynatıcının bazı ayarları açık kaldı.

### Değişen dosyalar

- `web/src/main.tsx`, `desktopMain.tsx`
- `web/src/tvapp/` altında odak motoru, testler, ekranlar, oynatıcı, veri adaptörleri, CSS ve README
- `vite.config.ts`, `package.json`
- `scripts/tv-smoke.mjs`

Eski giriş dosyasının içeriği birebir korundu. Mevcut React bileşenlerine, Rust ve Kotlin dosyalarına dokunulmadı.

### Paket boyutları

Ham üretim çıktıları:

| Parça | Boyut |
|---|---:|
| `boot-D_qhDJgT.js` | 8,62 KB |
| `focus-C9yXAWTb.js` | 23,36 KB |
| `App-D08u6GPs.js` — Solid TV | 47,81 KB |
| **TV toplam statik JS grafiği** | **93,16 KB** |
| `desktopMain-BIpfExM8.js` | 42,79 KB |
| `react-U2PukS_2.js` | 491,63 KB |
| `desktopMain-DhxPCpfC.css` | 431,27 KB |
| `hls-HNGaK7nx.js` — dinamik | 397,36 KB |

TV statik grafiğinde React, Astryx ve hls.js bulunmuyor. Bu ayrımın bozulmasını engelleyen derleme kontrolü de eklendi.

### Doğrulama

| Komut | Sonuç |
|---|---|
| `npm run typecheck` | ✅ Geçti |
| `npx vitest run` | ✅ 310/310 test |
| `npm run build` | ✅ Geçti |
| `npm run doctor` | ✅ 0 hata, 2 uyarı |
| `npm run tv:smoke` | ✅ Geçti |

Playwright ile profil, raflar, detaydan aynı karta dönüş, ayar kalıcılığı, yedi menü ekranı ve çıkış onayı doğrulandı. Masaüstü ve klasik TV profil ekranları da kontrol edildi.

### Bilinen riskler ve dışarıda gereken işler

- Mi TV Stick üzerinde RAM, FPS ve gerçek yayın performansı henüz ölçülmedi.
- Native köprü altyazı boyutunu desteklemiyor. Otomatik geçiş kapatıldığında native bölüm seçici de devre dışı kalıyor. Tam destek için Paket 11 tarafında değişiklik gerekiyor.
- Mevcut ayar şemasında bulunmayan otomatik geçiş, altyazı dili ve azaltılmış hareket tercihleri ayrı `ozgurceizle.tvPreferences.v1` anahtarında tutuluyor.
- Masaüstünde genel önbellek temizleme komutu bulunmadığından katalog, avatar ve içerik bilgisi önbellekleri temizleniyor.
- Gerçek sağlayıcılar ve Android native oynatma cihaz üzerinde doğrulanmadı.

**Paket 13**, görsel tasarım ve ekran iyileştirmelerine mevcut `tvapp/` üzerinden başlayabilir.