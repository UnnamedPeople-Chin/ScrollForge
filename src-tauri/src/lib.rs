pub mod capture;
pub mod commands;
pub mod exporter;
pub mod settings;
pub mod state;
pub mod stitcher;

use settings::load_settings;
use state::{AppState, SessionState};
use std::sync::Mutex;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let config_dir = app
                .path()
                .app_config_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("ScrollForge"));
            let settings_path = config_dir.join("settings.json");
            let loaded = load_settings(&settings_path);
            app.manage(AppState(Mutex::new(SessionState::new(settings_path, loaded))));
            Ok(())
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
            commands::manual_snap,
            commands::finish_scroll_capture,
            commands::open_image_file,
            commands::paste_clipboard_image,
            commands::save_composite_image,
            commands::save_all_frames,
            commands::copy_composite_image,
            commands::export_composite_pdf,
        ])
        .run(tauri::generate_context!())
        .unwrap_or_else(|err| eprintln!("ScrollForge error: {err}"));
}
