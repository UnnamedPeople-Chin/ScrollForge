pub mod capture;
pub mod commands;
pub mod exporter;
pub mod settings;
pub mod state;
pub mod stitcher;

use settings::load_settings;
use state::{AppState, SessionState};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, WindowEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            commands::show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("ScrollForge"));
            let settings_path = config_dir.join("settings.json");
            let loaded = load_settings(&settings_path);
            app.manage(AppState(Mutex::new(SessionState::new(settings_path, loaded))));

            let capture_item = MenuItem::with_id(
                app,
                "capture",
                "Capture Area / Scroll (Ctrl+Alt+S / F9)",
                true,
                None::<&str>,
            )?;
            let open_item = MenuItem::with_id(app, "open_studio", "Open Studio", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit ScrollForge", true, None::<&str>)?;
            let tray_menu = Menu::with_items(app, &[&capture_item, &open_item, &sep, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::with_id("scrollforge-tray")
                .menu(&tray_menu)
                .show_menu_on_left_click(false)
                .tooltip("ScrollForge (Left-click, Ctrl+Alt+S, or F9 to capture)")
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "capture" => {
                        let handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = commands::trigger_region_selection(handle).await;
                        });
                    }
                    "open_studio" => commands::show_main_window(app),
                    "quit" => {
                        commands::close_overlay_windows(app);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let handle = tray.app_handle().clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = commands::trigger_region_selection(handle).await;
                        });
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder.build(app)?;

            let hotkey_app = app.handle().clone();
            let status_app = app.handle().clone();
            capture::spawn_global_hotkey_listener(
                move || {
                    let h = hotkey_app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = commands::trigger_region_selection(h).await;
                    });
                },
                move |ctrl_alt_s_ok| {
                    if !ctrl_alt_s_ok {
                        if let Some(tray) = status_app.tray_by_id("scrollforge-tray") {
                            let _ = tray.set_tooltip(Some(
                                "ScrollForge (hotkey Ctrl+Alt+S unavailable)",
                            ));
                        }
                    }
                },
            );

            Ok(())
        })
        .on_window_event(|window, event| {
            let label = window.label();
            if label == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            } else if label.starts_with("pin-") {
                if let WindowEvent::Destroyed = event {
                    let state = window.app_handle().state::<AppState>();
                    let mut guard = state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                    guard.pinned_images.remove(label);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::update_settings,
            commands::begin_region_selection,
            commands::get_selector_backdrop,
            commands::cancel_capture,
            commands::start_scroll_capture,
            commands::get_capture_status,
            commands::set_auto_scroll,
            commands::set_auto_scroll_direction,
            commands::manual_snap,
            commands::finish_scroll_capture,
            commands::take_latest_capture,
            commands::open_image_file,
            commands::paste_clipboard_image,
            commands::save_composite_image,
            commands::save_all_frames,
            commands::copy_composite_image,
            commands::export_composite_pdf,
            commands::get_default_export_dir,
            commands::reveal_in_folder,
            commands::pin_composite_image,
            commands::get_pinned_image,
            commands::get_session_frames_meta,
            commands::restitch_session,
        ])
        .run(tauri::generate_context!())
        .unwrap_or_else(|err| eprintln!("ScrollForge error: {err}"));
}
