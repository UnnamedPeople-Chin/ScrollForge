use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use chrono::Local;
use image::{ImageFormat, RgbaImage};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Rect, State, Webview, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

use crate::capture::{
    apply_fullscreen_overlay_bounds, clip_rect_to_bounds, disable_dwm_transitions, dwm_flush,
    enumerate_capturable_windows, focus_window_hwnd, frame_diff_mae,
    get_all_monitor_work_rects_physical, get_all_monitors_physical, get_foreground_hwnd,
    get_hwnd_display_affinity, get_key_state_flags, get_monitor_work_rect_physical,
    get_scale_for_point, get_virtual_screen_bounds, grab_physical_rgba, has_scroll_progress,
    is_key_pressed, redraw_window_hwnd, send_mouse_wheel_at, set_hwnd_capture_excluded,
    show_window_no_activate, strip_dwm_border_and_rounding, CaptureMonitorInfo, CaptureRegion,
    CaptureWindowInfo, HotkeyBindings, LogicalRect, VirtualBounds,
};
use crate::exporter::{
    copy_files_to_clipboard, copy_png_to_clipboard, copy_text_to_clipboard as clipboard_set_text,
    decode_png_to_rgba, encode_rgba_as_png, export_ai_slices_from_png, export_pdf_from_png,
    read_png_from_clipboard, sanitize_filename_stem, save_all_session, save_png_bytes_as,
    unique_dir_in_dir, unique_path_in_dir, AI_SLICE_MAX_HEIGHT, AI_SLICE_OVERLAP,
};
use crate::history::{
    cache_capture_png, clear_recent, generate_thumbnail_jpeg_b64, load_history, record_recent,
    remove_recent, RecentCaptureEntry,
};
use crate::ocr::OcrExtractResult;
use crate::settings::{format_tray_tooltip, parse_hotkey_spec, save_settings, AppSettings};
use crate::state::{
    AppState, CaptureCompletedPayload, CapturePhase, ImagePayload, QuickToastPayload, SessionState,
};
use crate::stitcher::{ScrollStitcher, StitchResult, MAX_OUTPUT_H};

const WDA_EXCLUDEFROMCAPTURE: u32 = 0x0000_0011;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct SelectionPayload {
    pub rel_x: f64,
    pub rel_y: f64,
    pub rel_w: f64,
    pub rel_h: f64,
    pub logical_x: i32,
    pub logical_y: i32,
    pub logical_w: i32,
    pub logical_h: i32,
    #[serde(default)]
    pub phys_rect: Option<LogicalRect>,
    #[serde(default)]
    pub target_hwnd: Option<isize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SelectorBackdropPayload {
    pub image_base64: String,
    pub bounds: VirtualBounds,
    pub windows: Vec<CaptureWindowInfo>,
    pub monitors: Vec<CaptureMonitorInfo>,
    pub last_region: Option<LogicalRect>,
    pub initial_action: Option<String>,
}

pub fn normalize_selector_action(raw: Option<&str>) -> Option<&'static str> {
    let clean = raw?.trim().to_ascii_lowercase();
    match clean.as_str() {
        "scroll" => Some("scroll"),
        "snap" => Some("snap"),
        "ocr" => Some("ocr"),
        _ => None,
    }
}

pub const QUICK_TOAST_LOGICAL_W: f64 = 368.0;
pub const QUICK_TOAST_LOGICAL_H: f64 = 166.0;
pub const QUICK_TOAST_MARGIN: f64 = 16.0;

