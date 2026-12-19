# Player yenilemesi — tek motor, cihaza özel üç arayüz

Lider: Claude. Ekip: Opus alt ajanları (Claude Agent), Neon (agy). Kaynak istek: kullanıcının 5 bölümlük önerisi
(TV/mobil/PC arayüzü, performans profilleri, canlı yayın, ek özellikler, hedef metrikler).
Sıra: **önce Mi Stick + Android TV**, sonra mobil, sonra masaüstü. Çalışan özellikler bozulmaz.

## Mimari (mevcut, korunacak)
- Film/dizi: Android'de (TV ve telefon) native Media3 `PlayerActivity.kt`; masaüstünde web `player/HlsPlayer.tsx`.
- Canlı TV: her cihazda web `Player.tsx` → `HlsPlayer.tsx` (Android'de WebView içinde).
- Cihaz: `MainActivity.kt` UA'ya `OzgurceizleTV`/`OzgurceizleMobile` ekler; `tv.ts` `isTv`/`isAndroid`.
- Kumanda: web `tv.ts` (capture) → `HlsPlayer` kısayolları → `Player.tsx` → `useLiveKeys.ts`; native `dispatchKeyEvent`.

## Ortak sözleşmeler
### Cihaz katmanı — `web/src/player/deviceProfile.ts` (yeni, B yazar)
```ts
export type DeviceTier = 'mistick' | 'androidtv' | 'mobile' | 'desktop';
export function detectDeviceTier(env?: {ua: string; deviceMemory?: number; cores?: number; tvLayout: boolean; coarsePointer: boolean}): DeviceTier;
export const deviceTier: DeviceTier;            // modül yüklenirken bir kez
export interface PlayerUiProfile { hideDelayMs: number; controlScale: 'large'|'touch'|'compact'; menuPlacement: 'side'|'sheet'|'popover'; thumbnails: 'off'|'light'|'full'; heavyEffects: boolean }
export function uiProfile(tier: DeviceTier): PlayerUiProfile; // TV 5000, mobil 3000, PC 2500
```
TV ayrımı: `mistick` = TV ve (deviceMemory ≤ 2 veya cores ≤ 4 veya ekran ≤ 1280 genişlik fiziksel); diğer TV `androidtv`.
### Tampon — `bufferProfile(tier, kind: 'vod'|'live')` (`playerUtils.ts`)
| tier | ileri | geri | MB |  canlı |
|---|---|---|---|---|
| mistick | 15 | 5 | 20 | ileri = liveSync, geri 5, 20 MB |
| androidtv | 30 | 10 | 40 | geri 10 |
| mobile | 25 | 10 | 35 | geri 10 |
| desktop | 60 | 30 | 100 | geri 30 |
Native karşılığı (PlayerActivity): mistick 15/30 s, 20 MB; androidtv 30/50 s, 40 MB; telefon 25/50 s, 35 MB.
Bunlar başlangıç değerleri; ölçümle (docs/perf) doğrulanır.
### Kalite koruması — `web/src/player/qualityGuard.ts`
Her 2 s `getVideoPlaybackQuality()`; 10 s pencerede düşen kare > %5 ise `hls.autoLevelCapping` bir basamak düşür,
60 s temiz oynatmada bir basamak geri aç. Native: `AnalyticsListener.onDroppedVideoFrames` ile aynı mantık (`setMaxVideoSize`).
### Codec — `web/src/player/codecSupport.ts`
`MediaSource.isTypeSupported` + `mediaCapabilities.decodingInfo` ile seviye filtresi (HEVC/AV1/4K desteklenmiyorsa ele).

## İş paketleri ve dosya sahipliği
| # | Sahip | Konu | Dosyalar | Durum |
|---|---|---|---|---|
| 00 | Opus | Ölçüm aracı + önce-ölçümü | scripts/bench/**, docs/perf/**, devMock.ts (bench), package.json | çalışıyor |
| 01 | Opus | Native TV/Mi Stick (Kotlin) | PlayerActivity.kt, res/**, nativePlayer.ts | çalışıyor |
| 02 | Opus | Web motor: cihaz katmanı, tampon, kalite, codec, canlı tampon, auto-hide | deviceProfile.ts, qualityGuard.ts, codecSupport.ts, playerUtils.ts, useAutoHide.ts, HlsPlayer.tsx (motor bölümü) | önce-ölçümünden sonra |
| 03 | Neon | Canlı UI bileşenleri: kanal logolu açılış, şu an/sonra bandı | player/LiveBanner.tsx, player/liveBanner.module.css (yeni) | çalışıyor |
| 04 | Claude | Akıllı devam (history.ts), Player.tsx canlı entegrasyon (logo, banner) | history.ts, Player.tsx | |
| 05 | Opus | Web TV kumanda UX: Yukarı=ses/altyazı, Aşağı=bölüm/kanal, basılı hızlanan sarma, canlı DVR | HlsPlayer.tsx (kısayollar), tv.ts | 02'den sonra |
| 06 | Opus+Neon | Mobil: parlaklık/ses kaydırma, kilit, yön kilidi, PiP, native telefon jestleri | usePlayerGestures.ts, HlsPlayer, PlayerActivity.kt | 05'ten sonra |
| 07 | Neon+Opus | Masaüstü: sinema modu, yarı saydam çubuk, 2.5 s | HlsPlayer, Player.tsx, css | 06'dan sonra |
| 08 | Opus | Ekler: diyalog güçlendirme ayrı, sonraki bölüm ön-hazırlık, teşhis (FPS/bitrate), native uyku/altyazı ofseti | audioGraph.ts, PlaybackStats.tsx, Player.tsx, PlayerActivity.kt | |
| 09 | Claude | Sonra-ölçümü, karşılaştırma, doğrulama, rapor | docs/perf | |

Aynı anda iki paket aynı dosyaya dokunmaz. Her tur öncesi commit.

## Doğrulama
`npx tsc`, `npx vitest run` (başlangıç: 296 test geçiyor), `npm run build`, native için Gradle Kotlin derlemesi,
`npm run bench` önce/sonra karşılaştırması. Gerçek Mi Stick ölçümü cihazda yapılmalı (docs/perf/README.md).
