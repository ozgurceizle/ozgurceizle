# 10 Neon: TV arayüz araştırması ve uygulanabilir tasarım şartnamesi

## Context
Project: Özgürce İzle, Tauri v2 film/dizi/canlı TV uygulaması (Rust backend `src-tauri`, web arayüz `web/src`, Android TV + Mi TV Stick).
We are building a brand-new TV edition in SolidJS under `web/src/tvapp/`, replacing the React/Astryx TV UI. Read `.team/PLAN-TV.md` first; it is the source of truth.

The user's complaints:
- the TV app is heavy and laggy;
- remote navigation is not fluid;
- the player stutters;
- there is no settings page on TV.

The user wants it to flow like butter with minimum memory. Target device: Xiaomi Mi TV Stick (1 GB RAM, weak GPU, 1080p output) and Android TV.

## Your task
Write `.team/tv-design.md`, a concrete, implementation-ready design spec for the TV edition, grounded in research. Delegate research to your own sub-agents.

**1. Research (short, cited).** Cover Netflix TV, Google TV, Apple TV app (tvOS), Prime Video TV, Disney+, Android TV Leanback / Compose for TV guidelines and Samsung/LG 10-foot UI guidelines.
- Focus behavior: scale vs. outline, focus memory per row, how rows scroll (fixed focus position vs. moving focus).
- Layouts: hero/featured area, rails, side nav.
- Detail page structure, season/episode pickers, search with on-screen keyboard, settings screens.
- Player overlay layout and remote mapping.
- Safe areas (overscan), minimum text sizes at 3 m, contrast.
- Performance tricks these apps use on low-end hardware.

**2. Spec** (the main part; must be directly codable by an engineer without guessing).
- **Design tokens.** Exact colors (hex), type scale (px at 1920×1080 with rem mapping), spacing scale, radii, focus ring/scale values, motion durations/easings.
  - Only transform/opacity animation.
  - No blur, no backdrop-filter, no animated box-shadow.
- **Global layout.**
  - Viewport 1920×1080 design canvas scaled to the actual screen.
  - Safe area 48 px horizontal / 27 px vertical.
  - Collapsible left nav: icon rail ↔ labels.
- **Each screen, with a pixel layout** (ASCII wireframe + measurements): Profil seçimi, Ana sayfa (vitrin + raflar), Filmler, Diziler, Canlı TV (kanal listesi + grup), Arama (ekran klavyesi + sonuçlar), Detay (film; dizi with seasons/episodes; kaynak seçimi), Ayarlar (sections below), and the player overlay (VOD and live).
- **Focus model per screen**, using our engine's model: a screen is rows of items, ←/→ within a row, ↑/↓ between rows, each row remembers its column.
  - Specify the row list per screen, what Back does on each screen, and what happens at edges (← at column 0 opens the nav).
- **States.** Loading as skeletons (static, no shimmer animation), empty, error, offline.
- **Settings sections.** Kaynaklar (sağlayıcıları aç/kapa), Oynatma (varsayılan kalite, tampon profili: Otomatik/Hafif/Dengeli/Yüksek, otomatik sonraki bölüm), Altyazı (dil, boyut, arka plan), Görünüm (animasyonları azalt), Ebeveyn kilidi, Depolama (önbelleği temizle), Hakkında (sürüm, güncelleme).
  - Specify the control types: toggle row, choice row opening a side list, action row.
- **Copy.** All user-facing text in Turkish, natural and short.
- **Perf budget.**
  - Poster size w342, hero w1280.
  - Max cards in DOM per rail = visible + 3 each side.
  - Rails virtualized vertically.
  - No image work for offscreen items.

Keep it to what we can build; no features that need data we do not have.

## You own (only edit these)
`.team/tv-design.md` (create it). Read anything in the repo; do not edit code.

## Acceptance criteria
- `.team/tv-design.md` exists with sections: Araştırma özeti (with source links), Tokenlar, Yerleşim, Ekranlar (every screen above), Odak haritası, Durumlar, Ayarlar, Oynatıcı katmanı, Performans bütçesi.
- Every screen has measurements and a focus map. No "TBD".

## Quality bar
A real 10-foot design system, not generic dark UI slop. Deliberate type and spacing, high-contrast focus that is obvious from 3 m, calm and cinematic. You may delegate to your own agents for research or review.

## Report (end your final message with this)
Status: done|partial|blocked. Files changed. Key decisions. Open questions.