pub fn place_quick_toast(
    work_area: LogicalRect,
    win_w: i32,
    win_h: i32,
    margin: i32,
) -> (i32, i32) {
    let max_x = work_area.x + work_area.width - win_w - margin;
    let max_y = work_area.y + work_area.height - win_h - margin;
    let x = max_x.max(work_area.x);
    let y = max_y.max(work_area.y);
    (x, y)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CountdownTickPayload {
    pub remaining: u8,
}

pub fn resolve_selection_physical_rect(
    selection: SelectionPayload,
    bounds: VirtualBounds,
) -> Result<LogicalRect, String> {
    let candidate = if let Some(phys) = selection.phys_rect {
        phys
    } else {
        if selection.logical_w < 24
            || selection.logical_h < 24
            || selection.rel_w <= 0.0
            || selection.rel_h <= 0.0
        {
            return Err("Capture region must be at least 24x24 pixels".to_string());
        }
        LogicalRect {
            x: bounds.x + (selection.rel_x * bounds.width as f64).round() as i32,
            y: bounds.y + (selection.rel_y * bounds.height as f64).round() as i32,
            width: (selection.rel_w * bounds.width as f64).round() as i32,
            height: (selection.rel_h * bounds.height as f64).round() as i32,
        }
    };

    let clipped = clip_rect_to_bounds(candidate, bounds)
        .ok_or_else(|| "Capture region is outside display bounds".to_string())?;
    if clipped.width < 16 || clipped.height < 16 {
        return Err("Capture region must be at least 16x16 physical pixels".to_string());
    }
    Ok(clipped)
}

pub fn crop_backdrop_rgba(
    backdrop: &RgbaImage,
    bounds: VirtualBounds,
    phys_rect: LogicalRect,
) -> Result<RgbaImage, String> {
    let rel_x = phys_rect.x - bounds.x;
    let rel_y = phys_rect.y - bounds.y;
    if rel_x < 0
        || rel_y < 0
        || phys_rect.width <= 0
        || phys_rect.height <= 0
        || (rel_x + phys_rect.width) as u32 > backdrop.width()
        || (rel_y + phys_rect.height) as u32 > backdrop.height()
    {
        return Err("Capture region exceeds backdrop dimensions".to_string());
    }
    Ok(image::imageops::crop_imm(
        backdrop,
        rel_x as u32,
        rel_y as u32,
        phys_rect.width as u32,
        phys_rect.height as u32,
    )
    .to_image())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionFramesMeta {
    pub total_frames: usize,
    pub dropped_indices: Vec<usize>,
    pub overlap_nudges: HashMap<usize, i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureProgressPayload {
    pub frames: usize,
    pub width: i32,
    pub height: i32,
    pub auto_scroll: bool,
    pub scroll_up: bool,
    pub reached_bottom: bool,
    pub reached_limit: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_snap_result: Option<String>,
    #[serde(default)]
    pub snap_seq: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HudShortcutAction {
    ToggleAutoScroll,
    ManualSnap,
    FlipDirection,
}

#[derive(Debug, Default, Clone, Copy)]
struct HudAltKeyState {
    prev_a: bool,
    prev_s: bool,
    prev_d: bool,
}

impl HudAltKeyState {
    fn poll(
        &mut self,
        alt_down: bool,
        ctrl_down: bool,
        a: (bool, bool),
        s: (bool, bool),
        d: (bool, bool),
    ) -> Option<HudShortcutAction> {
        let a_edge = (!self.prev_a && a.0) || a.1;
        let s_edge = (!self.prev_s && s.0) || s.1;
        let d_edge = (!self.prev_d && d.0) || d.1;
        self.prev_a = a.0;
        self.prev_s = s.0;
        self.prev_d = d.0;
        if !alt_down || ctrl_down {
            return None;
        }
        if a_edge {
            Some(HudShortcutAction::ToggleAutoScroll)
        } else if s_edge {
            Some(HudShortcutAction::ManualSnap)
        } else if d_edge {
            Some(HudShortcutAction::FlipDirection)
        } else {
            None
        }
    }
}

const MANUAL_SNAP_DIFF_THRESHOLD: f32 = 0.5;

fn should_accept_manual_snap(mae: Option<f32>) -> bool {
    mae.map(|v| v > MANUAL_SNAP_DIFF_THRESHOLD).unwrap_or(true)
}

pub const TRAY_MENU_LOGICAL_W: f64 = 304.0;
pub const TRAY_MENU_LOGICAL_H: f64 = 348.0;
pub const TRAY_MENU_UPDATE_EXTRA_H: f64 = 38.0;
pub const TRAY_MENU_SHADOW_PAD: f64 = 12.0;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrayMenuOpenPayload {
    pub seq: u64,
    pub direction: String,
    pub theme: String,
    pub capture_hotkey: String,
    pub capture_hotkey_alt: String,
    pub ocr_hotkey: String,
    pub replace_win_shift_s: bool,
    pub replace_print_screen: bool,
    pub version: String,
    pub update_version: Option<String>,
    pub update_ready: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TrayMenuPlacement {
    pub x: i32,
    pub y: i32,
    pub direction: &'static str,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureFailedPayload {
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuickExportResult {
    pub path: String,
    pub filename: String,
    pub copy_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiSlicesResult {
    pub dir: String,
    pub paths: Vec<String>,
    pub count: usize,
    pub copy_mode: String,
}

fn lock_state(state: &AppState) -> MutexGuard<'_, SessionState> {
    state.0.lock().unwrap_or_else(PoisonError::into_inner)
}

fn emit_capture_failed(app: &AppHandle, message: impl Into<String>) {
    let _ = app.emit(
        "capture-failed",
        CaptureFailedPayload {
            message: message.into(),
        },
    );
}

pub fn rects_intersect(a: LogicalRect, b: LogicalRect) -> bool {
    a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

pub fn auto_scroll_profile(speed: &str) -> (u64, f64) {
    match speed {
        "slow" => (360, 0.30),
        "fast" => (140, 0.60),
        _ => (220, 0.45),
    }
}

pub fn auto_scroll_wheel_delta_with_speed(logical_h: i32, up: bool, speed: &str) -> i32 {
    let (_, ratio) = auto_scroll_profile(speed);
    let notches = ((logical_h as f64 * ratio) / 100.0).floor().max(1.0) as i32;
    if up {
        120 * notches
    } else {
        -120 * notches
    }
}

pub fn auto_scroll_wheel_delta(logical_h: i32, up: bool) -> i32 {
    auto_scroll_wheel_delta_with_speed(logical_h, up, "normal")
}

/// Prevents continuous local motion (animated stickers, GIFs, spinners) from resetting the settle
/// timer indefinitely and causing auto-scroll to double-scroll past an uncaptured frame.
pub fn should_force_capture_before_auto_scroll(
    waiting_for_scroll: bool,
    pending_dirty: bool,
    auto_elapsed_ms: u64,
) -> bool {
    should_force_capture_before_auto_scroll_with_speed(
        waiting_for_scroll,
        pending_dirty,
        auto_elapsed_ms,
        "slow",
    )
}

pub const AUTO_SCROLL_BOTTOM_IDLE_TICKS: u32 = 3;

pub fn auto_scroll_idle_timeout_ms(speed: &str) -> u64 {
    match speed {
        "slow" => 800,
        "fast" => 600,
        _ => 680,
    }
}

pub fn auto_scroll_force_capture_ms(speed: &str) -> u64 {
    match speed {
        "slow" => 650,
        "fast" => 480,
        _ => 550,
    }
}

pub fn should_force_capture_before_auto_scroll_with_speed(
    waiting_for_scroll: bool,
    pending_dirty: bool,
    auto_elapsed_ms: u64,
    speed: &str,
) -> bool {
    waiting_for_scroll && pending_dirty && auto_elapsed_ms >= auto_scroll_force_capture_ms(speed)
}

/// Computes a HUD position `(x, y)` in the same coordinate space as `rect` and `primary_avail`
/// that does not intersect `rect`. Checks below, above, right, left on `primary_avail`, then
/// any other monitor work area. Returns `None` if no non-overlapping slot exists.
pub fn place_hud(
    rect: LogicalRect,
    primary_avail: LogicalRect,
    other_monitors: &[LogicalRect],
    hud_w: i32,
    hud_h: i32,
) -> Option<(i32, i32)> {
    let pad = 10;
    let margin = 8;

    let clamp_x = |avail: LogicalRect, preferred: i32| -> i32 {
        let min_x = avail.x + margin;
        let max_x = (avail.x + avail.width - hud_w - margin).max(min_x);
        preferred.clamp(min_x, max_x)
    };
    let clamp_y = |avail: LogicalRect, preferred: i32| -> i32 {
        let min_y = avail.y + margin;
        let max_y = (avail.y + avail.height - hud_h - margin).max(min_y);
        preferred.clamp(min_y, max_y)
    };

    let fits_inside = |x: i32, y: i32, avail: LogicalRect| -> bool {
        let candidate = LogicalRect {
            x,
            y,
            width: hud_w,
            height: hud_h,
        };
        candidate.x >= avail.x
            && candidate.y >= avail.y
            && candidate.x + candidate.width <= avail.x + avail.width
            && candidate.y + candidate.height <= avail.y + avail.height
            && !rects_intersect(candidate, rect)
    };

    let x_clamped = clamp_x(primary_avail, rect.x);
    let y_clamped = clamp_y(primary_avail, rect.y + rect.height - hud_h);

    let below_y = rect.y + rect.height + pad;
    if fits_inside(x_clamped, below_y, primary_avail) {
        return Some((x_clamped, below_y));
    }

    let above_y = rect.y - hud_h - pad;
    if fits_inside(x_clamped, above_y, primary_avail) {
        return Some((x_clamped, above_y));
    }

    let right_x = rect.x + rect.width + pad;
    if fits_inside(right_x, y_clamped, primary_avail) {
        return Some((right_x, y_clamped));
    }

    let left_x = rect.x - hud_w - pad;
    if fits_inside(left_x, y_clamped, primary_avail) {
        return Some((left_x, y_clamped));
    }

    for &mon in other_monitors {
        if mon == primary_avail {
            continue;
        }
        let cx = clamp_x(mon, mon.x + (mon.width - hud_w) / 2);
        let cy = clamp_y(mon, mon.y + mon.height - hud_h - 16);
        if fits_inside(cx, cy, mon) {
            return Some((cx, cy));
        }
        let top_x = clamp_x(mon, mon.x + mon.width - hud_w - 12);
        let top_y = clamp_y(mon, mon.y + 12);
        if fits_inside(top_x, top_y, mon) {
            return Some((top_x, top_y));
        }
    }

    None
}

/// Places the custom transparent tray popover strictly outside the taskbar / tray icon
/// while keeping the visible card (inset by `shadow_pad`) inside `work_area`.
#[allow(clippy::too_many_arguments)]
pub fn place_tray_menu(
    anchor_x: i32,
    anchor_y: i32,
    icon_rect: Option<LogicalRect>,
    work_area: LogicalRect,
    win_w: i32,
    win_h: i32,
    shadow_pad: i32,
    gap: i32,
) -> TrayMenuPlacement {
    let edge = gap.max(4);
    let clamp_x = |preferred: i32| -> i32 {
        let min_x = work_area.x + edge - shadow_pad;
        let max_x = (work_area.x + work_area.width - win_w + shadow_pad - edge).max(min_x);
        preferred.clamp(min_x, max_x)
    };
    let clamp_y = |preferred: i32| -> i32 {
        let min_y = work_area.y + edge - shadow_pad;
        let max_y = (work_area.y + work_area.height - win_h + shadow_pad - edge).max(min_y);
        preferred.clamp(min_y, max_y)
    };

    let work_bottom = work_area.y + work_area.height;
    let work_right = work_area.x + work_area.width;

    // 1. Standard bottom taskbar
    if anchor_y >= work_bottom {
        let y = work_bottom - win_h + shadow_pad - gap;
        let x = clamp_x(anchor_x - win_w / 2);
        return TrayMenuPlacement {
            x,
            y: clamp_y(y),
            direction: "up",
        };
    }

    // 2. Top taskbar
    if anchor_y < work_area.y {
        let y = work_area.y + gap - shadow_pad;
        let x = clamp_x(anchor_x - win_w / 2);
        return TrayMenuPlacement {
            x,
            y: clamp_y(y),
            direction: "down",
        };
    }

    // 3. Left vertical taskbar
    if anchor_x < work_area.x {
        let x = work_area.x + gap - shadow_pad;
        let y = clamp_y(anchor_y - win_h / 2);
        return TrayMenuPlacement {
            x: clamp_x(x),
            y,
            direction: "right",
        };
    }

    // 4. Right vertical taskbar
    if anchor_x >= work_right {
        let x = work_right - win_w + shadow_pad - gap;
        let y = clamp_y(anchor_y - win_h / 2);
        return TrayMenuPlacement {
            x: clamp_x(x),
            y,
            direction: "left",
        };
    }

    // 5. Icon inside work area (e.g. Windows 11 overflow flyout): never cover the icon itself.
    let icon = icon_rect.unwrap_or(LogicalRect {
        x: anchor_x - 12,
        y: anchor_y - 12,
        width: 24,
        height: 24,
    });
    let above_y = icon.y - gap - (win_h - shadow_pad);
    if above_y + shadow_pad >= work_area.y + edge {
        return TrayMenuPlacement {
            x: clamp_x(anchor_x - win_w / 2),
            y: above_y,
            direction: "up",
        };
    }
    let left_x = icon.x - gap - (win_w - shadow_pad);
    if left_x + shadow_pad >= work_area.x + edge {
        return TrayMenuPlacement {
            x: left_x,
            y: clamp_y(anchor_y - win_h / 2),
            direction: "left",
        };
    }
    let below_y = icon.y + icon.height + gap - shadow_pad;
    TrayMenuPlacement {
        x: clamp_x(anchor_x - win_w / 2),
        y: clamp_y(below_y),
        direction: "down",
    }
}

/// Validates a tray icon rect against the cursor position so a stale or off-monitor
/// rect from `Shell_NotifyIconGetRect` can never misplace the popover.
pub fn resolve_tray_anchor(
    click_x: i32,
    click_y: i32,
    candidate_rect: Option<LogicalRect>,
    scale: f64,
) -> (i32, i32, Option<LogicalRect>) {
    if let Some(r) = candidate_rect {
        if r.width > 0 && r.height > 0 {
            let margin = (96.0 * scale.max(1.0)).round() as i32;
            let near_x = click_x >= r.x - margin && click_x <= r.x + r.width + margin;
            let near_y = click_y >= r.y - margin && click_y <= r.y + r.height + margin;
            if near_x && near_y {
                return (r.x + r.width / 2, r.y + r.height / 2, Some(r));
            }
        }
    }
    (click_x, click_y, None)
}

fn disable_window_dwm_transitions(win: &WebviewWindow) {
    #[cfg(windows)]
    {
        if let Ok(hwnd) = win.hwnd() {
            disable_dwm_transitions(hwnd.0 as isize);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = win;
    }
}

pub fn ensure_tray_menu_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window("tray-menu") {
        return Ok(existing);
    }
    let win = WebviewWindowBuilder::new(
        app,
        "tray-menu",
        WebviewUrl::App("index.html#/tray-menu".into()),
    )
    .title("ScrollForge Tray Menu")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .visible(false)
    .inner_size(TRAY_MENU_LOGICAL_W, TRAY_MENU_LOGICAL_H)
    .build()
    .map_err(|e| format!("Failed to create tray menu window: {e}"))?;
    disable_window_dwm_transitions(&win);
    Ok(win)
}

pub fn hide_tray_menu_immediate(app: &AppHandle) {
    {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        guard.tray_menu_seq = guard.tray_menu_seq.wrapping_add(1);
        guard.tray_menu_opened_at = None;
        guard.tray_menu_closed_at = Some(Instant::now());
    }
    if let Some(win) = app.get_webview_window("tray-menu") {
        let _ = win.hide();
    }
}

pub fn hide_tray_menu_animated(app: &AppHandle) {
    let Some(win) = app.get_webview_window("tray-menu") else {
        return;
    };
    if !win.is_visible().unwrap_or(false) {
        return;
    }
    let seq = {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        guard.tray_menu_opened_at = None;
        guard.tray_menu_closed_at = Some(Instant::now());
        guard.tray_menu_seq
    };
    let _ = app.emit_to("tray-menu", "tray-menu-close", ());
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio_sleep_ms(140).await;
        let still_same = {
            let state = handle.state::<AppState>();
            let guard = lock_state(&state);
            guard.tray_menu_seq == seq
        };
        if still_same {
            if let Some(w) = handle.get_webview_window("tray-menu") {
                let _ = w.hide();
            }
        }
    });
}

pub fn toggle_tray_menu_at(
    app: &AppHandle,
    phys_x: i32,
    phys_y: i32,
    icon_rect: Option<LogicalRect>,
) {
    if let Some(existing) = app.get_webview_window("tray-menu") {
        if existing.is_visible().unwrap_or(false) {
            hide_tray_menu_animated(app);
            return;
        }
    }

    {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        if guard
            .tray_menu_closed_at
            .is_some_and(|t| t.elapsed() < Duration::from_millis(260))
        {
            guard.tray_menu_closed_at = None;
            return;
        }
    }

    let win = match ensure_tray_menu_window(app) {
        Ok(win) => win,
        Err(err) => {
            eprintln!("ScrollForge tray menu error: {err}");
            return;
        }
    };

    let (has_update, tray_update_version, tray_update_ready) = {
        let state = app.state::<AppState>();
        let guard = lock_state(&state);
        (
            guard.tray_update_version.is_some(),
            guard.tray_update_version.clone(),
            guard.tray_update_ready,
        )
    };
    let scale = get_scale_for_point(phys_x, phys_y);
    let work_area = get_monitor_work_rect_physical(phys_x, phys_y);
    let logical_h = TRAY_MENU_LOGICAL_H + if has_update { TRAY_MENU_UPDATE_EXTRA_H } else { 0.0 };
    let win_w = (TRAY_MENU_LOGICAL_W * scale).round().max(220.0) as i32;
    let win_h = (logical_h * scale).round().max(200.0) as i32;
    let shadow_pad = (TRAY_MENU_SHADOW_PAD * scale).round() as i32;
    let gap = (8.0 * scale).round() as i32;

    let placement = place_tray_menu(
        phys_x, phys_y, icon_rect, work_area, win_w, win_h, shadow_pad, gap,
    );

    let (seq, settings) = {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        guard.tray_menu_seq = guard.tray_menu_seq.wrapping_add(1);
        guard.tray_menu_opened_at = Some(Instant::now());
        guard.tray_menu_closed_at = None;
        guard.tray_menu_direction = placement.direction;
        (guard.tray_menu_seq, guard.settings.clone())
    };

    let _ = win.set_position(PhysicalPosition::new(placement.x, placement.y));
    let _ = win.set_size(PhysicalSize::new(win_w as u32, win_h as u32));
    let _ = win.unminimize();
    let _ = win.set_always_on_top(true);
    let _ = win.show();
    let _ = win.set_focus();

    let payload = TrayMenuOpenPayload {
        seq,
        direction: placement.direction.to_string(),
        theme: settings.theme,
        capture_hotkey: settings.capture_hotkey,
        capture_hotkey_alt: settings.capture_hotkey_alt,
        ocr_hotkey: settings.ocr_hotkey,
        replace_win_shift_s: settings.replace_win_shift_s,
        replace_print_screen: settings.replace_print_screen,
        version: app.package_info().version.to_string(),
        update_version: tray_update_version,
        update_ready: tray_update_ready,
    };
    let _ = app.emit_to("tray-menu", "tray-menu-open", payload);
}

pub fn close_overlay_windows(app: &AppHandle) {
    for label in [
        "region-selector",
        "capture-hud",
        "region-border",
        "capture-countdown",
    ] {
        if let Some(win) = app.get_webview_window(label) {
            let _ = win.hide();
            let _ = win.close();
        }
    }
    hide_tray_menu_immediate(app);
}

pub const MAIN_IDLE_REFRESH_MS: u64 = 30_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MainSurfaceRefresh {
    None,
    GentleBounds,
    FullVisibilityAndBounds,
}

pub fn studio_background_color(theme: &str) -> tauri::window::Color {
    if theme.eq_ignore_ascii_case("light") {
        tauri::window::Color(0xEE, 0xF3, 0xE2, 0xFF)
    } else {
        tauri::window::Color(0x0B, 0x0B, 0x0B, 0xFF)
    }
}

pub fn compute_webview_nudge_sizes(width: u32, height: u32) -> Option<((u32, u32), (u32, u32))> {
    if width <= 2 || height <= 2 {
        return None;
    }
    Some(((width - 1, height), (width, height)))
}

pub fn main_focus_refresh_action(
    surface_dirty: bool,
    unfocused_elapsed_ms: Option<u64>,
) -> MainSurfaceRefresh {
    if surface_dirty {
        MainSurfaceRefresh::FullVisibilityAndBounds
    } else if unfocused_elapsed_ms.is_some_and(|ms| ms >= MAIN_IDLE_REFRESH_MS) {
        MainSurfaceRefresh::GentleBounds
    } else {
        MainSurfaceRefresh::None
    }
}

pub fn apply_main_window_background(app: &AppHandle, theme: &str) {
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.set_background_color(Some(studio_background_color(theme)));
    }
}

pub fn refresh_main_webview_surface(main_win: &WebviewWindow, toggle_visibility: bool) {
    if !main_win.is_visible().unwrap_or(false) || main_win.is_minimized().unwrap_or(false) {
        return;
    }
    let webview: &Webview = main_win.as_ref();
    if toggle_visibility {
        let _ = webview.hide();
        let _ = webview.show();
    } else {
        let _ = webview.show();
    }
    let _ = main_win.with_webview(|platform_wv| {
        #[cfg(windows)]
        unsafe {
            let _ = platform_wv.controller().NotifyParentWindowPositionChanged();
        }
        #[cfg(not(windows))]
        {
            let _ = platform_wv;
        }
    });
    if let Ok(size) = main_win.inner_size() {
        if let Some(((nw, nh), (fw, fh))) = compute_webview_nudge_sizes(size.width, size.height) {
            let _ = webview.set_bounds(Rect {
                position: PhysicalPosition::new(0, 0).into(),
                size: PhysicalSize::new(nw, nh).into(),
            });
            let _ = webview.set_bounds(Rect {
                position: PhysicalPosition::new(0, 0).into(),
                size: PhysicalSize::new(fw, fh).into(),
            });
        }
    }
    #[cfg(windows)]
    if let Ok(hwnd) = main_win.hwnd() {
        redraw_window_hwnd(hwnd.0 as isize);
    }
}

pub fn schedule_main_webview_refresh(app: &AppHandle, toggle_visibility: bool) {
    let seq = {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        guard.main_show_seq = guard.main_show_seq.wrapping_add(1);
        guard.main_surface_dirty = false;
        guard.main_unfocused_at = None;
        guard.main_show_seq
    };

    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(main_win) = handle.get_webview_window("main") {
            refresh_main_webview_surface(&main_win, toggle_visibility);
        }
        tokio_sleep_ms(80).await;
        let still_current = {
            let state = handle.state::<AppState>();
            let guard = lock_state(&state);
            guard.main_show_seq == seq
        };
        if still_current {
            if let Some(main_win) = handle.get_webview_window("main") {
                refresh_main_webview_surface(&main_win, false);
            }
        }
    });
}

pub fn hide_main_window(app: &AppHandle) {
    {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        guard.main_show_seq = guard.main_show_seq.wrapping_add(1);
        guard.main_surface_dirty = true;
        guard.main_unfocused_at = None;
    }
    if let Some(main_win) = app.get_webview_window("main") {
        let webview: &Webview = main_win.as_ref();
        let _ = webview.hide();
        let _ = main_win.hide();
    }
}

pub fn on_main_window_minimized(app: &AppHandle) {
    {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        guard.main_show_seq = guard.main_show_seq.wrapping_add(1);
        guard.main_surface_dirty = true;
        guard.main_unfocused_at = Some(Instant::now());
    }
    if let Some(main_win) = app.get_webview_window("main") {
        let webview: &Webview = main_win.as_ref();
        let _ = webview.hide();
    }
}

pub fn on_main_window_resized_nonempty(app: &AppHandle) {
    let was_dirty = {
        let state = app.state::<AppState>();
        let guard = lock_state(&state);
        guard.main_surface_dirty
    };
    if was_dirty {
        schedule_main_webview_refresh(app, true);
    }
}

pub fn on_main_window_focus_changed(app: &AppHandle, focused: bool) {
    if !focused {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        guard.main_unfocused_at = Some(Instant::now());
        return;
    }
    let action = {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        let elapsed_ms = guard
            .main_unfocused_at
            .take()
            .map(|t| t.elapsed().as_millis() as u64);
        main_focus_refresh_action(guard.main_surface_dirty, elapsed_ms)
    };
    match action {
        MainSurfaceRefresh::FullVisibilityAndBounds => {
            schedule_main_webview_refresh(app, true);
        }
        MainSurfaceRefresh::GentleBounds => {
            schedule_main_webview_refresh(app, false);
        }
        MainSurfaceRefresh::None => {}
    }
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(main_win) = app.get_webview_window("main") {
        if main_win.is_minimized().unwrap_or(false) {
            let _ = main_win.unminimize();
        }
        let _ = main_win.show();
        let _ = main_win.set_focus();
        schedule_main_webview_refresh(app, true);
        let _ = app.emit_to("main", "studio-shown", ());
    }
}

#[tauri::command]
pub fn show_main_studio(app: AppHandle) {
    show_main_window(&app);
}

fn exclude_overlay_window(win: &WebviewWindow, excluded: bool) -> bool {
    #[cfg(windows)]
    {
        if let Ok(hwnd) = win.hwnd() {
            let raw = hwnd.0 as isize;
            disable_dwm_transitions(raw);
            let _ = set_hwnd_capture_excluded(raw, excluded);
            if let Some(affinity) = get_hwnd_display_affinity(raw) {
                return if excluded {
                    affinity == WDA_EXCLUDEFROMCAPTURE
                } else {
                    affinity == 0
                };
            }
        }
        false
    }
    #[cfg(not(windows))]
    {
        let _ = (win, excluded);
        false
    }
}

fn window_hwnd_isize(app: &AppHandle, label: &str) -> Option<isize> {
    #[cfg(windows)]
    {
        app.get_webview_window(label)
            .and_then(|w| w.hwnd().ok())
            .map(|h| h.0 as isize)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, label);
        None
    }
}

fn grab_with_hud_guard(
    app: &AppHandle,
    phys_rect: LogicalRect,
    hud_rect: Option<LogicalRect>,
    hud_excluded: bool,
) -> Result<RgbaImage, String> {
    let need_temp_hide = !hud_excluded && hud_rect.is_some_and(|hr| rects_intersect(hr, phys_rect));
    if need_temp_hide {
        if let Some(hud) = app.get_webview_window("capture-hud") {
            let _ = hud.hide();
            dwm_flush();
        }
    }
    let res = grab_physical_rgba(phys_rect.x, phys_rect.y, phys_rect.width, phys_rect.height);
    if need_temp_hide {
        if let Some(hud) = app.get_webview_window("capture-hud") {
            let _ = hud.show();
        }
    }
    res
}

fn decode_b64_png(b64: &str) -> Result<Vec<u8>, String> {
    let trimmed = b64.trim();
    if trimmed.is_empty() {
        return Err("Image payload is empty".to_string());
    }
    let clean = trimmed
        .strip_prefix("data:image/png;base64,")
        .unwrap_or(trimmed);
    B64.decode(clean)
        .map_err(|e| format!("Invalid base64 image payload: {e}"))
}

async fn tokio_sleep_ms(ms: u64) {
    tauri::async_runtime::spawn_blocking(move || {
        thread::sleep(Duration::from_millis(ms));
    })
    .await
    .ok();
}

fn now_unix_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn try_record_history(
    app: &AppHandle,
    rgba: &RgbaImage,
    path: &Path,
    filename: String,
    used_frames: usize,
    source: &str,
    managed_cache: bool,
) {
    let Ok(thumb_base64) = generate_thumbnail_jpeg_b64(rgba) else {
        return;
    };
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let entry = RecentCaptureEntry {
        id: format!("rec_{nanos}"),
        path: path.to_string_lossy().into_owned(),
        filename,
        width: rgba.width(),
        height: rgba.height(),
        used_frames: used_frames.max(1),
        timestamp_ms: now_unix_ms(),
        source: source.to_string(),
        managed_cache,
        thumb_base64,
    };
    let history_path = {
        let state = app.state::<AppState>();
        let guard = lock_state(&state);
        guard.history_path.clone()
    };
    if record_recent(&history_path, entry).is_ok() {
        let _ = app.emit("recent-captures-updated", ());
    }
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    let guard = lock_state(&state);
    Ok(guard.settings.clone())
}

fn parse_hotkey_bindings(settings: &AppSettings) -> Result<HotkeyBindings, String> {
    let scroll_parsed = parse_hotkey_spec(&settings.capture_hotkey)?;
    let snap_trimmed = settings.capture_hotkey_alt.trim();
    let snap_parsed = if snap_trimmed.is_empty() {
        None
    } else {
        Some(parse_hotkey_spec(snap_trimmed)?)
    };
    let ocr_trimmed = settings.ocr_hotkey.trim();
    let ocr_parsed = if ocr_trimmed.is_empty() {
        None
    } else {
        Some(parse_hotkey_spec(ocr_trimmed)?)
    };

    for hk in [Some(&scroll_parsed), snap_parsed.as_ref(), ocr_parsed.as_ref()]
        .into_iter()
        .flatten()
    {
        if hk.canonical == "Shift+Win+S" {
            return Err(
                "Use the 'Replace Win+Shift+S' switch below to assign Win+Shift+S.".to_string(),
            );
        }
        if settings.replace_print_screen && hk.canonical == "PrintScreen" {
            return Err(
                "PrintScreen is already handled by the 'Replace PrintScreen' switch.".to_string(),
            );
        }
    }

    if let Some(ref snap) = snap_parsed {
        if snap.canonical == scroll_parsed.canonical {
            return Err("Snap capture hotkey must differ from Scroll capture hotkey.".to_string());
        }
    }
    if let Some(ref ocr) = ocr_parsed {
        if ocr.canonical == scroll_parsed.canonical {
            return Err("Quick OCR hotkey must differ from Scroll capture hotkey.".to_string());
        }
        if snap_parsed
            .as_ref()
            .is_some_and(|s| s.canonical == ocr.canonical)
        {
            return Err("Quick OCR hotkey must differ from Snap capture hotkey.".to_string());
        }
    }

    Ok(HotkeyBindings {
        scroll: Some(scroll_parsed),
        snap: snap_parsed,
        ocr: ocr_parsed,
        replace_win_shift_s: settings.replace_win_shift_s,
        replace_print_screen: settings.replace_print_screen,
    })
}

fn bindings_from_saved_settings(settings: &AppSettings) -> HotkeyBindings {
    HotkeyBindings {
        scroll: parse_hotkey_spec(&settings.capture_hotkey).ok(),
        snap: if settings.capture_hotkey_alt.trim().is_empty() {
            None
        } else {
            parse_hotkey_spec(&settings.capture_hotkey_alt).ok()
        },
        ocr: if settings.ocr_hotkey.trim().is_empty() {
            None
        } else {
            parse_hotkey_spec(&settings.ocr_hotkey).ok()
        },
        replace_win_shift_s: settings.replace_win_shift_s,
        replace_print_screen: settings.replace_print_screen,
    }
}

#[tauri::command]
pub fn update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    let next_bindings = parse_hotkey_bindings(&settings)?;
    let clean = settings.normalized();
    let (prev_settings, settings_path, hotkey_handle) = {
        let guard = lock_state(&state);
        (
            guard.settings.clone(),
            guard.settings_path.clone(),
            guard.hotkey_handle.clone(),
        )
    };

    let hotkey_changed = clean.capture_hotkey != prev_settings.capture_hotkey
        || clean.capture_hotkey_alt != prev_settings.capture_hotkey_alt
        || clean.ocr_hotkey != prev_settings.ocr_hotkey
        || clean.replace_win_shift_s != prev_settings.replace_win_shift_s
        || clean.replace_print_screen != prev_settings.replace_print_screen;
    if hotkey_changed {
        if let Some(handle) = hotkey_handle.as_ref() {
            handle.rebind(next_bindings)?;
        }
    }

    if clean.launch_on_startup != prev_settings.launch_on_startup {
        if let Err(err) = crate::settings::apply_launch_on_startup(clean.launch_on_startup) {
            if hotkey_changed {
                if let Some(handle) = hotkey_handle.as_ref() {
                    let _ = handle.rebind(bindings_from_saved_settings(&prev_settings));
                }
            }
            return Err(err);
        }
    }

    save_settings(&settings_path, &clean)?;

    {
        let mut guard = lock_state(&state);
        guard.settings = clean.clone();
    }

    if clean.theme != prev_settings.theme {
        apply_main_window_background(&app, &clean.theme);
    }

    if let Some(tray) = app.tray_by_id("scrollforge-tray") {
        let _ = tray.set_tooltip(Some(format_tray_tooltip(&clean)));
    }
    let _ = app.emit("settings-updated", &clean);

    Ok(clean)
}

