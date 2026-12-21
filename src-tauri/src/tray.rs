//! Menü çubuğu (tray) göstergesi: süren indirmelerin yüzdesi. Pencere ✕ ile
//! kapatılsa da indirme sürerken uygulama çalışmaya devam eder; buradan geri açılır.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::download::DownloadManager;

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
        let quit = MenuItem::with_id(app, "quit", "Çık (indirmeler durur)", true, None::<&str>)?;
        let menu = Menu::with_items(app, &[&show, &quit])?;
        let mut builder = TrayIconBuilder::with_id("downloads")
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
                    ..
                } = event
                {
                    show_main(tray.app_handle());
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
