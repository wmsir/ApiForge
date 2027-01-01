use std::sync::atomic::{AtomicBool, Ordering};
use serde::Serialize;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Manager,
};

use crate::state::AppState;

static TRAY_READY: AtomicBool = AtomicBool::new(false);
const TRAY_ID: &str = "apiforge-main-tray";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayStatus {
    pub available: bool,
    pub visible: bool,
    pub system_proxy_enabled: bool,
    pub proxy_port: u16,
    pub tooltip: String,
}

pub fn current_tray_status(state: &AppState) -> TrayStatus {
    let ps = state.proxy.status();
    let ready = TRAY_READY.load(Ordering::Relaxed);
    let mode = if ps.system_proxy_enabled { "System Proxy ON" } else { "System Proxy OFF" };
    TrayStatus {
        available: ready,
        visible: ready,
        system_proxy_enabled: ps.system_proxy_enabled,
        proxy_port: ps.port,
        tooltip: format!("ApiForge — {mode} (:{})", ps.port),
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn update_tray_tooltip(app: &AppHandle, state: &AppState) {
    if !TRAY_READY.load(Ordering::Relaxed) { return; }
    let status = current_tray_status(state);
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(&status.tooltip));
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub fn update_tray_tooltip(_app: &tauri::AppHandle, _state: &AppState) {}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn setup_tray(app: &App) -> Result<(), String> {
    let show_i = MenuItem::with_id(app, "tray_show", "Show ApiForge", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let proxy_i = MenuItem::with_id(app, "tray_toggle_proxy", "Toggle System Proxy", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let quit_i = MenuItem::with_id(app, "tray_quit", "Quit ApiForge", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let menu = Menu::with_items(app, &[&show_i, &proxy_i, &quit_i]).map_err(|e| e.to_string())?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("ApiForge — System Proxy OFF")
        .show_menu_on_left_click(false)
        .on_menu_event(|app_handle, event| match event.id.as_ref() {
            "tray_show" => crate::focus_main_window(app_handle),
            "tray_toggle_proxy" => {
                let st = app_handle.state::<AppState>();
                let cur = st.proxy.status();
                if let Err(err) = st.proxy.toggle_system_proxy(!cur.system_proxy_enabled, cur.port) {
                    log::warn!("tray toggle system proxy failed: {err}");
                }
                update_tray_tooltip(app_handle, &st);
            }
            "tray_quit" => {
                // Watchdog-first hard exit guarantees responsive shutdown even if a socket hangs.
                std::thread::spawn(|| {
                    std::thread::sleep(std::time::Duration::from_millis(1200));
                    std::process::exit(0);
                });
                for (_, win) in app_handle.webview_windows() {
                    let _ = win.hide();
                }
                app_handle.state::<AppState>().shutdown_all();
                app_handle.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                crate::focus_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app).map_err(|e| e.to_string())?;
    TRAY_READY.store(true, Ordering::Relaxed);
    Ok(())
}