pub fn trigger_region_selection<'a>(
    app: AppHandle,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>> {
    Box::pin(trigger_region_selection_inner(app, None, None))
}

pub fn trigger_region_selection_with_mode<'a>(
    app: AppHandle,
    initial_action: Option<&'static str>,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>> {
    Box::pin(trigger_region_selection_inner(app, None, initial_action))
}

async fn trigger_region_selection_inner(
    app: AppHandle,
    preserve_main_was_visible: Option<bool>,
    initial_action: Option<&'static str>,
) -> Result<(), String> {
    hide_tray_menu_immediate(&app);
    close_quick_toast_window(&app);
    if let Some(sel) = app.get_webview_window("region-selector") {
        if let Some(act) = initial_action {
            {
                let state = app.state::<AppState>();
                let mut guard = lock_state(&state);
                guard.pending_selector_action = Some(act.to_string());
            }
            let _ = app.emit_to("region-selector", "selector-set-action", act);
        }
        let _ = sel.set_focus();
        return Ok(());
    }
    if let Some(hud) = app.get_webview_window("capture-hud") {
        let _ = hud.set_focus();
        return Ok(());
    }

    {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        if guard.phase != CapturePhase::Idle {
            return Ok(());
        }
        guard.phase = CapturePhase::Selecting;
        guard.pending_selector_action = initial_action.map(str::to_string);
    }

    let main_was_visible = if let Some(prev) = preserve_main_was_visible {
        if let Some(main_win) = app.get_webview_window("main") {
            if main_win.is_visible().unwrap_or(false) {
                disable_window_dwm_transitions(&main_win);
                hide_main_window(&app);
                dwm_flush();
                tokio_sleep_ms(110).await;
                dwm_flush();
            }
        }
        prev
    } else if let Some(main_win) = app.get_webview_window("main") {
        if main_win.is_visible().unwrap_or(false) {
            disable_window_dwm_transitions(&main_win);
            hide_main_window(&app);
            dwm_flush();
            tokio_sleep_ms(130).await;
            dwm_flush();
            true
        } else {
            false
        }
    } else {
        false
    };

    {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        guard.main_was_visible = main_was_visible;
    }

    let bounds = get_virtual_screen_bounds();
    let windows = enumerate_capturable_windows(bounds);
    let monitors = get_all_monitors_physical();
    let backdrop_result = grab_physical_rgba(bounds.x, bounds.y, bounds.width, bounds.height)
        .and_then(|rgba| encode_rgba_as_png(&rgba).map(|png| (rgba, png)));

    let (backdrop_img, png_bytes) = match backdrop_result {
        Ok(pair) => pair,
        Err(err) => {
            {
                let state = app.state::<AppState>();
                let mut guard = lock_state(&state);
                guard.phase = CapturePhase::Idle;
                guard.main_was_visible = false;
            }
            if main_was_visible {
                show_main_window(&app);
            }
            emit_capture_failed(&app, err.clone());
            return Err(err);
        }
    };
    let b64 = B64.encode(png_bytes);

    {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        guard.backdrop_rgba = Some(backdrop_img);
        guard.backdrop_png_b64 = Some(b64);
        guard.backdrop_bounds = Some(bounds);
        guard.selector_windows = windows;
        guard.selector_monitors = monitors;
        guard.capture_running.store(false, Ordering::SeqCst);
        guard.auto_scroll.store(false, Ordering::SeqCst);
        guard.delay_cancel.store(false, Ordering::SeqCst);
    }

    let selector_res = WebviewWindowBuilder::new(
        &app,
        "region-selector",
        WebviewUrl::App("index.html#/region-selector".into()),
    )
    .title("ScrollForge Region Selector")
    .decorations(false)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .visible(false)
    .build()
    .map_err(|e| format!("Failed to open region selector: {e}"));

    let selector = match selector_res {
        Ok(win) => win,
        Err(err) => {
            let _ = perform_cancel_capture(app.clone()).await;
            emit_capture_failed(&app, err.clone());
            return Err(err);
        }
    };

    #[cfg(windows)]
    let sel_hwnd = selector.hwnd().map(|h| h.0 as isize).unwrap_or(0);
    #[cfg(not(windows))]
    let sel_hwnd = 0isize;

    apply_fullscreen_overlay_bounds(sel_hwnd, bounds);
    let _ = selector.set_position(PhysicalPosition::new(bounds.x, bounds.y));
    let _ = selector.set_size(PhysicalSize::new(
        bounds.width.max(320) as u32,
        bounds.height.max(240) as u32,
    ));
    let _ = selector.show();
    apply_fullscreen_overlay_bounds(sel_hwnd, bounds);
    focus_window_hwnd(sel_hwnd);
    let _ = selector.set_focus();
    Ok(())
}

#[tauri::command]
pub async fn begin_region_selection(
    app: AppHandle,
    mode: Option<String>,
) -> Result<(), String> {
    let initial = normalize_selector_action(mode.as_deref());
    trigger_region_selection_with_mode(app, initial).await
}

#[tauri::command]
pub async fn delay_region_selection(app: AppHandle, delay_secs: u8) -> Result<(), String> {
    let secs = delay_secs.clamp(1, 10);
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let (saved_main_was_visible, saved_action) = {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        let prev_main = guard.main_was_visible;
        let prev_action = normalize_selector_action(guard.pending_selector_action.as_deref());
        guard.phase = CapturePhase::Selecting;
        guard.backdrop_png_b64 = None;
        guard.backdrop_rgba = None;
        guard.selector_windows.clear();
        guard.selector_monitors.clear();
        guard.delay_cancel = Arc::clone(&cancel_flag);
        (prev_main, prev_action)
    };

    if let Some(sel) = app.get_webview_window("region-selector") {
        let _ = sel.hide();
        let _ = sel.close();
    }
    if let Some(prev_cd) = app.get_webview_window("capture-countdown") {
        let _ = prev_cd.hide();
        let _ = prev_cd.close();
    }
    dwm_flush();

    let monitors = get_all_monitors_physical();
    let anchor_mon = monitors.iter().find(|m| m.is_primary).or_else(|| monitors.first());
    let (ax, ay, mon_scale) = anchor_mon
        .map(|m| (m.rect.x + m.rect.width / 2, m.rect.y + m.rect.height / 2, m.scale_factor))
        .unwrap_or_else(|| (0, 0, get_scale_for_point(0, 0)));
    let scale = if mon_scale > 0.0 {
        mon_scale
    } else {
        get_scale_for_point(ax, ay)
    };
    let work = get_monitor_work_rect_physical(ax, ay);
    let pill_w_phys = (252.0 * scale).round().max(200.0) as i32;
    let pill_h_phys = (56.0 * scale).round().max(44.0) as i32;
    let pill_x = work.x + (work.width - pill_w_phys) / 2;
    let pill_y = work.y + (16.0 * scale).round() as i32;

    if let Ok(countdown_win) = WebviewWindowBuilder::new(
        &app,
        "capture-countdown",
        WebviewUrl::App(format!("index.html#/capture-countdown?secs={secs}").into()),
    )
    .title("ScrollForge Countdown")
    .inner_size(252.0, 56.0)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .focused(false)
    .content_protected(true)
    .visible(false)
    .build()
    {
        #[cfg(windows)]
        if let Ok(hwnd) = countdown_win.hwnd() {
            strip_dwm_border_and_rounding(hwnd.0 as isize);
        }
        let _ = countdown_win.set_position(PhysicalPosition::new(pill_x, pill_y));
        let _ = countdown_win.set_size(PhysicalSize::new(pill_w_phys as u32, pill_h_phys as u32));
        let _ = exclude_overlay_window(&countdown_win, true);
        let _ = countdown_win.show();
    }

    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = get_key_state_flags(0x1B);
        let mut prev_esc_down = false;

        for remaining in (1..=secs).rev() {
            let _ = handle.emit_to(
                "capture-countdown",
                "capture-countdown-tick",
                CountdownTickPayload { remaining },
            );
            for _ in 0..10 {
                if cancel_flag.load(Ordering::SeqCst) {
                    if let Some(cd) = handle.get_webview_window("capture-countdown") {
                        let _ = cd.hide();
                        let _ = cd.close();
                    }
                    return;
                }
                let (esc_down, esc_tapped) = get_key_state_flags(0x1B);
                let esc_edge = (!prev_esc_down && esc_down) || esc_tapped;
                prev_esc_down = esc_down;
                if esc_edge {
                    let _ = perform_cancel_capture(handle.clone()).await;
                    return;
                }
                tokio_sleep_ms(100).await;
            }
        }

        if let Some(cd) = handle.get_webview_window("capture-countdown") {
            let _ = cd.hide();
            let _ = cd.close();
        }
        dwm_flush();
        tokio_sleep_ms(60).await;

        if cancel_flag.load(Ordering::SeqCst) {
            return;
        }
        {
            let state = handle.state::<AppState>();
            let mut guard = lock_state(&state);
            if !Arc::ptr_eq(&guard.delay_cancel, &cancel_flag)
                || guard.phase != CapturePhase::Selecting
            {
                return;
            }
            guard.phase = CapturePhase::Idle;
        }
        let _ = trigger_region_selection_inner(
            handle,
            Some(saved_main_was_visible),
            saved_action,
        )
        .await;
    });

    Ok(())
}

#[tauri::command]
pub fn get_selector_backdrop(state: State<'_, AppState>) -> Result<SelectorBackdropPayload, String> {
    let guard = lock_state(&state);
    let b64 = guard
        .backdrop_png_b64
        .clone()
        .ok_or_else(|| "No backdrop screenshot available".to_string())?;
    let bounds = guard
        .backdrop_bounds
        .ok_or_else(|| "No virtual bounds available".to_string())?;
    Ok(SelectorBackdropPayload {
        image_base64: b64,
        bounds,
        windows: guard.selector_windows.clone(),
        monitors: guard.selector_monitors.clone(),
        last_region: guard.last_capture_region,
        initial_action: guard.pending_selector_action.clone(),
    })
}

pub async fn perform_cancel_capture(app: AppHandle) -> Result<(), String> {
    let restore_main = {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        if guard.phase == CapturePhase::Finishing {
            return Ok(());
        }
        let was_capturing = guard.phase == CapturePhase::Capturing;
        guard.phase = CapturePhase::Idle;
        guard.capture_running.store(false, Ordering::SeqCst);
        guard.auto_scroll.store(false, Ordering::SeqCst);
        guard.delay_cancel.store(true, Ordering::SeqCst);
        guard.backdrop_png_b64 = None;
        guard.backdrop_rgba = None;
        guard.selector_windows.clear();
        guard.selector_monitors.clear();
        guard.pending_selector_action = None;
        guard.active_region = None;
        guard.active_target_hwnd = None;
        guard.hud_rect = None;
        guard.hud_excluded = false;
        if was_capturing {
            guard.raw_frames.clear();
        }
        std::mem::take(&mut guard.main_was_visible)
    };
    close_overlay_windows(&app);
    if restore_main {
        show_main_window(&app);
    }
    let _ = app.emit("capture-cancelled", ());
    Ok(())
}

#[tauri::command]
pub async fn cancel_capture(app: AppHandle) -> Result<(), String> {
    perform_cancel_capture(app).await
}

