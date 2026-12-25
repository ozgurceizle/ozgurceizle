//! Menü çubuğu (tray) göstergesi: süren indirmelerin yüzdesi. Sol tık simgenin altında
//! indirme panelini açar (afiş, ilerleme, boyut, kalan süre; `web/src/DownloadsPanel.tsx`),
//! sağ tık "Aç / Çık" menüsünü. Pencere ✕ ile kapatılsa da indirme sürerken uygulama
//! çalışmaya devam eder; buradan geri açılır. Panel açıkken simge, macOS'un kendi
//! menü çubuğu öğeleri gibi vurgulu (seçili) görünür.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalPosition, Manager, Position, Rect, Size, WebviewUrl,
    WebviewWindowBuilder, WindowEvent,
};

use tauri::utils::config::WindowEffectsConfig;
use tauri::window::{Effect as WindowEffect, EffectState as WindowEffectState};

use crate::download::DownloadManager;

const PANEL: &str = "tray-panel";
const TRAY: &str = "downloads";
const PANEL_WIDTH: f64 = 360.0;

/// Son yoklamada süren indirme var mıydı (pencere kapatma olayı eşzamanlı okur).
static ACTIVE: AtomicBool = AtomicBool::new(false);

pub fn keep_running() -> bool {
    ACTIVE.load(Ordering::Relaxed)
}

pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Simgenin vurgusu: panel açıkken açık, kapanınca kapalı (macOS'ta sistem hapı / cam görünümü).
fn set_highlight(app: &AppHandle, on: bool) {
    #[cfg(target_os = "macos")]
    if let Some(tray) = app.tray_by_id(TRAY) {
        let _ = tray.with_inner_tray_icon(move |inner| {
            let (Some(item), Some(mtm)) = (inner.ns_status_item(), objc2::MainThreadMarker::new())
            else {
                return;
            };
            if let Some(button) = item.button(mtm) {
                button.highlight(on);
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, on);
}

fn hide_panel(panel: &tauri::WebviewWindow) {
    let _ = panel.hide();
    set_highlight(panel.app_handle(), false);
}

/// Panel penceresi kapatılır (ana pencere kapanınca; gizli panel uygulamayı açık tutmasın).
pub fn close_panel(app: &AppHandle) {
    if let Some(panel) = app.get_webview_window(PANEL) {
        let _ = panel.destroy();
    }
}

/// Paneldeki "Tümünü gör": ana pencere ve İndirilenler.
pub fn open_downloads(app: &AppHandle) {
    if let Some(panel) = app.get_webview_window(PANEL) {
        hide_panel(&panel);
    }
    show_main(app);
    let _ = app.emit_to("main", "open-downloads", ());
}

/// Simgeye sol tık: panel açıksa kapanır, değilse simgenin altında ortalanıp açılır.
fn toggle_panel(app: &AppHandle, icon: Rect) {
    let panel = match app.get_webview_window(PANEL) {
        Some(panel) => {
            if panel.is_visible().unwrap_or(false) {
                hide_panel(&panel);
                return;
            }
            panel
        }
        None => {
            let built = WebviewWindowBuilder::new(
                app,
                PANEL,
                WebviewUrl::App("index.html?panel=downloads".into()),
            )
            .title("İndirmeler")
            .inner_size(PANEL_WIDTH, 120.0)
            .decorations(false)
            .resizable(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(true)
            // macOS menü çubuğu panellerinin bulanık, yuvarlak köşeli arka planı.
            .transparent(true)
            .effects(WindowEffectsConfig {
                effects: vec![WindowEffect::Popover],
                state: Some(WindowEffectState::Active),
                radius: Some(14.0),
                ..Default::default()
            })
            .visible(false)
            .build();
            let Ok(panel) = built else { return };
            let handle = panel.clone();
            // Başka yere tıklanınca panel kapanır (macOS menü çubuğu panelleri gibi).
            panel.on_window_event(move |event| {
                if let WindowEvent::Focused(false) = event {
                    hide_panel(&handle);
                }
            });
            panel
        }
    };
    let _ = panel.set_position(panel_position(app, icon));
    let _ = panel.show();
    let _ = panel.set_focus();
    set_highlight(app, true);
}

/// Panelin sol üst köşesi (mantıksal nokta): simgenin altında ortalı, simgenin ekranından taşmaz.
/// Ekranların ölçeği farklı olabilir (Retina 2x + harici 1x): simgenin fiziksel konumu, panelin
/// değil simgenin bulunduğu ekranın ölçeğiyle mantıksal noktaya çevrilir.
fn panel_position(app: &AppHandle, icon: Rect) -> LogicalPosition<f64> {
    let (px, py) = match icon.position {
        Position::Physical(p) => (p.x as f64, p.y as f64),
        Position::Logical(p) => (p.x, p.y),
    };
    let monitor = app.available_monitors().ok().and_then(|list| {
        list.into_iter().find(|m| {
            let (o, s) = (m.position(), m.size());
            px >= o.x as f64
                && px < o.x as f64 + s.width as f64
                && py >= o.y as f64
                && py < o.y as f64 + s.height as f64
        })
    });
    let scale = match icon.position {
        Position::Logical(_) => 1.0,
        Position::Physical(_) => monitor.as_ref().map(|m| m.scale_factor()).unwrap_or(1.0),
    };
    let (w, h) = match icon.size {
        Size::Physical(s) => (s.width as f64 / scale, s.height as f64 / scale),
        Size::Logical(s) => (s.width, s.height),
    };
    let (ix, iy) = (px / scale, py / scale);
    let mut x = ix + w / 2.0 - PANEL_WIDTH / 2.0;
    if let Some(m) = &monitor {
        let left = m.position().x as f64 / m.scale_factor();
        let right = left + m.size().width as f64 / m.scale_factor();
        x = x.clamp(left + 8.0, (right - PANEL_WIDTH - 8.0).max(left + 8.0));
    }
    LogicalPosition::new(x, iy + h + 6.0)
}

fn label(count: usize, percent: f32) -> String {
    let pct = percent.round() as u32;
    if count == 1 {
        format!("↓ %{pct}")
    } else {
        format!("↓ {count} · %{pct}")
    }
}

pub fn setup(app: &AppHandle) {
    let built = (|| -> tauri::Result<_> {
        let show = MenuItem::with_id(app, "show", "Özgürce İzle'yi aç", true, None::<&str>)?;
        let quit = MenuItem::with_id(
            app,
            "quit",
            "Çık (indirmeler açılışta sürer)",
            true,
            None::<&str>,
        )?;
        let menu = Menu::with_items(app, &[&show, &quit])?;
        let mut builder = TrayIconBuilder::with_id(TRAY)
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, event| match event.id.as_ref() {
                "show" => show_main(app),
                "quit" => app.exit(0),
                _ => {}
            })
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    rect,
                    ..
                } = event
                {
                    toggle_panel(tray.app_handle(), rect);
                }
            });
        if let Some(icon) = app.default_window_icon() {
            builder = builder.icon(icon.clone());
        }
        let tray = builder.build(app)?;
        tray.set_visible(false)?;
        Ok(tray)
    })();
    let Ok(tray) = built else { return };

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut shown = false;
        loop {
            let (count, percent) = app.state::<DownloadManager>().active_summary().await;
            ACTIVE.store(count > 0, Ordering::Relaxed);
            let hidden = app
                .get_webview_window("main")
                .map(|w| !w.is_visible().unwrap_or(true))
                .unwrap_or(false);
            // İndirme yokken de pencere gizliyse simge kalır; yoksa uygulamaya dönülemez.
            let visible = count > 0 || hidden;
            if visible != shown {
                let _ = tray.set_visible(visible);
                shown = visible;
            }
            if visible {
                let text = if count > 0 {
                    label(count, percent)
                } else {
                    "✓".to_string()
                };
                let _ = tray.set_title(Some(&text));
                let tip = if count > 0 {
                    format!("Özgürce İzle — {count} indirme sürüyor")
                } else {
                    "Özgürce İzle — indirmeler bitti".into()
                };
                let _ = tray.set_tooltip(Some(&tip));
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn label_shows_count_only_when_many() {
        assert_eq!(super::label(1, 12.4), "↓ %12");
        assert_eq!(super::label(3, 40.0), "↓ 3 · %40");
    }
}
