use crate::capture::{
    CaptureMonitorInfo, CaptureRegion, CaptureWindowInfo, HotkeyHandle, LogicalRect, VirtualBounds,
};
use crate::settings::AppSettings;
use crate::stitcher::SeamGap;
use image::RgbaImage;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::Instant;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImagePayload {
    pub image_base64: String,
    pub width: u32,
    pub height: u32,
    pub filename: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CapturePhase {
    Idle,
    Selecting,
    Capturing,
    Finishing,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureCompletedPayload {
    pub id: String,
    pub image_base64: String,
    pub width: u32,
    pub height: u32,
    pub used_frames: usize,
    pub seam_ys: Vec<u32>,
    pub seam_frames: Vec<usize>,
    pub gaps: Vec<SeamGap>,
    pub filename: String,
    pub reached_limit: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuickToastPayload {
    pub seq: u64,
    pub kind: String,
    pub title: String,
    pub subtitle: String,
    pub theme: String,
    pub thumb_base64: Option<String>,
    pub width: u32,
    pub height: u32,
    pub filename: String,
    pub ocr_text: Option<String>,
    pub ocr_lines: usize,
    pub ocr_chars: usize,
    pub ocr_language: Option<String>,
    pub saved_path: Option<String>,
    pub has_capture: bool,
}

pub struct SessionState {
    pub phase: CapturePhase,
    pub main_was_visible: bool,
    pub raw_frames: Vec<RgbaImage>,
    pub last_stitch_scale: f64,
    pub dropped_frame_indices: Vec<usize>,
    pub overlap_nudges: HashMap<usize, i32>,
    pub pinned_images: HashMap<String, ImagePayload>,
    pub backdrop_png_b64: Option<String>,
    pub backdrop_rgba: Option<RgbaImage>,
    pub backdrop_bounds: Option<VirtualBounds>,
    pub selector_windows: Vec<CaptureWindowInfo>,
    pub selector_monitors: Vec<CaptureMonitorInfo>,
    pub last_capture_region: Option<LogicalRect>,
    pub active_region: Option<CaptureRegion>,
    pub active_target_hwnd: Option<isize>,
    pub hud_rect: Option<LogicalRect>,
    pub hud_excluded: bool,
    pub latest_capture: Option<CaptureCompletedPayload>,
    pub capture_running: Arc<AtomicBool>,
    pub auto_scroll: Arc<AtomicBool>,
    pub auto_scroll_up: Arc<AtomicBool>,
    pub delay_cancel: Arc<AtomicBool>,
    pub settings: AppSettings,
    pub settings_path: PathBuf,
    pub config_dir: PathBuf,
    pub history_path: PathBuf,
    pub hotkey_handle: Option<Arc<HotkeyHandle>>,
    pub tray_menu_seq: u64,
    pub tray_menu_opened_at: Option<Instant>,
    pub tray_menu_closed_at: Option<Instant>,
    pub tray_menu_direction: &'static str,
    pub tray_update_version: Option<String>,
    pub tray_update_ready: bool,
    pub main_show_seq: u64,
    pub main_surface_dirty: bool,
    pub main_unfocused_at: Option<Instant>,
    pub pending_selector_action: Option<String>,
    pub quick_toast_seq: u64,
    pub quick_toast_payload: Option<QuickToastPayload>,
    pub quick_toast_capture: Option<CaptureCompletedPayload>,
    pub quick_toast_image: Option<RgbaImage>,
    pub manual_snap_seq: u64,
}

impl SessionState {
    pub fn new(config_dir: PathBuf, settings_path: PathBuf, settings: AppSettings) -> Self {
        let history_path = config_dir.join("history.json");
        Self {
            phase: CapturePhase::Idle,
            main_was_visible: false,
            raw_frames: Vec::new(),
            last_stitch_scale: 1.0,
            dropped_frame_indices: Vec::new(),
            overlap_nudges: HashMap::new(),
            pinned_images: HashMap::new(),
            backdrop_png_b64: None,
            backdrop_rgba: None,
            backdrop_bounds: None,
            selector_windows: Vec::new(),
            selector_monitors: Vec::new(),
            last_capture_region: None,
            active_region: None,
            active_target_hwnd: None,
            hud_rect: None,
            hud_excluded: false,
            latest_capture: None,
            capture_running: Arc::new(AtomicBool::new(false)),
            auto_scroll: Arc::new(AtomicBool::new(false)),
            auto_scroll_up: Arc::new(AtomicBool::new(false)),
            delay_cancel: Arc::new(AtomicBool::new(false)),
            settings,
            settings_path,
            config_dir,
            history_path,
            hotkey_handle: None,
            tray_menu_seq: 0,
            tray_menu_opened_at: None,
            tray_menu_closed_at: None,
            tray_menu_direction: "up",
            tray_update_version: None,
            tray_update_ready: false,
            main_show_seq: 0,
            main_surface_dirty: true,
            main_unfocused_at: None,
            pending_selector_action: None,
            quick_toast_seq: 0,
            quick_toast_payload: None,
            quick_toast_capture: None,
            quick_toast_image: None,
            manual_snap_seq: 0,
        }
    }
}

pub struct AppState(pub Mutex<SessionState>);