async fn setup_scroll_capture_inner(
    app: &AppHandle,
    phys_rect: LogicalRect,
    logical_rect: LogicalRect,
    scale: f64,
) -> Result<(), String> {
    let initial_frame =
        grab_physical_rgba(phys_rect.x, phys_rect.y, phys_rect.width, phys_rect.height)?;

    let capture_region = CaptureRegion {
        logical: logical_rect,
        physical: phys_rect,
        scale_factor: scale,
    };

    let running_flag = Arc::new(AtomicBool::new(true));
    let (auto_flag, up_flag) = {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        guard.phase = CapturePhase::Capturing;
        guard.backdrop_png_b64 = None;
        guard.active_region = Some(capture_region);
        guard.raw_frames = vec![initial_frame];
        guard.capture_running = Arc::clone(&running_flag);
        guard.auto_scroll.store(false, Ordering::SeqCst);
        guard.auto_scroll_up.store(false, Ordering::SeqCst);
        (Arc::clone(&guard.auto_scroll), Arc::clone(&guard.auto_scroll_up))
    };

    let border_pad_phys = (3.0 * scale).round().max(3.0) as i32;
    let border_win = WebviewWindowBuilder::new(
        app,
        "region-border",
        WebviewUrl::App("index.html#/region-border".into()),
    )
    .title("ScrollForge Capture Border")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .focused(false)
    .content_protected(true)
    .visible(false)
    .build()
    .map_err(|e| format!("Failed to open region border overlay: {e}"))?;

    #[cfg(windows)]
    if let Ok(hwnd) = border_win.hwnd() {
        strip_dwm_border_and_rounding(hwnd.0 as isize);
    }

    let _ = border_win.set_position(PhysicalPosition::new(
        phys_rect.x - border_pad_phys,
        phys_rect.y - border_pad_phys,
    ));
    let _ = border_win.set_size(PhysicalSize::new(
        (phys_rect.width + border_pad_phys * 2).max(16) as u32,
        (phys_rect.height + border_pad_phys * 2).max(16) as u32,
    ));
    let _ = border_win.set_ignore_cursor_events(true);
    let _ = exclude_overlay_window(&border_win, true);
    let _ = border_win.show();

    let primary_avail =
        get_monitor_work_rect_physical(phys_rect.x + phys_rect.width / 2, phys_rect.y + phys_rect.height / 2);
    let all_monitors = get_all_monitor_work_rects_physical();

    let hud_w_logical = 920.0_f64;
    let hud_h_logical = 64.0_f64;
    let hud_w_phys = ((hud_w_logical * scale).round() as i32).min((primary_avail.width - 16).max(320));
    let hud_h_phys = (hud_h_logical * scale).round() as i32;

    let (hud_x, hud_y) = place_hud(phys_rect, primary_avail, &all_monitors, hud_w_phys, hud_h_phys)
        .unwrap_or((
            (primary_avail.x + primary_avail.width - hud_w_phys - 12).max(primary_avail.x + 8),
            primary_avail.y + 12,
        ));

    let hud_rect = LogicalRect {
        x: hud_x,
        y: hud_y,
        width: hud_w_phys,
        height: hud_h_phys,
    };

    let hud_win = WebviewWindowBuilder::new(
        app,
        "capture-hud",
        WebviewUrl::App("index.html#/capture-hud".into()),
    )
    .title("ScrollForge Capture HUD")
    .inner_size(hud_w_logical, hud_h_logical)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .focused(false)
    .content_protected(true)
    .visible(false)
    .build()
    .map_err(|e| format!("Failed to open capture HUD: {e}"))?;

    #[cfg(windows)]
    if let Ok(hwnd) = hud_win.hwnd() {
        strip_dwm_border_and_rounding(hwnd.0 as isize);
    }

    let _ = hud_win.set_position(PhysicalPosition::new(hud_x, hud_y));
    let _ = hud_win.set_size(PhysicalSize::new(
        hud_w_phys.max(200) as u32,
        hud_h_phys.max(48) as u32,
    ));
    let hud_excluded = exclude_overlay_window(&hud_win, true);
    let _ = hud_win.show();

    {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        guard.hud_rect = Some(hud_rect);
        guard.hud_excluded = hud_excluded;
    }

    let _ = app.emit(
        "capture-progress",
        CaptureProgressPayload {
            frames: 1,
            width: phys_rect.width,
            height: phys_rect.height,
            auto_scroll: false,
            scroll_up: false,
            reached_bottom: false,
            reached_limit: false,
            last_snap_result: None,
            snap_seq: 0,
        },
    );

    let app_handle = app.clone();
    thread::spawn(move || {
        // Clear any stale async key press bits before starting capture polling.
        let _ = get_key_state_flags(0x1B);
        let _ = get_key_state_flags(0x79);
        let _ = get_key_state_flags(0x41);
        let _ = get_key_state_flags(0x53);
        let _ = get_key_state_flags(0x44);

        let mut last_grab_opt = None;
        for _ in 0..3 {
            if let Ok(img) = grab_with_hud_guard(&app_handle, phys_rect, Some(hud_rect), hud_excluded)
            {
                last_grab_opt = Some(img);
                break;
            }
            thread::sleep(Duration::from_millis(60));
        }
        let mut last_grab = match last_grab_opt {
            Some(img) => img,
            None => {
                if running_flag.swap(false, Ordering::SeqCst) {
                    emit_capture_failed(
                        &app_handle,
                        "Failed to capture screen region during polling",
                    );
                    let h = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = perform_cancel_capture(h).await;
                    });
                }
                return;
            }
        };

        let mut pending_dirty = false;
        let mut last_change = Instant::now();
        let mut last_auto_tick = Instant::now();
        let mut waiting_for_scroll = false;
        let mut auto_idle_ticks = 0u32;
        let mut prev_esc_down = false;
        let mut prev_f10_down = false;
        let mut last_esc_tap: Option<Instant> = None;
        let mut hud_alt_keys = HudAltKeyState::default();

        while running_flag.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(100));
            if !running_flag.load(Ordering::SeqCst) {
                break;
            }

            // Edge-detected Esc (0x1B): cancel immediately if HUD/selector has focus,
            // otherwise require double-tap within 600ms so single Esc in target apps is safe.
            let (esc_down, esc_tapped) = get_key_state_flags(0x1B);
            let esc_edge = (!prev_esc_down && esc_down) || esc_tapped;
            prev_esc_down = esc_down;
            if esc_edge {
                let fg = get_foreground_hwnd();
                let hud_hwnd = window_hwnd_isize(&app_handle, "capture-hud");
                let sel_hwnd = window_hwnd_isize(&app_handle, "region-selector");
                let overlay_focused =
                    fg != 0 && (hud_hwnd == Some(fg) || sel_hwnd == Some(fg));
                let double_tapped = last_esc_tap
                    .is_some_and(|prev| prev.elapsed() <= Duration::from_millis(600));
                if overlay_focused || double_tapped {
                    if running_flag.swap(false, Ordering::SeqCst) {
                        let h = app_handle.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = perform_cancel_capture(h).await;
                        });
                    }
                    break;
                } else {
                    last_esc_tap = Some(Instant::now());
                }
            }

            // Edge-detected F10 (0x79), ignored when Shift (0x10) is held.
            let (f10_down, f10_tapped) = get_key_state_flags(0x79);
            let f10_edge = (!prev_f10_down && f10_down) || f10_tapped;
            prev_f10_down = f10_down;
            if f10_edge && !is_key_pressed(0x10) {
                let claimed = {
                    let state_ref = app_handle.state::<AppState>();
                    let mut guard = lock_state(&state_ref);
                    if guard.phase == CapturePhase::Capturing {
                        guard.phase = CapturePhase::Finishing;
                        guard.capture_running.store(false, Ordering::SeqCst);
                        guard.auto_scroll.store(false, Ordering::SeqCst);
                        true
                    } else {
                        false
                    }
                };
                if claimed {
                    running_flag.store(false, Ordering::SeqCst);
                    let h = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Err(err) = finish_inner(h.clone()).await {
                            emit_capture_failed(&h, err);
                        }
                    });
                }
                break;
            }

            // Global HUD shortcuts during active scroll capture (Alt+A, Alt+S, Alt+D).
            if let Some(action) = hud_alt_keys.poll(
                is_key_pressed(0x12),
                is_key_pressed(0x11),
                get_key_state_flags(0x41),
                get_key_state_flags(0x53),
                get_key_state_flags(0x44),
            ) {
                match action {
                    HudShortcutAction::ToggleAutoScroll => {
                        let next = !auto_flag.load(Ordering::SeqCst);
                        let _ = perform_set_auto_scroll(&app_handle, next);
                    }
                    HudShortcutAction::ManualSnap => {
                        let _ = perform_manual_snap(&app_handle);
                    }
                    HudShortcutAction::FlipDirection => {
                        let next_up = !up_flag.load(Ordering::SeqCst);
                        let _ = perform_set_auto_scroll_direction(&app_handle, next_up);
                    }
                }
            }

            let Ok(curr) =
                grab_with_hud_guard(&app_handle, phys_rect, Some(hud_rect), hud_excluded)
            else {
                continue;
            };

            let diff_live = frame_diff_mae(&curr, &last_grab);
            let auto_enabled = auto_flag.load(Ordering::SeqCst);
            let speed = if auto_enabled {
                let state_ref = app_handle.state::<AppState>();
                let guard = lock_state(&state_ref);
                guard.settings.auto_scroll_speed.clone()
            } else {
                String::new()
            };
            let force_capture = auto_enabled
                && should_force_capture_before_auto_scroll_with_speed(
                    waiting_for_scroll,
                    pending_dirty,
                    last_auto_tick.elapsed().as_millis() as u64,
                    &speed,
                );
            if diff_live > 1.8 && !force_capture {
                pending_dirty = true;
                last_grab = curr;
                last_change = Instant::now();
            } else if force_capture
                || (pending_dirty && last_change.elapsed() >= Duration::from_millis(130))
            {
                pending_dirty = false;
                last_grab = curr.clone();
                let state_ref = app_handle.state::<AppState>();
                let (appended, count) = {
                    let mut guard = lock_state(&state_ref);
                    let is_new = guard
                        .raw_frames
                        .last()
                        .map(|prev| {
                            if auto_enabled {
                                has_scroll_progress(prev, &curr)
                            } else {
                                frame_diff_mae(&curr, prev) > 1.8
                            }
                        })
                        .unwrap_or(true);
                    if is_new {
                        guard.raw_frames.push(curr);
                    }
                    (is_new, guard.raw_frames.len())
                };
                if appended {
                    auto_idle_ticks = 0;
                    waiting_for_scroll = false;
                    let est_height = (phys_rect.height as usize)
                        + count.saturating_sub(1) * ((phys_rect.height as usize).max(1) / 2);
                    let reached_limit = est_height >= MAX_OUTPUT_H as usize;
                    if reached_limit {
                        auto_flag.store(false, Ordering::SeqCst);
                    }
                    let _ = app_handle.emit(
                        "capture-progress",
                        CaptureProgressPayload {
                            frames: count,
                            width: phys_rect.width,
                            height: phys_rect.height,
                            auto_scroll: auto_flag.load(Ordering::SeqCst),
                            scroll_up: up_flag.load(Ordering::SeqCst),
                            reached_bottom: false,
                            reached_limit,
                            last_snap_result: None,
                            snap_seq: 0,
                        },
                    );
                }
            }

            if auto_flag.load(Ordering::SeqCst) {
                let (tick_ms, _) = auto_scroll_profile(&speed);
                let ready_after_append =
                    !waiting_for_scroll && last_auto_tick.elapsed() >= Duration::from_millis(tick_ms);
                let idle_ms = auto_scroll_idle_timeout_ms(&speed);
                let idle_timeout =
                    waiting_for_scroll && last_auto_tick.elapsed() >= Duration::from_millis(idle_ms);

                if idle_timeout {
                    let still_unscrolled = {
                        let state_ref = app_handle.state::<AppState>();
                        let guard = lock_state(&state_ref);
                        guard
                            .raw_frames
                            .last()
                            .map(|prev| !has_scroll_progress(prev, &last_grab))
                            .unwrap_or(diff_live < 1.8)
                    };
                    if still_unscrolled {
                        auto_idle_ticks += 1;
                    }
                    waiting_for_scroll = false;
                    if auto_idle_ticks >= AUTO_SCROLL_BOTTOM_IDLE_TICKS {
                        auto_flag.store(false, Ordering::SeqCst);
                        auto_idle_ticks = 0;
                        let count = {
                            let state_ref = app_handle.state::<AppState>();
                            let guard = lock_state(&state_ref);
                            guard.raw_frames.len()
                        };
                        let _ = app_handle.emit(
                            "capture-progress",
                            CaptureProgressPayload {
                                frames: count,
                                width: phys_rect.width,
                                height: phys_rect.height,
                                auto_scroll: false,
                                scroll_up: up_flag.load(Ordering::SeqCst),
                                reached_bottom: true,
                                reached_limit: false,
                                last_snap_result: None,
                                snap_seq: 0,
                            },
                        );
                        continue;
                    }
                }

                if ready_after_append || idle_timeout {
                    last_auto_tick = Instant::now();
                    waiting_for_scroll = true;
                    let delta = auto_scroll_wheel_delta_with_speed(
                        logical_rect.height,
                        up_flag.load(Ordering::SeqCst),
                        &speed,
                    );
                    send_mouse_wheel_at(
                        phys_rect.x + phys_rect.width / 2,
                        phys_rect.y + phys_rect.height / 2,
                        delta,
                    );
                }
            } else {
                waiting_for_scroll = false;
                auto_idle_ticks = 0;
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub async fn start_scroll_capture(
    app: AppHandle,
    selection: SelectionPayload,
) -> Result<(), String> {
    let bounds = {
        let state = app.state::<AppState>();
        let guard = lock_state(&state);
        guard.backdrop_bounds.unwrap_or_else(get_virtual_screen_bounds)
    };

    let phys_rect = resolve_selection_physical_rect(selection, bounds)?;
    let scale = get_scale_for_point(
        phys_rect.x + phys_rect.width / 2,
        phys_rect.y + phys_rect.height / 2,
    );
    let logical_rect = LogicalRect {
        x: ((phys_rect.x as f64) / scale).round() as i32,
        y: ((phys_rect.y as f64) / scale).round() as i32,
        width: ((phys_rect.width as f64) / scale).round().max(24.0) as i32,
        height: ((phys_rect.height as f64) / scale).round().max(24.0) as i32,
    };

    {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        guard.last_capture_region = Some(phys_rect);
        guard.active_target_hwnd = selection.target_hwnd;
        guard.backdrop_rgba = None;
        guard.selector_windows.clear();
        guard.selector_monitors.clear();
    }

    if let Some(target_hwnd) = selection.target_hwnd {
        focus_window_hwnd(target_hwnd);
    }

    if let Some(sel) = app.get_webview_window("region-selector") {
        let _ = exclude_overlay_window(&sel, true);
        let _ = sel.hide();
        let _ = sel.close();
    }
    dwm_flush();
    tokio_sleep_ms(110).await;
    dwm_flush();

    if selection.target_hwnd.is_none() {
        let fg = get_foreground_hwnd();
        if fg != 0 {
            let state = app.state::<AppState>();
            let mut guard = lock_state(&state);
            guard.active_target_hwnd = Some(fg);
        }
    }

    if let Err(err) = setup_scroll_capture_inner(&app, phys_rect, logical_rect, scale).await {
        let _ = perform_cancel_capture(app.clone()).await;
        emit_capture_failed(&app, err.clone());
        return Err(err);
    }

    Ok(())
}

fn close_quick_toast_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("quick-toast") {
        let _ = win.hide();
        let _ = win.close();
    }
}

