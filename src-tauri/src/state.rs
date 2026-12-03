use crate::capture::{CaptureRegion, VirtualBounds};
use crate::settings::AppSettings;
use image::RgbaImage;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

pub struct SessionState {
    pub raw_frames: Vec<RgbaImage>,
    pub backdrop_png_b64: Option<String>,
    pub backdrop_bounds: Option<VirtualBounds>,
    pub active_region: Option<CaptureRegion>,
    pub capture_running: Arc<AtomicBool>,
    pub auto_scroll: Arc<AtomicBool>,
    pub settings: AppSettings,
    pub settings_path: PathBuf,
}

impl SessionState {
    pub fn new(settings_path: PathBuf, settings: AppSettings) -> Self {
        Self {
            raw_frames: Vec::new(),
            backdrop_png_b64: None,
            backdrop_bounds: None,
            active_region: None,
            capture_running: Arc::new(AtomicBool::new(false)),
            auto_scroll: Arc::new(AtomicBool::new(false)),
            settings,
            settings_path,
        }
    }
}

pub struct AppState(pub Mutex<SessionState>);
