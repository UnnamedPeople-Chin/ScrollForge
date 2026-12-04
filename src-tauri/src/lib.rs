pub mod capture;
pub mod commands;
pub mod exporter;
pub mod history;
pub mod ocr;
pub mod settings;
pub mod state;
pub mod stitcher;

use settings::{format_hotkey_hint, load_settings, parse_hotkey_spec};
use state::{AppState, SessionState};
use std::sync::{Arc, Mutex};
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
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("ScrollForge"));
            let settings_path = config_dir.join("settings.json");
            let loaded = load_settings(&settings_path);
            let hotkey_hint = format_hotkey_hint(&loaded);

            app.manage(AppState(Mutex::new(SessionState::new(
                config_dir,
                settings_path,
                loaded.clone(),
            ))));

            let capture_item = MenuItem::with_id(
                app,
                "capture",
                format!("Capture Area / Scroll ({hotkey_hint})"),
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
                .tooltip(format!("ScrollForge (Left-click or {hotkey_hint} to capture)"))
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

            let primary_hk = parse_hotkey_spec(&loaded.capture_hotkey).ok();
            let secondary_hk = if loaded.capture_hotkey_alt.trim().is_empty() {
                None
            } else {
                parse_hotkey_spec(&loaded.capture_hotkey_alt).ok()
            };

            let hotkey_app = app.handle().clone();
            let status_app = app.handle().clone();
            let hint_for_status = hotkey_hint;
            let hotkey_handle = capture::spawn_global_hotkey_listener(
                primary_hk,
                secondary_hk,
                move || {
                    let h = hotkey_app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = commands::trigger_region_selection(h).await;
                    });
                },
                move |res| {
                    if !res.primary_ok || !res.secondary_ok {
                        if let Some(tray) = status_app.tray_by_id("scrollforge-tray") {
                            let _ = tray.set_tooltip(Some(format!(
                                "ScrollForge (hotkey conflict on {hint_for_status})"
                            )));
                        }
                    }
                },
            );

            {
                let state = app.state::<AppState>();
                let mut guard = state
                    .0
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                guard.hotkey_handle = Some(Arc::new(hotkey_handle));
                guard.tray_capture_item = Some(capture_item);
            }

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
            commands::quick_export_and_copy,
            commands::export_ai_slices_and_copy,
            commands::get_default_export_dir,
            commands::reveal_in_folder,
            commands::pin_composite_image,
            commands::get_pinned_image,
            commands::get_session_frames_meta,
            commands::restitch_session,
            commands::extract_image_text,
            commands::copy_text_to_clipboard,
            commands::get_recent_captures,
            commands::remove_recent_capture,
            commands::clear_recent_captures,
            commands::open_releases_page,
        ])
        .run(tauri::generate_context!())
        .unwrap_or_else(|err| eprintln!("ScrollForge error: {err}"));
}