fn show_quick_toast_window(
    app: &AppHandle,
    anchor_x: i32,
    anchor_y: i32,
    mut payload: QuickToastPayload,
) {
    let seq = {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        guard.quick_toast_seq = guard.quick_toast_seq.wrapping_add(1);
        payload.seq = guard.quick_toast_seq;
        guard.quick_toast_payload = Some(payload.clone());
        guard.quick_toast_seq
    };

    let scale = get_scale_for_point(anchor_x, anchor_y);
    let work_area = get_monitor_work_rect_physical(anchor_x, anchor_y);
    let win_w = (QUICK_TOAST_LOGICAL_W * scale).round().max(280.0) as i32;
    let win_h = (QUICK_TOAST_LOGICAL_H * scale).round().max(130.0) as i32;
    let margin = (QUICK_TOAST_MARGIN * scale).round() as i32;
    let (pos_x, pos_y) = place_quick_toast(work_area, win_w, win_h, margin);

    if let Some(existing) = app.get_webview_window("quick-toast") {
        let _ = existing.set_position(PhysicalPosition::new(pos_x, pos_y));
        let _ = existing.set_size(PhysicalSize::new(win_w as u32, win_h as u32));
        let _ = existing.set_always_on_top(true);
        if let Some(hwnd) = window_hwnd_isize(app, "quick-toast") {
            show_window_no_activate(hwnd);
        } else {
            let _ = existing.show();
        }
        let _ = app.emit_to("quick-toast", "quick-toast-open", payload);
        let _ = seq;
        return;
    }

    if let Ok(win) = WebviewWindowBuilder::new(
        app,
        "quick-toast",
        WebviewUrl::App("index.html#/quick-toast".into()),
    )
    .title("ScrollForge Quick Result")
    .inner_size(QUICK_TOAST_LOGICAL_W, QUICK_TOAST_LOGICAL_H)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .focused(false)
    .visible(false)
    .build()
    {
        disable_window_dwm_transitions(&win);
        let hwnd_opt = window_hwnd_isize(app, "quick-toast");
        if let Some(hwnd) = hwnd_opt {
            strip_dwm_border_and_rounding(hwnd);
        }
        let _ = win.set_position(PhysicalPosition::new(pos_x, pos_y));
        let _ = win.set_size(PhysicalSize::new(win_w as u32, win_h as u32));
        if let Some(hwnd) = hwnd_opt {
            show_window_no_activate(hwnd);
        } else {
            let _ = win.show();
        }
        let _ = app.emit_to("quick-toast", "quick-toast-open", payload);
    }
}

#[tauri::command]
pub async fn instant_capture_region(
    app: AppHandle,
    selection: SelectionPayload,
) -> Result<CaptureCompletedPayload, String> {
    let (bounds, backdrop_opt, snap_after, theme) = {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        let b = guard.backdrop_bounds.unwrap_or_else(get_virtual_screen_bounds);
        let rect = match resolve_selection_physical_rect(selection, b) {
            Ok(r) => r,
            Err(err) => return Err(err),
        };
        guard.phase = CapturePhase::Finishing;
        guard.capture_running.store(false, Ordering::SeqCst);
        guard.auto_scroll.store(false, Ordering::SeqCst);
        guard.delay_cancel.store(true, Ordering::SeqCst);
        guard.last_capture_region = Some(rect);
        guard.backdrop_png_b64 = None;
        guard.selector_windows.clear();
        guard.selector_monitors.clear();
        guard.pending_selector_action = None;
        let img = guard.backdrop_rgba.take();
        (
            b,
            img,
            guard.settings.snap_after_capture.clone(),
            guard.settings.theme.clone(),
        )
    };

    let phys_rect = resolve_selection_physical_rect(selection, bounds)?;
    close_overlay_windows(&app);
    dwm_flush();
    tokio_sleep_ms(30).await;

    let captured = match backdrop_opt {
        Some(ref bg) => crop_backdrop_rgba(bg, bounds, phys_rect)
            .or_else(|_| grab_physical_rgba(phys_rect.x, phys_rect.y, phys_rect.width, phys_rect.height)),
        None => grab_physical_rgba(phys_rect.x, phys_rect.y, phys_rect.width, phys_rect.height),
    };

    let image = match captured {
        Ok(img) => img,
        Err(err) => {
            reset_after_finish(&app);
            show_main_window(&app);
            emit_capture_failed(&app, err.clone());
            return Err(err);
        }
    };

    let center_x = phys_rect.x + phys_rect.width / 2;
    let center_y = phys_rect.y + phys_rect.height / 2;
    let scale = get_scale_for_point(center_x, center_y);

    if snap_after == "quick_copy" {
        let (w, h) = image.dimensions();
        let png_bytes = encode_rgba_as_png(&image)?;
        let copy_ok = copy_png_to_clipboard(&png_bytes);
        let thumb_b64 = generate_thumbnail_jpeg_b64(&image).ok();
        let filename = format!(
            "ScrollForge_snap_{}.png",
            Local::now().format("%Y-%m-%d_%H-%M-%S")
        );
        let capture_id = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos().to_string())
            .unwrap_or_else(|_| filename.clone());
        let payload = CaptureCompletedPayload {
            id: capture_id,
            image_base64: B64.encode(&png_bytes),
            width: w,
            height: h,
            used_frames: 1,
            seam_ys: Vec::new(),
            seam_frames: Vec::new(),
            gaps: Vec::new(),
            filename: filename.clone(),
            reached_limit: false,
        };

        let history_dir = {
            let state = app.state::<AppState>();
            let mut guard = lock_state(&state);
            guard.raw_frames = vec![image.clone()];
            guard.last_stitch_scale = scale;
            guard.dropped_frame_indices.clear();
            guard.overlap_nudges.clear();
            guard.quick_toast_capture = Some(payload.clone());
            guard.quick_toast_image = Some(image.clone());
            guard.phase = CapturePhase::Idle;
            guard.active_region = None;
            guard.active_target_hwnd = None;
            guard.hud_rect = None;
            guard.hud_excluded = false;
            guard.main_was_visible = false;
            guard.config_dir.join("history")
        };

        if let Ok(cached_path) = cache_capture_png(&history_dir, &filename, &png_bytes) {
            try_record_history(&app, &image, &cached_path, filename.clone(), 1, "capture", true);
        }

        let toast_payload = match copy_ok {
            Ok(()) => QuickToastPayload {
                seq: 0,
                kind: "snap".to_string(),
                title: "Copied to clipboard".to_string(),
                subtitle: format!("{w} x {h} px · Ready to paste"),
                theme,
                thumb_base64: thumb_b64,
                width: w,
                height: h,
                filename,
                ocr_text: None,
                ocr_lines: 0,
                ocr_chars: 0,
                ocr_language: None,
                saved_path: None,
                has_capture: true,
            },
            Err(err) => QuickToastPayload {
                seq: 0,
                kind: "error".to_string(),
                title: "Snap captured, clipboard busy".to_string(),
                subtitle: err,
                theme,
                thumb_base64: thumb_b64,
                width: w,
                height: h,
                filename,
                ocr_text: None,
                ocr_lines: 0,
                ocr_chars: 0,
                ocr_language: None,
                saved_path: None,
                has_capture: true,
            },
        };
        show_quick_toast_window(&app, center_x, center_y, toast_payload);
        return Ok(payload);
    }

    let raw_frames = vec![image.clone()];
    record_and_emit_capture(&app, image, raw_frames, scale, 1, Vec::new(), Vec::new(), Vec::new(), false)
}

#[tauri::command]
pub async fn quick_ocr_region(
    app: AppHandle,
    selection: SelectionPayload,
) -> Result<OcrExtractResult, String> {
    let (bounds, backdrop_opt, theme) = {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        let b = guard.backdrop_bounds.unwrap_or_else(get_virtual_screen_bounds);
        let rect = match resolve_selection_physical_rect(selection, b) {
            Ok(r) => r,
            Err(err) => return Err(err),
        };
        guard.phase = CapturePhase::Finishing;
        guard.capture_running.store(false, Ordering::SeqCst);
        guard.auto_scroll.store(false, Ordering::SeqCst);
        guard.delay_cancel.store(true, Ordering::SeqCst);
        guard.last_capture_region = Some(rect);
        guard.backdrop_png_b64 = None;
        guard.selector_windows.clear();
        guard.selector_monitors.clear();
        guard.pending_selector_action = None;
        let img = guard.backdrop_rgba.take();
        (b, img, guard.settings.theme.clone())
    };

    let phys_rect = resolve_selection_physical_rect(selection, bounds)?;
    close_overlay_windows(&app);
    dwm_flush();
    tokio_sleep_ms(20).await;

    let captured = match backdrop_opt {
        Some(ref bg) => crop_backdrop_rgba(bg, bounds, phys_rect)
            .or_else(|_| grab_physical_rgba(phys_rect.x, phys_rect.y, phys_rect.width, phys_rect.height)),
        None => grab_physical_rgba(phys_rect.x, phys_rect.y, phys_rect.width, phys_rect.height),
    };

    let image = match captured {
        Ok(img) => img,
        Err(err) => {
            reset_after_finish(&app);
            return Err(err);
        }
    };

    let center_x = phys_rect.x + phys_rect.width / 2;
    let center_y = phys_rect.y + phys_rect.height / 2;
    let (w, h) = image.dimensions();
    let thumb_b64 = generate_thumbnail_jpeg_b64(&image).ok();
    let png_bytes = encode_rgba_as_png(&image).ok();
    let filename = format!(
        "ScrollForge_ocr_{}.png",
        Local::now().format("%Y-%m-%d_%H-%M-%S")
    );
    let capture_id = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos().to_string())
        .unwrap_or_else(|_| filename.clone());
    let snap_payload = png_bytes.as_ref().map(|bytes| CaptureCompletedPayload {
        id: capture_id,
        image_base64: B64.encode(bytes),
        width: w,
        height: h,
        used_frames: 1,
        seam_ys: Vec::new(),
        seam_frames: Vec::new(),
        gaps: Vec::new(),
        filename: filename.clone(),
        reached_limit: false,
    });

    let img_for_ocr = image.clone();
    let ocr_res = tauri::async_runtime::spawn_blocking(move || {
        crate::ocr::extract_text_from_rgba(&img_for_ocr)
    })
    .await
    .map_err(|e| format!("Quick OCR task failed: {e}"))?;

    {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        guard.phase = CapturePhase::Idle;
        guard.active_region = None;
        guard.active_target_hwnd = None;
        guard.hud_rect = None;
        guard.hud_excluded = false;
        guard.main_was_visible = false;
        guard.quick_toast_capture = snap_payload.clone();
        guard.quick_toast_image = Some(image);
    }

    match ocr_res {
        Ok(res) => {
            let trimmed = res.text.trim();
            if trimmed.is_empty() {
                show_quick_toast_window(
                    &app,
                    center_x,
                    center_y,
                    QuickToastPayload {
                        seq: 0,
                        kind: "ocr_empty".to_string(),
                        title: "No text detected".to_string(),
                        subtitle: "Try selecting a tighter area around clear text".to_string(),
                        theme,
                        thumb_base64: thumb_b64,
                        width: w,
                        height: h,
                        filename,
                        ocr_text: None,
                        ocr_lines: 0,
                        ocr_chars: 0,
                        ocr_language: Some(res.language.clone()),
                        saved_path: None,
                        has_capture: snap_payload.is_some(),
                    },
                );
            } else {
                let _ = clipboard_set_text(&res.text);
                let line_word = if res.lines == 1 { "line" } else { "lines" };
                show_quick_toast_window(
                    &app,
                    center_x,
                    center_y,
                    QuickToastPayload {
                        seq: 0,
                        kind: "ocr".to_string(),
                        title: "Text copied to clipboard".to_string(),
                        subtitle: format!(
                            "{} {} · {} chars · {}",
                            res.lines, line_word, res.chars, res.language
                        ),
                        theme,
                        thumb_base64: thumb_b64,
                        width: w,
                        height: h,
                        filename,
                        ocr_text: Some(res.text.clone()),
                        ocr_lines: res.lines,
                        ocr_chars: res.chars,
                        ocr_language: Some(res.language.clone()),
                        saved_path: None,
                        has_capture: snap_payload.is_some(),
                    },
                );
            }
            Ok(res)
        }
        Err(err) => {
            show_quick_toast_window(
                &app,
                center_x,
                center_y,
                QuickToastPayload {
                    seq: 0,
                    kind: "error".to_string(),
                    title: "Quick OCR failed".to_string(),
                    subtitle: err.clone(),
                    theme,
                    thumb_base64: thumb_b64,
                    width: w,
                    height: h,
                    filename,
                    ocr_text: None,
                    ocr_lines: 0,
                    ocr_chars: 0,
                    ocr_language: None,
                    saved_path: None,
                    has_capture: snap_payload.is_some(),
                },
            );
            Err(err)
        }
    }
}

#[tauri::command]
pub fn get_quick_toast_state(
    state: State<'_, AppState>,
) -> Result<Option<QuickToastPayload>, String> {
    let guard = lock_state(&state);
    Ok(guard.quick_toast_payload.clone())
}

#[tauri::command]
pub fn close_quick_toast(app: AppHandle) -> Result<(), String> {
    close_quick_toast_window(&app);
    Ok(())
}

#[tauri::command]
pub async fn run_quick_toast_action(
    app: AppHandle,
    state: State<'_, AppState>,
    action: String,
) -> Result<Option<QuickToastPayload>, String> {
    match action.as_str() {
        "edit" => {
            let capture_opt = {
                let mut guard = lock_state(&state);
                let cap = guard.quick_toast_capture.clone();
                if let Some(ref c) = cap {
                    guard.latest_capture = Some(c.clone());
                }
                cap
            };
            close_quick_toast_window(&app);
            show_main_window(&app);
            if let Some(payload) = capture_opt {
                let _ = app.emit("capture-completed", payload);
            }
            Ok(None)
        }
        "pin" => {
            let cap = {
                let guard = lock_state(&state);
                guard.quick_toast_capture.clone()
            }
            .ok_or_else(|| "No capture available to pin".to_string())?;
            close_quick_toast_window(&app);
            let _ = pin_composite_image(
                app.clone(),
                state,
                cap.image_base64,
                cap.width,
                cap.height,
                cap.filename,
            )
            .await?;
            Ok(None)
        }
        "save" => {
            let (cap, export_dir) = {
                let guard = lock_state(&state);
                let cap = guard
                    .quick_toast_capture
                    .clone()
                    .ok_or_else(|| "No capture available to save".to_string())?;
                drop(guard);
                let dir = resolve_default_export_dir_for_app(&app, &state)?;
                (cap, dir)
            };
            let png_bytes = decode_b64_png(&cap.image_base64)?;
            let target = unique_path_in_dir(&export_dir, &cap.filename, "png");
            let saved = save_png_bytes_as(&png_bytes, &target)?;
            let saved_str = saved.to_string_lossy().into_owned();
            let updated = {
                let mut guard = lock_state(&state);
                if let Some(ref mut toast) = guard.quick_toast_payload {
                    toast.saved_path = Some(saved_str.clone());
                    toast.title = "Saved to export folder".to_string();
                    toast.subtitle = saved
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or(&cap.filename)
                        .to_string();
                }
                guard.quick_toast_payload.clone()
            };
            if let Some(ref payload) = updated {
                let _ = app.emit_to("quick-toast", "quick-toast-open", payload.clone());
            }
            Ok(updated)
        }
        "open_folder" => {
            let saved_path = {
                let guard = lock_state(&state);
                guard
                    .quick_toast_payload
                    .as_ref()
                    .and_then(|t| t.saved_path.clone())
            };
            close_quick_toast_window(&app);
            if let Some(path) = saved_path {
                reveal_in_folder(path)?;
            } else {
                let dir = resolve_default_export_dir_for_app(&app, &state)?;
                reveal_in_folder(dir.to_string_lossy().into_owned())?;
            }
            Ok(None)
        }
        "ocr" => {
            let img = {
                let guard = lock_state(&state);
                guard.quick_toast_image.clone()
            }
            .ok_or_else(|| "No capture image available for OCR".to_string())?;

            let ocr_res = tauri::async_runtime::spawn_blocking(move || {
                crate::ocr::extract_text_from_rgba(&img)
            })
            .await
            .map_err(|e| format!("OCR task failed: {e}"))?;

            let updated = {
                let mut guard = lock_state(&state);
                if let Some(ref mut toast) = guard.quick_toast_payload {
                    match ocr_res {
                        Ok(res) if !res.text.trim().is_empty() => {
                            let _ = clipboard_set_text(&res.text);
                            let line_word = if res.lines == 1 { "line" } else { "lines" };
                            toast.kind = "ocr".to_string();
                            toast.title = "Text copied to clipboard".to_string();
                            toast.subtitle = format!(
                                "{} {} · {} chars · {}",
                                res.lines, line_word, res.chars, res.language
                            );
                            toast.ocr_text = Some(res.text);
                            toast.ocr_lines = res.lines;
                            toast.ocr_chars = res.chars;
                            toast.ocr_language = Some(res.language);
                        }
                        Ok(res) => {
                            toast.kind = "ocr_empty".to_string();
                            toast.title = "No text detected".to_string();
                            toast.subtitle = "Try selecting a tighter area around text".to_string();
                            toast.ocr_text = None;
                            toast.ocr_language = Some(res.language);
                        }
                        Err(err) => {
                            toast.kind = "error".to_string();
                            toast.title = "OCR failed".to_string();
                            toast.subtitle = err;
                        }
                    }
                }
                guard.quick_toast_payload.clone()
            };
            if let Some(ref payload) = updated {
                let _ = app.emit_to("quick-toast", "quick-toast-open", payload.clone());
            }
            Ok(updated)
        }
        "copy_text" => {
            let text = {
                let guard = lock_state(&state);
                guard
                    .quick_toast_payload
                    .as_ref()
                    .and_then(|t| t.ocr_text.clone())
            }
            .ok_or_else(|| "No extracted text available".to_string())?;
            clipboard_set_text(&text)?;
            let cur = {
                let guard = lock_state(&state);
                guard.quick_toast_payload.clone()
            };
            Ok(cur)
        }
        "copy_image" => {
            let cap = {
                let guard = lock_state(&state);
                guard.quick_toast_capture.clone()
            }
            .ok_or_else(|| "No capture available to copy".to_string())?;
            let bytes = decode_b64_png(&cap.image_base64)?;
            copy_png_to_clipboard(&bytes)?;
            let cur = {
                let guard = lock_state(&state);
                guard.quick_toast_payload.clone()
            };
            Ok(cur)
        }
        other => Err(format!("Unknown quick toast action: {other}")),
    }
}

