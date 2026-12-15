pub mod capture;
pub mod commands;
pub mod exporter;
pub mod history;
pub mod ocr;
pub mod settings;
pub mod state;
pub mod stitcher;

use capture::{get_scale_for_point, HotkeyAction, HotkeyBindings, LogicalRect};
use settings::{format_hotkey_hint, format_tray_tooltip, load_settings, parse_hotkey_spec};
use state::{AppState, SessionState};
use std::sync::{Arc, Mutex};
use std::time::Duration;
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

            commands::apply_main_window_background(app.handle(), &loaded.theme);

            let mut tray_builder = TrayIconBuilder::with_id("scrollforge-tray")
                .show_menu_on_left_click(false)
                .show_menu_on_right_click(false)
                .tooltip(format_tray_tooltip(&loaded))
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button,
                        button_state: MouseButtonState::Up,
                        position,
                        rect,
                        ..
                    } = event
                    {
                        let handle = tray.app_handle().clone();
                        let open_menu = || {
                            let click_x = position.x.round() as i32;
                            let click_y = position.y.round() as i32;
                            let scale = get_scale_for_point(click_x, click_y);
                            let rx = rect.position.to_physical::<i32>(scale);
                            let rs = rect.size.to_physical::<u32>(scale);
                            let candidate_rect = if rs.width > 0 && rs.height > 0 {
                                Some(LogicalRect {
                                    x: rx.x,
                                    y: rx.y,
                                    width: rs.width as i32,
                                    height: rs.height as i32,
                                })
                            } else {
                                None
                            };
                            let (anchor_x, anchor_y, icon_rect) =
                                commands::resolve_tray_anchor(click_x, click_y, candidate_rect, scale);
                            commands::toggle_tray_menu_at(&handle, anchor_x, anchor_y, icon_rect);
                        };
                        match button {
                            MouseButton::Left => {
                                let action = {
                                    let state = handle.state::<AppState>();
                                    let guard = state
                                        .0
                                        .lock()
                                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                                    guard.settings.tray_click_action.clone()
                                };
                                match action.as_str() {
                                    "capture" => {
                                        commands::hide_tray_menu_immediate(&handle);
                                        tauri::async_runtime::spawn(async move {
                                            let _ = commands::trigger_region_selection(handle).await;
                                        });
                                    }
                                    "studio" => {
                                        commands::hide_tray_menu_immediate(&handle);
                                        commands::show_main_window(&handle);
                                    }
                                    _ => open_menu(),
                                }
                            }
                            MouseButton::Right => open_menu(),
                            _ => {}
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            tray_builder.build(app)?;

            if let Err(err) = commands::ensure_tray_menu_window(app.handle()) {
                eprintln!("ScrollForge tray menu prewarm error: {err}");
            }

            let scroll_hk = parse_hotkey_spec(&loaded.capture_hotkey).ok();
            let snap_hk = if loaded.capture_hotkey_alt.trim().is_empty() {
                None
            } else {
                parse_hotkey_spec(&loaded.capture_hotkey_alt).ok()
            };
            let ocr_hk = if loaded.ocr_hotkey.trim().is_empty() {
                None
            } else {
                parse_hotkey_spec(&loaded.ocr_hotkey).ok()
            };

            let initial_bindings = HotkeyBindings {
                scroll: scroll_hk,
                snap: snap_hk,
                ocr: ocr_hk,
                replace_win_shift_s: loaded.replace_win_shift_s,
                replace_print_screen: loaded.replace_print_screen,
            };

            let hotkey_app = app.handle().clone();
            let status_app = app.handle().clone();
            let hint_for_status = hotkey_hint;
            let hotkey_handle = capture::spawn_global_hotkey_listener(
                initial_bindings,
                move |action| {
                    let h = hotkey_app.clone();
                    let mode = match action {
                        HotkeyAction::ScrollCapture => Some("scroll"),
                        HotkeyAction::SnapCapture => Some("snap"),
                        HotkeyAction::QuickOcr => Some("ocr"),
                    };
                    tauri::async_runtime::spawn(async move {
                        let _ = commands::trigger_region_selection_with_mode(h, mode).await;
                    });
                },
                move |res| {
                    if !res.scroll_ok || !res.snap_ok || !res.ocr_ok || !res.hook_ok {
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
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            let label = window.label();
            if label == "main" {
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        commands::hide_main_window(window.app_handle());
                    }
                    WindowEvent::Resized(size) => {
                        if size.width == 0 || size.height == 0 {
                            commands::on_main_window_minimized(window.app_handle());
                        } else {
                            commands::on_main_window_resized_nonempty(window.app_handle());
                        }
                    }
                    WindowEvent::Focused(focused) => {
                        commands::on_main_window_focus_changed(window.app_handle(), *focused);
                    }
                    _ => {}
                }
            } else if label == "tray-menu" {
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                    WindowEvent::Focused(false) => {
                        let should_hide = {
                            let state = window.app_handle().state::<AppState>();
                            let guard = state
                                .0
                                .lock()
                                .unwrap_or_else(std::sync::PoisonError::into_inner);
                            guard
                                .tray_menu_opened_at
                                .is_none_or(|t| t.elapsed() >= Duration::from_millis(350))
                        };
                        if should_hide {
                            commands::hide_tray_menu_animated(window.app_handle());
                        }
                    }
                    _ => {}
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
            commands::show_main_studio,
            commands::begin_region_selection,
            commands::delay_region_selection,
            commands::get_selector_backdrop,
            commands::cancel_capture,
            commands::start_scroll_capture,
            commands::instant_capture_region,
            commands::quick_ocr_region,
            commands::get_quick_toast_state,
            commands::close_quick_toast,
            commands::run_quick_toast_action,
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
            commands::get_tray_menu_state,
            commands::set_tray_update_status,
            commands::close_tray_menu,
            commands::run_tray_action,
            commands::open_releases_page,
        ])
        .run(tauri::generate_context!())
        .unwrap_or_else(|err| eprintln!("ScrollForge error: {err}"));
}