#[tauri::command]
pub fn get_capture_status(state: State<'_, AppState>) -> Result<CaptureProgressPayload, String> {
    let guard = lock_state(&state);
    let (width, height) = guard
        .active_region
        .map(|r| (r.physical.width, r.physical.height))
        .unwrap_or((0, 0));
    Ok(CaptureProgressPayload {
        frames: guard.raw_frames.len(),
        width,
        height,
        auto_scroll: guard.auto_scroll.load(Ordering::SeqCst),
        scroll_up: guard.auto_scroll_up.load(Ordering::SeqCst),
        reached_bottom: false,
        reached_limit: false,
        last_snap_result: None,
        snap_seq: guard.manual_snap_seq,
    })
}

fn perform_set_auto_scroll(app: &AppHandle, enabled: bool) -> Result<CaptureProgressPayload, String> {
    let state = app.state::<AppState>();
    let guard = lock_state(&state);
    if guard.phase != CapturePhase::Capturing {
        return Err("No active capture session".to_string());
    }
    guard.auto_scroll.store(enabled, Ordering::SeqCst);
    let (width, height) = guard
        .active_region
        .map(|r| (r.physical.width, r.physical.height))
        .unwrap_or((0, 0));
    let payload = CaptureProgressPayload {
        frames: guard.raw_frames.len(),
        width,
        height,
        auto_scroll: enabled,
        scroll_up: guard.auto_scroll_up.load(Ordering::SeqCst),
        reached_bottom: false,
        reached_limit: false,
        last_snap_result: None,
        snap_seq: guard.manual_snap_seq,
    };
    let target_hwnd = guard.active_target_hwnd;
    drop(guard);
    let _ = app.emit("capture-progress", payload.clone());
    if enabled {
        if let Some(hwnd) = target_hwnd {
            focus_window_hwnd(hwnd);
        }
    }
    Ok(payload)
}

#[tauri::command]
pub fn set_auto_scroll(app: AppHandle, enabled: bool) -> Result<CaptureProgressPayload, String> {
    perform_set_auto_scroll(&app, enabled)
}

fn perform_set_auto_scroll_direction(
    app: &AppHandle,
    up: bool,
) -> Result<CaptureProgressPayload, String> {
    let state = app.state::<AppState>();
    let guard = lock_state(&state);
    if guard.phase != CapturePhase::Capturing {
        return Err("No active capture session".to_string());
    }
    guard.auto_scroll_up.store(up, Ordering::SeqCst);
    let (width, height) = guard
        .active_region
        .map(|r| (r.physical.width, r.physical.height))
        .unwrap_or((0, 0));
    let payload = CaptureProgressPayload {
        frames: guard.raw_frames.len(),
        width,
        height,
        auto_scroll: guard.auto_scroll.load(Ordering::SeqCst),
        scroll_up: up,
        reached_bottom: false,
        reached_limit: false,
        last_snap_result: None,
        snap_seq: guard.manual_snap_seq,
    };
    drop(guard);
    let _ = app.emit("capture-progress", payload.clone());
    Ok(payload)
}

#[tauri::command]
pub fn set_auto_scroll_direction(
    app: AppHandle,
    up: bool,
) -> Result<CaptureProgressPayload, String> {
    perform_set_auto_scroll_direction(&app, up)
}

fn perform_manual_snap(app: &AppHandle) -> Result<CaptureProgressPayload, String> {
    let state = app.state::<AppState>();
    let (region, hud_rect, hud_excluded) = {
        let guard = lock_state(&state);
        if guard.phase != CapturePhase::Capturing {
            return Err("No active capture session".to_string());
        }
        let region = guard
            .active_region
            .ok_or_else(|| "No active capture region".to_string())?;
        (region, guard.hud_rect, guard.hud_excluded)
    };

    let curr = grab_with_hud_guard(app, region.physical, hud_rect, hud_excluded)?;

    let mut guard = lock_state(&state);
    if guard.phase != CapturePhase::Capturing {
        return Err("Capture session ended".to_string());
    }
    let mae = guard.raw_frames.last().map(|prev| frame_diff_mae(&curr, prev));
    let should_push = should_accept_manual_snap(mae);
    if should_push {
        guard.raw_frames.push(curr);
    }
    guard.manual_snap_seq = guard.manual_snap_seq.wrapping_add(1).max(1);

    let payload = CaptureProgressPayload {
        frames: guard.raw_frames.len(),
        width: region.physical.width,
        height: region.physical.height,
        auto_scroll: guard.auto_scroll.load(Ordering::SeqCst),
        scroll_up: guard.auto_scroll_up.load(Ordering::SeqCst),
        reached_bottom: false,
        reached_limit: false,
        last_snap_result: Some(if should_push { "added" } else { "unchanged" }.to_string()),
        snap_seq: guard.manual_snap_seq,
    };
    drop(guard);
    let _ = app.emit("capture-progress", payload.clone());
    Ok(payload)
}

#[tauri::command]
pub async fn manual_snap(app: AppHandle) -> Result<CaptureProgressPayload, String> {
    tauri::async_runtime::spawn_blocking(move || perform_manual_snap(&app))
        .await
        .map_err(|e| format!("Manual snap task failed: {e}"))?
}

#[allow(clippy::too_many_arguments)]
fn record_and_emit_capture(
    app: &AppHandle,
    image: RgbaImage,
    raw_frames: Vec<RgbaImage>,
    scale: f64,
    used_frames: usize,
    seam_ys: Vec<u32>,
    seam_frames: Vec<usize>,
    gaps: Vec<crate::stitcher::SeamGap>,
    reached_limit: bool,
) -> Result<CaptureCompletedPayload, String> {
    let (w, h) = image.dimensions();
    let png_bytes = match encode_rgba_as_png(&image) {
        Ok(b) => b,
        Err(err) => {
            {
                let state = app.state::<AppState>();
                let mut guard = lock_state(&state);
                guard.raw_frames = raw_frames;
            }
            reset_after_finish(app);
            show_main_window(app);
            emit_capture_failed(app, err.clone());
            return Err(err);
        }
    };

    let filename = format!(
        "ScrollForge_capture_{}.png",
        Local::now().format("%Y-%m-%d_%H-%M-%S")
    );
    let capture_id = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos().to_string())
        .unwrap_or_else(|_| filename.clone());
    let payload = CaptureCompletedPayload {
        id: capture_id,
        image_base64: B64.encode(&png_bytes),
        width: w,
        height: h,
        used_frames,
        seam_ys,
        seam_frames,
        gaps,
        filename: filename.clone(),
        reached_limit,
    };

    let history_dir = {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        guard.raw_frames = raw_frames;
        guard.last_stitch_scale = scale;
        guard.dropped_frame_indices.clear();
        guard.overlap_nudges.clear();
        guard.latest_capture = Some(payload.clone());
        guard.phase = CapturePhase::Idle;
        guard.active_region = None;
        guard.active_target_hwnd = None;
        guard.hud_rect = None;
        guard.hud_excluded = false;
        guard.main_was_visible = false;
        guard.config_dir.join("history")
    };

    if let Ok(cached_path) = cache_capture_png(&history_dir, &filename, &png_bytes) {
        try_record_history(
            app,
            &image,
            &cached_path,
            filename,
            used_frames,
            "capture",
            true,
        );
    }

    show_main_window(app);
    let _ = app.emit("capture-completed", payload.clone());
    Ok(payload)
}

async fn finish_inner(app: AppHandle) -> Result<CaptureCompletedPayload, String> {
    let (frames, min_conf, region) = {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        guard.capture_running.store(false, Ordering::SeqCst);
        guard.auto_scroll.store(false, Ordering::SeqCst);
        (
            std::mem::take(&mut guard.raw_frames),
            guard.settings.stitch_min_confidence,
            guard.active_region,
        )
    };

    close_overlay_windows(&app);
    tokio_sleep_ms(40).await;

    let mut final_frames = frames;
    if final_frames.is_empty() {
        if let Some(reg) = region {
            match grab_physical_rgba(
                reg.physical.x,
                reg.physical.y,
                reg.physical.width,
                reg.physical.height,
            ) {
                Ok(img) => final_frames.push(img),
                Err(err) => {
                    reset_after_finish(&app);
                    show_main_window(&app);
                    emit_capture_failed(&app, err.clone());
                    return Err(err);
                }
            }
        }
    }

    let scale = region.map(|r| r.scale_factor).unwrap_or(1.0);
    let mut stitcher = ScrollStitcher::with_scale(scale);
    stitcher.min_confidence = min_conf;
    let res = match stitcher.stitch(&final_frames) {
        Ok(r) => r,
        Err(err) => {
            {
                let state = app.state::<AppState>();
                let mut guard = lock_state(&state);
                guard.raw_frames = final_frames;
            }
            reset_after_finish(&app);
            show_main_window(&app);
            emit_capture_failed(&app, err.clone());
            return Err(err);
        }
    };

    record_and_emit_capture(
        &app,
        res.image,
        final_frames,
        scale,
        res.used_frames,
        res.seam_ys,
        res.seam_frames,
        res.gaps,
        res.reached_limit,
    )
}

fn reset_after_finish(app: &AppHandle) {
    let state = app.state::<AppState>();
    let mut guard = lock_state(&state);
    guard.phase = CapturePhase::Idle;
    guard.active_region = None;
    guard.active_target_hwnd = None;
    guard.hud_rect = None;
    guard.hud_excluded = false;
    guard.main_was_visible = false;
}

pub async fn perform_finish_capture(app: AppHandle) -> Result<CaptureCompletedPayload, String> {
    {
        let state = app.state::<AppState>();
        let mut guard = lock_state(&state);
        if guard.phase != CapturePhase::Capturing {
            return Err("No active capture session to finish".to_string());
        }
        guard.phase = CapturePhase::Finishing;
        guard.capture_running.store(false, Ordering::SeqCst);
        guard.auto_scroll.store(false, Ordering::SeqCst);
    }
    finish_inner(app).await
}

#[tauri::command]
pub async fn finish_scroll_capture(app: AppHandle) -> Result<CaptureCompletedPayload, String> {
    perform_finish_capture(app).await
}

#[tauri::command]
pub fn take_latest_capture(
    state: State<'_, AppState>,
) -> Result<Option<CaptureCompletedPayload>, String> {
    let mut guard = lock_state(&state);
    Ok(guard.latest_capture.take())
}

#[tauri::command]
pub fn open_image_file(app: AppHandle, path: String) -> Result<ImagePayload, String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err(format!("Image file not found: {}", p.display()));
    }
    let img = image::open(p).map_err(|e| format!("Could not read image file: {e}"))?;
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let png_bytes = encode_rgba_as_png(&rgba)?;

    let filename = p
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("image.png")
        .to_string();

    try_record_history(&app, &rgba, p, filename.clone(), 1, "opened", false);

    Ok(ImagePayload {
        image_base64: B64.encode(png_bytes),
        width: w,
        height: h,
        filename,
    })
}

#[tauri::command]
pub fn paste_clipboard_image() -> Result<ImagePayload, String> {
    let (png_bytes, w, h) = read_png_from_clipboard()?;
    let filename = format!("Clipboard_{}.png", Local::now().format("%Y-%m-%d_%H-%M-%S"));
    Ok(ImagePayload {
        image_base64: B64.encode(png_bytes),
        width: w,
        height: h,
        filename,
    })
}

#[tauri::command]
pub fn save_composite_image(
    app: AppHandle,
    png_base64: String,
    path: String,
) -> Result<String, String> {
    let png_bytes = decode_b64_png(&png_base64)?;
    let saved = save_png_bytes_as(&png_bytes, Path::new(&path))?;
    if let Ok(rgba) = decode_png_to_rgba(&png_bytes) {
        let name = saved
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("saved.png")
            .to_string();
        try_record_history(&app, &rgba, &saved, name, 1, "saved", false);
    }
    Ok(saved.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn save_all_frames(
    app: AppHandle,
    state: State<'_, AppState>,
    png_base64: String,
    dir: String,
    prefix: String,
) -> Result<usize, String> {
    let png_bytes = decode_b64_png(&png_base64)?;
    let raw_frames = {
        let guard = lock_state(&state);
        guard.raw_frames.clone()
    };
    let saved = save_all_session(&png_bytes, &raw_frames, Path::new(&dir), &prefix)?;
    if let Some(stitched_path) = saved.first() {
        if let Ok(rgba) = decode_png_to_rgba(&png_bytes) {
            let name = stitched_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("stitched.png")
                .to_string();
            try_record_history(
                &app,
                &rgba,
                stitched_path,
                name,
                raw_frames.len().max(1),
                "saved",
                false,
            );
        }
    }
    Ok(saved.len())
}

#[tauri::command]
pub fn copy_composite_image(png_base64: String) -> Result<(), String> {
    let png_bytes = decode_b64_png(&png_base64)?;
    copy_png_to_clipboard(&png_bytes)
}

#[tauri::command]
pub fn export_composite_pdf(
    png_base64: String,
    path: String,
    mode: String,
) -> Result<String, String> {
    let png_bytes = decode_b64_png(&png_base64)?;
    let saved = export_pdf_from_png(&png_bytes, Path::new(&path), &mode)?;
    Ok(saved.to_string_lossy().into_owned())
}

pub fn resolve_export_dir(
    setting: Option<&str>,
    pictures: Option<PathBuf>,
    fallback: PathBuf,
) -> PathBuf {
    if let Some(custom) = setting.map(str::trim).filter(|s| !s.is_empty()) {
        return PathBuf::from(custom);
    }
    pictures.unwrap_or(fallback).join("ScrollForge")
}

fn resolve_default_export_dir_for_app(
    app: &AppHandle,
    state: &State<'_, AppState>,
) -> Result<PathBuf, String> {
    let setting_dir = {
        let guard = lock_state(state);
        guard.settings.default_export_dir.clone()
    };
    let pictures = app.path().picture_dir().ok();
    let fallback = app
        .path()
        .document_dir()
        .unwrap_or_else(|_| std::env::temp_dir());
    let dir = resolve_export_dir(setting_dir.as_deref(), pictures, fallback);
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create default export folder: {e}"))?;
    Ok(dir)
}

#[tauri::command]
pub fn get_default_export_dir(app: AppHandle, state: State<'_, AppState>) -> Result<String, String> {
    let dir = resolve_default_export_dir_for_app(&app, &state)?;
    Ok(dir.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn quick_export_and_copy(
    app: AppHandle,
    state: State<'_, AppState>,
    png_base64: String,
    filename: String,
    format: String,
    copy_mode: String,
) -> Result<QuickExportResult, String> {
    let ext = match format.as_str() {
        "png" => "png",
        "pdf_paginated" | "pdf_continuous" => "pdf",
        other => return Err(format!("Unsupported quick export format: {other}")),
    };
    if copy_mode != "path" && copy_mode != "file" {
        return Err(format!("Unsupported copy mode: {copy_mode}"));
    }

    let png_bytes = decode_b64_png(&png_base64)?;
    let dir = resolve_default_export_dir_for_app(&app, &state)?;
    let target_path = unique_path_in_dir(&dir, &filename, ext);

    let format_clone = format.clone();
    let copy_mode_clone = copy_mode.clone();
    let target_clone = target_path.clone();

    let (saved_path, rgba_for_history) = tauri::async_runtime::spawn_blocking(move || {
        let saved = match format_clone.as_str() {
            "png" => save_png_bytes_as(&png_bytes, &target_clone)?,
            "pdf_paginated" => export_pdf_from_png(&png_bytes, &target_clone, "paginated")?,
            "pdf_continuous" => export_pdf_from_png(&png_bytes, &target_clone, "continuous")?,
            other => return Err(format!("Unsupported quick export format: {other}")),
        };

        if copy_mode_clone == "file" {
            copy_files_to_clipboard(std::slice::from_ref(&saved))?;
        } else {
            let path_str = saved.to_string_lossy();
            clipboard_set_text(&path_str)?;
        }

        let rgba = if format_clone == "png" {
            decode_png_to_rgba(&png_bytes).ok()
        } else {
            None
        };
        Ok::<(PathBuf, Option<RgbaImage>), String>((saved, rgba))
    })
    .await
    .map_err(|e| format!("Quick export worker failed: {e}"))??;

    let out_name = saved_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("ScrollForge_export")
        .to_string();

    if let Some(rgba) = rgba_for_history {
        try_record_history(&app, &rgba, &saved_path, out_name.clone(), 1, "saved", false);
    }

    Ok(QuickExportResult {
        path: saved_path.to_string_lossy().into_owned(),
        filename: out_name,
        copy_mode,
    })
}

#[tauri::command]
pub async fn export_ai_slices_and_copy(
    app: AppHandle,
    state: State<'_, AppState>,
    png_base64: String,
    filename: String,
    copy_mode: String,
) -> Result<AiSlicesResult, String> {
    if copy_mode != "paths" && copy_mode != "files" {
        return Err(format!("Unsupported slice copy mode: {copy_mode}"));
    }

    let png_bytes = decode_b64_png(&png_base64)?;
    let dir = resolve_default_export_dir_for_app(&app, &state)?;
    let stem = sanitize_filename_stem(&filename);
    let slice_dir = unique_dir_in_dir(&dir, &format!("{stem}_slices"));

    let slice_dir_clone = slice_dir.clone();
    let copy_mode_clone = copy_mode.clone();

    let saved_paths = tauri::async_runtime::spawn_blocking(move || {
        let paths = export_ai_slices_from_png(
            &png_bytes,
            &slice_dir_clone,
            AI_SLICE_MAX_HEIGHT,
            AI_SLICE_OVERLAP,
        )?;
        if copy_mode_clone == "files" {
            copy_files_to_clipboard(&paths)?;
        } else {
            let joined = paths
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("\n");
            clipboard_set_text(&joined)?;
        }
        Ok::<Vec<PathBuf>, String>(paths)
    })
    .await
    .map_err(|e| format!("AI slice worker failed: {e}"))??;

    let path_strings: Vec<String> = saved_paths
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let count = path_strings.len();

    Ok(AiSlicesResult {
        dir: slice_dir.to_string_lossy().into_owned(),
        paths: path_strings,
        count,
        copy_mode,
    })
}

#[tauri::command]
pub fn reveal_in_folder(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err(format!("Path not found: {}", p.display()));
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = std::process::Command::new("explorer");
        if p.is_file() {
            cmd.raw_arg(format!("/select,\"{}\"", p.display()));
        } else {
            cmd.arg(p);
        }
        cmd.spawn()
            .map_err(|e| format!("Failed to open Explorer: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("Reveal in folder is only supported on Windows".to_string())
    }
}

#[tauri::command]
pub async fn pin_composite_image(
    app: AppHandle,
    state: State<'_, AppState>,
    png_base64: String,
    width: u32,
    height: u32,
    filename: String,
) -> Result<String, String> {
    let png_bytes = decode_b64_png(&png_base64)?;
    let clean_b64 = B64.encode(png_bytes);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let label = format!("pin-{stamp}");

    {
        let mut guard = lock_state(&state);
        guard.pinned_images.insert(
            label.clone(),
            ImagePayload {
                image_base64: clean_b64,
                width: width.max(1),
                height: height.max(1),
                filename: filename.clone(),
            },
        );
    }

    let w = width.max(1) as f64;
    let h = height.max(1) as f64;
    let max_w = 560.0;
    let max_h = 640.0;
    let scale = (max_w / w).min(max_h / h).min(1.0);
    let win_w = (w * scale).round().clamp(220.0, max_w);
    let win_h = (h * scale).round().clamp(160.0, max_h);

    let url = WebviewUrl::App(format!("index.html#/pin?id={label}").into());
    if let Err(err) = WebviewWindowBuilder::new(&app, &label, url)
        .title(format!("Pin · {filename}"))
        .decorations(false)
        .always_on_top(true)
        .resizable(true)
        .inner_size(win_w, win_h)
        .min_inner_size(180.0, 140.0)
        .build()
    {
        let mut guard = lock_state(&state);
        guard.pinned_images.remove(&label);
        return Err(format!("Failed to create pinned window: {err}"));
    }

    Ok(label)
}

#[tauri::command]
pub fn get_pinned_image(state: State<'_, AppState>, id: String) -> Result<ImagePayload, String> {
    let guard = lock_state(&state);
    guard
        .pinned_images
        .get(&id)
        .cloned()
        .ok_or_else(|| "Pinned image not found".to_string())
}

#[tauri::command]
pub fn get_session_frames_meta(state: State<'_, AppState>) -> Result<SessionFramesMeta, String> {
    let guard = lock_state(&state);
    Ok(SessionFramesMeta {
        total_frames: guard.raw_frames.len(),
        dropped_indices: guard.dropped_frame_indices.clone(),
        overlap_nudges: guard.overlap_nudges.clone(),
    })
}

/// Stitches `frames` minus the dropped ones. Nudges, seams and gaps all use the original indices.
fn stitch_without(
    stitcher: &ScrollStitcher,
    frames: &[RgbaImage],
    dropped: &[usize],
    nudges: &HashMap<usize, i32>,
) -> Result<StitchResult, String> {
    let kept: Vec<usize> = (0..frames.len()).filter(|i| !dropped.contains(i)).collect();
    if kept.is_empty() {
        return Err("Cannot drop every captured frame".to_string());
    }
    let images: Vec<RgbaImage> = kept.iter().map(|&i| frames[i].clone()).collect();
    let nudges = kept
        .iter()
        .enumerate()
        .filter_map(|(pos, i)| nudges.get(i).map(|n| (pos, *n)))
        .collect();
    let mut res = stitcher.stitch_with_overrides(&images, &nudges)?;
    for frame in &mut res.seam_frames {
        *frame = kept[*frame];
    }
    for gap in &mut res.gaps {
        gap.frame_index = kept[gap.frame_index];
    }
    Ok(res)
}

// Runs off the main thread: re-stitching a long capture would freeze the window.
#[tauri::command(async)]
pub fn restitch_session(
    state: State<'_, AppState>,
    dropped_indices: Vec<usize>,
    overlap_nudges: HashMap<usize, i32>,
) -> Result<CaptureCompletedPayload, String> {
    let (raw_frames, scale, min_conf, prev_name) = {
        let guard = lock_state(&state);
        if guard.raw_frames.is_empty() {
            return Err("No captured frames available to restitch".to_string());
        }
        let name = guard
            .latest_capture
            .as_ref()
            .map(|c| c.filename.clone())
            .unwrap_or_else(|| {
                format!(
                    "ScrollForge_capture_{}.png",
                    Local::now().format("%Y-%m-%d_%H-%M-%S")
                )
            });
        (
            guard.raw_frames.clone(),
            guard.last_stitch_scale,
            guard.settings.stitch_min_confidence,
            name,
        )
    };

    let mut stitcher = ScrollStitcher::with_scale(scale);
    stitcher.min_confidence = min_conf;
    let res = stitch_without(&stitcher, &raw_frames, &dropped_indices, &overlap_nudges)?;
    let (w, h) = res.image.dimensions();
    let png_bytes = encode_rgba_as_png(&res.image)?;

    let capture_id = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos().to_string())
        .unwrap_or_else(|_| prev_name.clone());
    let payload = CaptureCompletedPayload {
        id: capture_id,
        image_base64: B64.encode(png_bytes),
        width: w,
        height: h,
        used_frames: res.used_frames,
        seam_ys: res.seam_ys,
        seam_frames: res.seam_frames,
        gaps: res.gaps,
        filename: prev_name,
        reached_limit: res.reached_limit,
    };

    {
        let mut guard = lock_state(&state);
        guard.dropped_frame_indices = dropped_indices;
        guard.overlap_nudges = overlap_nudges;
        guard.latest_capture = Some(payload.clone());
    }

    Ok(payload)
}

#[tauri::command]
pub async fn extract_image_text(png_base64: String) -> Result<OcrExtractResult, String> {
    let png_bytes = decode_b64_png(&png_base64)?;
    tauri::async_runtime::spawn_blocking(move || crate::ocr::extract_text_from_png_bytes(&png_bytes))
        .await
        .map_err(|e| format!("OCR worker failed: {e}"))?
}

#[tauri::command]
pub fn copy_text_to_clipboard(text: String) -> Result<(), String> {
    clipboard_set_text(&text)
}

#[tauri::command]
pub fn get_recent_captures(state: State<'_, AppState>) -> Result<Vec<RecentCaptureEntry>, String> {
    let path = {
        let guard = lock_state(&state);
        guard.history_path.clone()
    };
    Ok(load_history(&path))
}

#[tauri::command]
pub fn remove_recent_capture(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<RecentCaptureEntry>, String> {
    let path = {
        let guard = lock_state(&state);
        guard.history_path.clone()
    };
    let next = remove_recent(&path, &id)?;
    let _ = app.emit("recent-captures-updated", ());
    Ok(next)
}

#[tauri::command]
pub fn clear_recent_captures(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let path = {
        let guard = lock_state(&state);
        guard.history_path.clone()
    };
    clear_recent(&path)?;
    let _ = app.emit("recent-captures-updated", ());
    Ok(())
}

#[tauri::command]
pub fn get_tray_menu_state(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<TrayMenuOpenPayload, String> {
    let (seq, direction, settings, update_version, update_ready) = {
        let guard = lock_state(&state);
        (
            guard.tray_menu_seq,
            guard.tray_menu_direction,
            guard.settings.clone(),
            guard.tray_update_version.clone(),
            guard.tray_update_ready,
        )
    };
    Ok(TrayMenuOpenPayload {
        seq,
        direction: direction.to_string(),
        theme: settings.theme,
        capture_hotkey: settings.capture_hotkey,
        capture_hotkey_alt: settings.capture_hotkey_alt,
        ocr_hotkey: settings.ocr_hotkey,
        replace_win_shift_s: settings.replace_win_shift_s,
        replace_print_screen: settings.replace_print_screen,
        version: app.package_info().version.to_string(),
        update_version,
        update_ready,
    })
}

#[tauri::command]
pub fn set_tray_update_status(
    app: AppHandle,
    state: State<'_, AppState>,
    version: Option<String>,
    ready: bool,
) -> Result<(), String> {
    let clean_ver = version.and_then(|v| {
        let trimmed = v.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    });
    let effective_ready = ready && clean_ver.is_some();
    {
        let mut guard = lock_state(&state);
        guard.tray_update_version = clean_ver.clone();
        guard.tray_update_ready = effective_ready;
    }
    let _ = app.emit_to(
        "tray-menu",
        "tray-update-status",
        serde_json::json!({
            "version": clean_ver,
            "ready": effective_ready,
        }),
    );
    Ok(())
}

#[tauri::command]
pub fn close_tray_menu(app: AppHandle) -> Result<(), String> {
    hide_tray_menu_animated(&app);
    Ok(())
}

#[tauri::command]
pub async fn run_tray_action(
    app: AppHandle,
    state: State<'_, AppState>,
    action: String,
) -> Result<(), String> {
    match action.as_str() {
        "capture" | "capture_scroll" => {
            hide_tray_menu_immediate(&app);
            tokio_sleep_ms(30).await;
            trigger_region_selection_with_mode(app, Some("scroll")).await?;
            Ok(())
        }
        "capture_snap" => {
            hide_tray_menu_immediate(&app);
            tokio_sleep_ms(30).await;
            trigger_region_selection_with_mode(app, Some("snap")).await?;
            Ok(())
        }
        "capture_ocr" => {
            hide_tray_menu_immediate(&app);
            tokio_sleep_ms(30).await;
            trigger_region_selection_with_mode(app, Some("ocr")).await?;
            Ok(())
        }
        "open_studio" => {
            hide_tray_menu_animated(&app);
            show_main_window(&app);
            Ok(())
        }
        "open_settings" => {
            hide_tray_menu_animated(&app);
            show_main_window(&app);
            let _ = app.emit_to("main", "open-settings", ());
            Ok(())
        }
        "open_export_folder" => {
            hide_tray_menu_animated(&app);
            let dir = resolve_default_export_dir_for_app(&app, &state)?;
            reveal_in_folder(dir.to_string_lossy().into_owned())
        }
        "install_update" => {
            hide_tray_menu_animated(&app);
            show_main_window(&app);
            let _ = app.emit_to("main", "tray-trigger-update", ());
            Ok(())
        }
        "quit" => {
            hide_tray_menu_immediate(&app);
            close_quick_toast_window(&app);
            close_overlay_windows(&app);
            app.exit(0);
            Ok(())
        }
        other => Err(format!("Unknown tray action: {other}")),
    }
}

#[tauri::command]
pub fn open_releases_page() -> Result<(), String> {
    const RELEASES_URL: &str = "https://github.com/UnnamedPeople-Chin/ScrollForge/releases";
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("cmd")
            .args(["/C", "start", "", RELEASES_URL])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("Opening Releases page is only supported on Windows".to_string())
    }
}

#[allow(dead_code)]
fn _ensure_image_formats_linked() -> ImageFormat {
    ImageFormat::Png
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(x: i32, y: i32, width: i32, height: i32) -> LogicalRect {
        LogicalRect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn place_hud_prefers_below_and_never_intersects_rect() {
        let avail = r(0, 0, 1920, 1040);
        let rect = r(200, 150, 800, 600);
        let pos = place_hud(rect, avail, &[avail], 600, 54).expect("slot below");
        let hud = r(pos.0, pos.1, 600, 54);
        assert!(!rects_intersect(hud, rect));
        assert!(hud.y >= rect.y + rect.height);
    }

    #[test]
    fn place_hud_falls_back_above_right_left_and_other_monitor() {
        let avail = r(0, 0, 1920, 1040);
        // Bottom touches work area -> should go above
        let rect_bottom = r(200, 400, 800, 640);
        let pos = place_hud(rect_bottom, avail, &[avail], 600, 54).expect("slot above");
        assert!(!rects_intersect(r(pos.0, pos.1, 600, 54), rect_bottom));

        // Full height on left -> should go right
        let rect_left = r(0, 0, 900, 1040);
        let pos = place_hud(rect_left, avail, &[avail], 600, 54).expect("slot right");
        assert!(!rects_intersect(r(pos.0, pos.1, 600, 54), rect_left));

        // Full height on right -> should go left
        let rect_right = r(1000, 0, 920, 1040);
        let pos = place_hud(rect_right, avail, &[avail], 600, 54).expect("slot left");
        assert!(!rects_intersect(r(pos.0, pos.1, 600, 54), rect_right));

        // Full primary monitor -> should use second monitor
        let second = r(1920, 0, 1920, 1040);
        let pos = place_hud(avail, avail, &[avail, second], 600, 54).expect("slot on second monitor");
        assert!(!rects_intersect(r(pos.0, pos.1, 600, 54), avail));
        assert!(pos.0 >= second.x);

        // Full single monitor -> returns None
        assert_eq!(place_hud(avail, avail, &[avail], 600, 54), None);
    }

    #[test]
    fn auto_scroll_wheel_delta_direction_and_scale() {
        assert_eq!(auto_scroll_wheel_delta(300, false), -120);
        assert_eq!(auto_scroll_wheel_delta(300, true), 120);
        assert_eq!(auto_scroll_wheel_delta(1000, false), -480);
        assert_eq!(auto_scroll_wheel_delta(50, true), 120);
        assert_eq!(auto_scroll_wheel_delta_with_speed(1000, false, "slow"), -360);
        assert_eq!(auto_scroll_wheel_delta_with_speed(1000, false, "fast"), -720);
        assert_eq!(auto_scroll_wheel_delta_with_speed(1000, true, "fast"), 720);
    }

    #[test]
    fn force_capture_breaks_animated_settle_starvation() {
        assert!(!should_force_capture_before_auto_scroll(false, true, 900));
        assert!(!should_force_capture_before_auto_scroll(true, false, 900));
        assert!(!should_force_capture_before_auto_scroll(true, true, 500));
        assert!(should_force_capture_before_auto_scroll(true, true, 650));
    }

    #[test]
    fn auto_scroll_timing_stops_before_forcing_duplicate_frames() {
        for speed in ["slow", "normal", "fast"] {
            assert!(auto_scroll_force_capture_ms(speed) < auto_scroll_idle_timeout_ms(speed));
            assert!(!should_force_capture_before_auto_scroll_with_speed(
                true,
                true,
                auto_scroll_force_capture_ms(speed) - 1,
                speed
            ));
            assert!(should_force_capture_before_auto_scroll_with_speed(
                true,
                true,
                auto_scroll_force_capture_ms(speed),
                speed
            ));
        }
        assert_eq!(AUTO_SCROLL_BOTTOM_IDLE_TICKS, 3);
    }

    #[test]
    fn resolve_export_dir_uses_setting_or_pictures_scrollforge() {
        let fb = PathBuf::from("C:\\Docs");
        let pics = PathBuf::from("C:\\Pictures");
        assert_eq!(
            resolve_export_dir(Some(" D:\\Custom "), Some(pics.clone()), fb.clone()),
            PathBuf::from("D:\\Custom")
        );
        assert_eq!(
            resolve_export_dir(Some("   "), Some(pics.clone()), fb.clone()),
            pics.join("ScrollForge")
        );
        assert_eq!(resolve_export_dir(None, None, fb.clone()), fb.join("ScrollForge"));
    }

    #[test]
    fn reveal_in_folder_rejects_missing_path() {
        let err = reveal_in_folder("Z:\\definitely\\missing\\file.png".to_string())
            .expect_err("missing path error");
        assert!(err.contains("Path not found"));
    }

    #[test]
    fn place_tray_menu_bottom_taskbar_never_overlaps_taskbar_or_clips_right_edge() {
        let work = r(0, 0, 1920, 1032);
        // Click on tray icon inside bottom taskbar (y = 1056) near right edge (x = 1860)
        let placed = place_tray_menu(1860, 1056, None, work, 292, 276, 12, 8);
        assert_eq!(placed.direction, "up");
        let card_bottom = placed.y + 276 - 12;
        let card_right = placed.x + 292 - 12;
        let card_left = placed.x + 12;
        assert!(
            card_bottom <= work.y + work.height - 8,
            "card_bottom {card_bottom} must stay above taskbar {}",
            work.y + work.height
        );
        assert!(card_right <= work.x + work.width - 8);
        assert!(card_left >= work.x + 8);
    }

    #[test]
    fn place_tray_menu_top_left_right_taskbar_and_overflow_flyout() {
        // Top taskbar: work starts at y=48
        let work_top = r(0, 48, 1920, 1032);
        let p_top = place_tray_menu(1700, 20, None, work_top, 292, 276, 12, 8);
        assert_eq!(p_top.direction, "down");
        assert!(p_top.y + 12 >= work_top.y + 8);

        // Left taskbar: work starts at x=64
        let work_left = r(64, 0, 1856, 1080);
        let p_left = place_tray_menu(30, 960, None, work_left, 292, 276, 12, 8);
        assert_eq!(p_left.direction, "right");
        assert!(p_left.x + 12 >= work_left.x + 8);

        // Right taskbar: work ends at x=1856
        let work_right = r(0, 0, 1856, 1080);
        let p_right = place_tray_menu(1880, 960, None, work_right, 292, 276, 12, 8);
        assert_eq!(p_right.direction, "left");
        assert!(p_right.x + 292 - 12 <= work_right.width - 8);

        // Windows 11 overflow flyout inside work area: icon at (1680, 920, 32x32)
        let work_std = r(0, 0, 1920, 1032);
        let icon = r(1680, 920, 32, 32);
        let p_fly = place_tray_menu(1696, 936, Some(icon), work_std, 292, 276, 12, 8);
        assert_eq!(p_fly.direction, "up");
        let card_bottom = p_fly.y + 276 - 12;
        assert!(
            card_bottom <= icon.y - 8,
            "card_bottom {card_bottom} must not cover overflow icon at y={}",
            icon.y
        );
    }

    #[test]
    fn capabilities_include_all_overlay_and_tray_windows() {
        let raw = include_str!("../../capabilities/default.json");
        let parsed: serde_json::Value =
            serde_json::from_str(raw).expect("valid capabilities/default.json");
        let windows: Vec<&str> = parsed["windows"]
            .as_array()
            .expect("windows array")
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        for required in [
            "main",
            "tray-menu",
            "region-selector",
            "capture-hud",
            "region-border",
            "capture-countdown",
            "quick-toast",
            "pin-*",
        ] {
            assert!(
                windows.contains(&required),
                "capabilities/default.json missing required window label: {required}"
            );
        }
        let perms: Vec<&str> = parsed["permissions"]
            .as_array()
            .expect("permissions array")
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(
            perms.contains(&"core:event:default"),
            "capabilities/default.json must grant core:event:default"
        );
    }

    #[test]
    fn resolve_selection_physical_rect_supports_direct_and_relative_rects() {
        let bounds = VirtualBounds {
            x: -1920,
            y: 0,
            width: 3840,
            height: 1080,
        };
        let direct = SelectionPayload {
            rel_x: 0.0,
            rel_y: 0.0,
            rel_w: 0.0,
            rel_h: 0.0,
            logical_x: 0,
            logical_y: 0,
            logical_w: 0,
            logical_h: 0,
            phys_rect: Some(r(100, -40, 1280, 900)),
            target_hwnd: Some(99),
        };
        assert_eq!(
            resolve_selection_physical_rect(direct, bounds).expect("clipped direct rect"),
            r(100, 0, 1280, 860)
        );

        let relative = SelectionPayload {
            rel_x: 0.5,
            rel_y: 0.25,
            rel_w: 0.25,
            rel_h: 0.5,
            logical_x: 100,
            logical_y: 100,
            logical_w: 400,
            logical_h: 300,
            phys_rect: None,
            target_hwnd: None,
        };
        assert_eq!(
            resolve_selection_physical_rect(relative, bounds).expect("relative rect"),
            r(0, 270, 960, 540)
        );

        let too_small = SelectionPayload {
            rel_x: 0.1,
            rel_y: 0.1,
            rel_w: 0.001,
            rel_h: 0.001,
            logical_x: 10,
            logical_y: 10,
            logical_w: 10,
            logical_h: 10,
            phys_rect: None,
            target_hwnd: None,
        };
        assert!(resolve_selection_physical_rect(too_small, bounds).is_err());
    }

    #[test]
    fn crop_backdrop_rgba_extracts_requested_subregion() {
        use image::Rgba;
        let mut bg = RgbaImage::from_pixel(200, 120, Rgba([10, 20, 30, 255]));
        bg.put_pixel(150, 80, Rgba([201, 243, 29, 255]));
        let bounds = VirtualBounds {
            x: -100,
            y: 0,
            width: 200,
            height: 120,
        };
        let cropped = crop_backdrop_rgba(&bg, bounds, r(40, 70, 30, 20)).expect("cropped");
        assert_eq!(cropped.dimensions(), (30, 20));
        assert_eq!(*cropped.get_pixel(10, 10), Rgba([201, 243, 29, 255]));
        assert!(crop_backdrop_rgba(&bg, bounds, r(80, 10, 50, 20)).is_err());
    }

    #[test]
    fn resolve_tray_anchor_uses_valid_rect_and_falls_back_on_stale_rect() {
        let nearby = r(1780, 1036, 40, 44);
        let (ax, ay, rect) = resolve_tray_anchor(1795, 1055, Some(nearby), 1.25);
        assert_eq!((ax, ay), (1800, 1058));
        assert_eq!(rect, Some(nearby));

        let stale = r(0, 0, 24, 24);
        let (fx, fy, fallback_rect) = resolve_tray_anchor(1800, 1055, Some(stale), 1.25);
        assert_eq!((fx, fy), (1800, 1055));
        assert_eq!(fallback_rect, None);
    }

    #[test]
    fn tauri_conf_main_window_defines_non_white_background_color() {
        let raw = include_str!("../../tauri.conf.json");
        let parsed: serde_json::Value = serde_json::from_str(raw).expect("valid tauri.conf.json");
        let main_win = parsed["app"]["windows"]
            .as_array()
            .expect("windows array")
            .iter()
            .find(|w| w["label"].as_str() == Some("main"))
            .expect("main window entry");
        let bg = main_win["backgroundColor"]
            .as_str()
            .expect("main window must configure backgroundColor to prevent white WebView2 backing");
        assert_eq!(bg.to_ascii_lowercase(), "#0b0b0b");
    }

    #[test]
    fn studio_background_color_matches_dark_and_light_stage_tokens() {
        assert_eq!(
            studio_background_color("dark"),
            tauri::window::Color(0x0B, 0x0B, 0x0B, 0xFF)
        );
        assert_eq!(
            studio_background_color("light"),
            tauri::window::Color(0xEE, 0xF3, 0xE2, 0xFF)
        );
        assert_eq!(
            studio_background_color("unknown"),
            tauri::window::Color(0x0B, 0x0B, 0x0B, 0xFF)
        );
    }

    #[test]
    fn compute_webview_nudge_sizes_nudges_valid_bounds_and_skips_minimized() {
        assert_eq!(compute_webview_nudge_sizes(0, 0), None);
        assert_eq!(compute_webview_nudge_sizes(2, 800), None);
        assert_eq!(compute_webview_nudge_sizes(1920, 2), None);
        assert_eq!(
            compute_webview_nudge_sizes(1920, 1040),
            Some(((1919, 1040), (1920, 1040)))
        );
    }

    #[test]
    fn main_focus_refresh_action_distinguishes_hidden_idle_and_quick_alt_tab() {
        assert_eq!(
            main_focus_refresh_action(true, None),
            MainSurfaceRefresh::FullVisibilityAndBounds
        );
        assert_eq!(
            main_focus_refresh_action(true, Some(50)),
            MainSurfaceRefresh::FullVisibilityAndBounds
        );
        assert_eq!(
            main_focus_refresh_action(false, Some(500)),
            MainSurfaceRefresh::None
        );
        assert_eq!(
            main_focus_refresh_action(false, None),
            MainSurfaceRefresh::None
        );
        assert_eq!(
            main_focus_refresh_action(false, Some(MAIN_IDLE_REFRESH_MS)),
            MainSurfaceRefresh::GentleBounds
        );
        assert_eq!(
            main_focus_refresh_action(false, Some(MAIN_IDLE_REFRESH_MS + 60_000)),
            MainSurfaceRefresh::GentleBounds
        );
    }

    #[test]
    fn place_quick_toast_pins_bottom_right_inside_work_area() {
        let work = r(0, 0, 1920, 1032);
        let (x, y) = place_quick_toast(work, 364, 162, 16);
        assert_eq!(x, 1920 - 364 - 16);
        assert_eq!(y, 1032 - 162 - 16);
        assert!(x >= work.x);
        assert!(y >= work.y);
        assert!(x + 364 <= work.x + work.width);
        assert!(y + 162 <= work.y + work.height);

        // Tiny monitor clamps to work origin instead of going negative.
        let tiny = r(100, 40, 300, 120);
        let (tx, ty) = place_quick_toast(tiny, 364, 162, 16);
        assert_eq!(tx, 100);
        assert_eq!(ty, 40);
    }

    #[test]
    fn normalize_selector_action_accepts_scroll_snap_and_ocr() {
        assert_eq!(normalize_selector_action(Some("scroll")), Some("scroll"));
        assert_eq!(normalize_selector_action(Some("SNAP")), Some("snap"));
        assert_eq!(normalize_selector_action(Some("ocr")), Some("ocr"));
        assert_eq!(normalize_selector_action(Some("invalid")), None);
        assert_eq!(normalize_selector_action(None), None);
    }

    #[test]
    fn hud_alt_key_state_detects_edges_ignores_holds_altgr_and_stale_taps() {
        let mut st = HudAltKeyState::default();
        // Plain 'A' without Alt does not fire and is consumed.
        assert_eq!(st.poll(false, false, (false, true), (false, false), (false, false)), None);
        // Pressing Alt afterwards must not trigger a stale tap.
        assert_eq!(st.poll(true, false, (false, false), (false, false), (false, false)), None);
        // Alt+A fires once on rising edge, not while held.
        assert_eq!(
            st.poll(true, false, (true, true), (false, false), (false, false)),
            Some(HudShortcutAction::ToggleAutoScroll)
        );
        assert_eq!(st.poll(true, false, (true, false), (false, false), (false, false)), None);
        // Release A.
        assert_eq!(st.poll(true, false, (false, false), (false, false), (false, false)), None);
        // AltGr (Ctrl+Alt) is ignored.
        assert_eq!(st.poll(true, true, (false, false), (true, true), (false, false)), None);
        // Release S, then Alt+S fires ManualSnap and Alt+D fires FlipDirection.
        assert_eq!(st.poll(true, false, (false, false), (false, false), (false, false)), None);
        assert_eq!(
            st.poll(true, false, (false, false), (true, false), (false, false)),
            Some(HudShortcutAction::ManualSnap)
        );
        assert_eq!(
            st.poll(true, false, (false, false), (true, false), (false, true)),
            Some(HudShortcutAction::FlipDirection)
        );
    }

    #[test]
    fn should_accept_manual_snap_respects_threshold() {
        assert!(should_accept_manual_snap(None));
        assert!(!should_accept_manual_snap(Some(0.0)));
        assert!(!should_accept_manual_snap(Some(0.5)));
        assert!(should_accept_manual_snap(Some(0.51)));
    }

    #[test]
    fn dropping_a_frame_keeps_nudges_on_their_own_frame() {
        let page = RgbaImage::from_fn(300, 900, |x, y| {
            let v = ((x / 9 + 1) * (y / 7 + 3) * 37 % 251) as u8;
            image::Rgba([v, v.wrapping_mul(3), 255 - v, 255])
        });
        let at = |y| image::imageops::crop_imm(&page, 0, y, 300, 300).to_image();
        let frames = vec![at(0), at(100), at(200), at(350)];
        let stitcher = ScrollStitcher::default();
        let plain = stitch_without(&stitcher, &frames, &[1], &HashMap::new()).expect("stitch");
        assert_eq!(plain.seam_frames, vec![2, 3]);
        assert_eq!(plain.image.height(), 650);
        let nudged =
            stitch_without(&stitcher, &frames, &[1], &HashMap::from([(3, 4)])).expect("stitch");
        assert_eq!(nudged.seam_ys[0], plain.seam_ys[0]);
        assert_eq!(nudged.image.height(), 646);
        assert!(stitch_without(&stitcher, &frames, &[0, 1, 2, 3], &HashMap::new()).is_err());
    }
}
