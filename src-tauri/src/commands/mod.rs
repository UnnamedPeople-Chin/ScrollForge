use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use chrono::Local;
use image::ImageFormat;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::capture::{
    disable_dwm_transitions, dwm_flush, frame_diff_mae, get_monitor_available_logical_rect,
    get_scale_for_point, get_virtual_screen_bounds, grab_physical_rgba, is_key_pressed,
    send_mouse_wheel_at, set_hwnd_capture_excluded, CaptureRegion, LogicalRect, VirtualBounds,
};
use crate::exporter::{
    copy_png_to_clipboard, encode_rgba_as_png, export_pdf_from_png, read_png_from_clipboard,
    save_all_session, save_png_bytes_as,
};
use crate::settings::{save_settings, AppSettings};
use crate::state::{AppState, CaptureCompletedPayload};
use crate::stitcher::ScrollStitcher;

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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SelectorBackdropPayload {
    pub image_base64: String,
    pub bounds: VirtualBounds,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImagePayload {
    pub image_base64: String,
    pub width: u32,
    pub height: u32,
    pub filename: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureProgressPayload {
    pub frames: usize,
    pub width: i32,
    pub height: i32,
    pub auto_scroll: bool,
    pub reached_bottom: bool,
}

pub fn close_overlay_windows(app: &AppHandle) {
    for label in ["region-selector", "capture-hud", "region-border"] {
        if let Some(win) = app.get_webview_window(label) {
            let _ = win.hide();
            let _ = win.close();
        }
    }
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.unminimize();
        let _ = main_win.show();
        let _ = main_win.set_focus();
    }
}

fn exclude_overlay_window(win: &WebviewWindow, excluded: bool) {
    #[cfg(windows)]
    {
        if let Ok(hwnd) = win.hwnd() {
            disable_dwm_transitions(hwnd.0 as isize);
            let _ = set_hwnd_capture_excluded(hwnd.0 as isize, excluded);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (win, excluded);
    }
}

fn decode_b64_png(b64: &str) -> Result<Vec<u8>, String> {
    let trimmed = b64.trim();
    if trimmed.is_empty() {
        return Err("Image payload is empty".to_string());
    }
    let clean = trimmed
        .strip_prefix("data:image/png;base64,")
        .unwrap_or(trimmed);
    B64.decode(clean).map_err(|e| format!("Invalid base64 image payload: {e}"))
}

async fn tokio_sleep_ms(ms: u64) {
    tauri::async_runtime::spawn_blocking(move || {
        thread::sleep(Duration::from_millis(ms));
    })
    .await
    .ok();
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    let guard = state.0.lock().map_err(|_| "Session state lock poisoned".to_string())?;
    Ok(guard.settings.clone())
}

#[tauri::command]
pub fn update_settings(state: State<'_, AppState>, settings: AppSettings) -> Result<AppSettings, String> {
    let mut guard = state.0.lock().map_err(|_| "Session state lock poisoned".to_string())?;
    let clean = settings.normalized();
    save_settings(&guard.settings_path, &clean)?;
    guard.settings = clean.clone();
    Ok(clean)
}

pub async fn trigger_region_selection(app: AppHandle) -> Result<(), String> {
    if let Some(sel) = app.get_webview_window("region-selector") {
        let _ = sel.set_focus();
        return Ok(());
    }
    if let Some(hud) = app.get_webview_window("capture-hud") {
        let _ = hud.set_focus();
        return Ok(());
    }

    if let Some(main_win) = app.get_webview_window("main") {
        if main_win.is_visible().unwrap_or(false) {
            exclude_overlay_window(&main_win, true);
            let _ = main_win.hide();
            dwm_flush();
            tokio_sleep_ms(130).await;
            dwm_flush();
        }
    }

    let bounds = get_virtual_screen_bounds();
    let backdrop = grab_physical_rgba(bounds.x, bounds.y, bounds.width, bounds.height)?;
    let png_bytes = encode_rgba_as_png(&backdrop)?;
    let b64 = B64.encode(png_bytes);

    if let Some(main_win) = app.get_webview_window("main") {
        exclude_overlay_window(&main_win, false);
    }

    let scale = get_scale_for_point(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    let logical_w = ((bounds.width as f64) / scale).round().max(320.0);
    let logical_h = ((bounds.height as f64) / scale).round().max(240.0);
    let logical_x = (bounds.x as f64) / scale;
    let logical_y = (bounds.y as f64) / scale;

    {
        let state = app.state::<AppState>();
        let mut guard = state.0.lock().map_err(|_| "Session state lock poisoned".to_string())?;
        guard.backdrop_png_b64 = Some(b64);
        guard.backdrop_bounds = Some(bounds);
        guard.raw_frames.clear();
        guard.capture_running.store(false, Ordering::SeqCst);
        guard.auto_scroll.store(false, Ordering::SeqCst);
    }

    let selector = WebviewWindowBuilder::new(
        &app,
        "region-selector",
        WebviewUrl::App("index.html#/region-selector".into()),
    )
    .title("ScrollForge Region Selector")
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .position(logical_x, logical_y)
    .inner_size(logical_w, logical_h)
    .build()
    .map_err(|e| format!("Failed to open region selector: {e}"))?;

    let _ = selector.set_focus();
    Ok(())
}

#[tauri::command]
pub async fn begin_region_selection(app: AppHandle) -> Result<(), String> {
    trigger_region_selection(app).await
}

#[tauri::command]
pub fn get_selector_backdrop(state: State<'_, AppState>) -> Result<SelectorBackdropPayload, String> {
    let guard = state.0.lock().map_err(|_| "Session state lock poisoned".to_string())?;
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
    })
}

pub async fn perform_cancel_capture(app: AppHandle) -> Result<(), String> {
    {
        let state = app.state::<AppState>();
        let mut guard = state.0.lock().map_err(|_| "Session state lock poisoned".to_string())?;
        guard.capture_running.store(false, Ordering::SeqCst);
        guard.auto_scroll.store(false, Ordering::SeqCst);
        guard.backdrop_png_b64 = None;
        guard.active_region = None;
        guard.raw_frames.clear();
    }
    close_overlay_windows(&app);
    let _ = app.emit("capture-cancelled", ());
    Ok(())
}

#[tauri::command]
pub async fn cancel_capture(app: AppHandle) -> Result<(), String> {
    perform_cancel_capture(app).await
}

#[tauri::command]
pub async fn start_scroll_capture(
    app: AppHandle,
    selection: SelectionPayload,
) -> Result<(), String> {
    if selection.logical_w < 24 || selection.logical_h < 24 || selection.rel_w <= 0.0 || selection.rel_h <= 0.0 {
        return Err("Capture region must be at least 24x24 pixels".to_string());
    }

    let bounds = {
        let state = app.state::<AppState>();
        let guard = state.0.lock().map_err(|_| "Session state lock poisoned".to_string())?;
        guard.backdrop_bounds.unwrap_or_else(get_virtual_screen_bounds)
    };

    let phys_x = bounds.x + (selection.rel_x * bounds.width as f64).round() as i32;
    let phys_y = bounds.y + (selection.rel_y * bounds.height as f64).round() as i32;
    let phys_w = (selection.rel_w * bounds.width as f64).round().max(16.0) as i32;
    let phys_h = (selection.rel_h * bounds.height as f64).round().max(16.0) as i32;

    let scale = get_scale_for_point(phys_x + phys_w / 2, phys_y + phys_h / 2);
    let logical_rect = LogicalRect {
        x: ((phys_x as f64) / scale).round() as i32,
        y: ((phys_y as f64) / scale).round() as i32,
        width: ((phys_w as f64) / scale).round().max(24.0) as i32,
        height: ((phys_h as f64) / scale).round().max(24.0) as i32,
    };

    let phys_rect = LogicalRect {
        x: phys_x,
        y: phys_y,
        width: phys_w,
        height: phys_h,
    };

    if let Some(sel) = app.get_webview_window("region-selector") {
        exclude_overlay_window(&sel, true);
        let _ = sel.hide();
        let _ = sel.close();
    }
    dwm_flush();
    tokio_sleep_ms(110).await;
    dwm_flush();

    let initial_frame = grab_physical_rgba(phys_x, phys_y, phys_w, phys_h)?;

    let capture_region = CaptureRegion {
        logical: logical_rect,
        physical: phys_rect,
        scale_factor: scale,
    };

    let (running_flag, auto_flag) = {
        let state = app.state::<AppState>();
        let mut guard = state.0.lock().map_err(|_| "Session state lock poisoned".to_string())?;
        guard.backdrop_png_b64 = None;
        guard.active_region = Some(capture_region);
        guard.raw_frames = vec![initial_frame];
        guard.capture_running.store(true, Ordering::SeqCst);
        guard.auto_scroll.store(false, Ordering::SeqCst);
        (Arc::clone(&guard.capture_running), Arc::clone(&guard.auto_scroll))
    };

    let border_pad = 3;
    let border_win = WebviewWindowBuilder::new(
        &app,
        "region-border",
        WebviewUrl::App("index.html#/region-border".into()),
    )
    .title("ScrollForge Capture Border")
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .focused(false)
    .position((logical_rect.x - border_pad) as f64, (logical_rect.y - border_pad) as f64)
    .inner_size(
        (logical_rect.width + border_pad * 2) as f64,
        (logical_rect.height + border_pad * 2) as f64,
    )
    .build()
    .map_err(|e| format!("Failed to open region border overlay: {e}"))?;
    let _ = border_win.set_ignore_cursor_events(true);
    exclude_overlay_window(&border_win, true);

    let hud_w = 590;
    let hud_h = 54;
    let avail = get_monitor_available_logical_rect(phys_x + phys_w / 2, phys_y + phys_h / 2, scale);
    let x_clamped = logical_rect
        .x
        .max(avail.x + 8)
        .min(avail.x + avail.width - hud_w - 8);
    let y_clamped = (logical_rect.y + logical_rect.height - hud_h)
        .max(avail.y + 8)
        .min(avail.y + avail.height - hud_h - 8);

    let below_y = logical_rect.y + logical_rect.height + 10;
    let above_y = logical_rect.y - hud_h - 10;
    let right_x = logical_rect.x + logical_rect.width + 10;
    let left_x = logical_rect.x - hud_w - 10;

    let (hud_x, hud_y) = if below_y + hud_h <= avail.y + avail.height {
        (x_clamped, below_y)
    } else if above_y >= avail.y {
        (x_clamped, above_y)
    } else if right_x + hud_w <= avail.x + avail.width {
        (right_x, y_clamped)
    } else if left_x >= avail.x {
        (left_x, y_clamped)
    } else {
        (x_clamped, avail.y + avail.height - hud_h - 12)
    };

    let hud_win = WebviewWindowBuilder::new(
        &app,
        "capture-hud",
        WebviewUrl::App("index.html#/capture-hud".into()),
    )
    .title("ScrollForge Capture HUD")
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .focused(false)
    .position(hud_x as f64, hud_y as f64)
    .inner_size(hud_w as f64, hud_h as f64)
    .build()
    .map_err(|e| format!("Failed to open capture HUD: {e}"))?;
    exclude_overlay_window(&hud_win, true);

    let _ = app.emit(
        "capture-progress",
        CaptureProgressPayload {
            frames: 1,
            width: phys_rect.width,
            height: phys_rect.height,
            auto_scroll: false,
            reached_bottom: false,
        },
    );

    let app_handle = app.clone();
    thread::spawn(move || {
        let mut last_grab = match grab_physical_rgba(
            phys_rect.x,
            phys_rect.y,
            phys_rect.width,
            phys_rect.height,
        ) {
            Ok(img) => img,
            Err(_) => return,
        };
        let mut pending_dirty = false;
        let mut last_change = Instant::now();
        let mut last_auto_tick = Instant::now();
        let mut auto_idle_ticks = 0u32;

        while running_flag.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(100));
            if !running_flag.load(Ordering::SeqCst) {
                break;
            }

            // Global Esc (0x1B) cancels and F10 (0x79) finishes capture even when target app has focus.
            if is_key_pressed(0x1B) {
                if running_flag.swap(false, Ordering::SeqCst) {
                    let h = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = perform_cancel_capture(h).await;
                    });
                }
                break;
            }
            if is_key_pressed(0x79) {
                if running_flag.swap(false, Ordering::SeqCst) {
                    let h = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = perform_finish_capture(h).await;
                    });
                }
                break;
            }

            let Ok(curr) = grab_physical_rgba(
                phys_rect.x,
                phys_rect.y,
                phys_rect.width,
                phys_rect.height,
            ) else {
                continue;
            };

            let diff_live = frame_diff_mae(&curr, &last_grab);
            if diff_live > 1.8 {
                pending_dirty = true;
                last_grab = curr;
                last_change = Instant::now();
            } else if pending_dirty && last_change.elapsed() >= Duration::from_millis(130) {
                pending_dirty = false;
                let state_ref = app_handle.state::<AppState>();
                let mut appended = false;
                let mut count = 0usize;
                if let Ok(mut guard) = state_ref.0.lock() {
                    let is_new = guard
                        .raw_frames
                        .last()
                        .map(|prev| frame_diff_mae(&curr, prev) > 1.8)
                        .unwrap_or(true);
                    if is_new {
                        guard.raw_frames.push(curr);
                        appended = true;
                    }
                    count = guard.raw_frames.len();
                }
                if appended {
                    auto_idle_ticks = 0;
                    let _ = app_handle.emit(
                        "capture-progress",
                        CaptureProgressPayload {
                            frames: count,
                            width: phys_rect.width,
                            height: phys_rect.height,
                            auto_scroll: auto_flag.load(Ordering::SeqCst),
                            reached_bottom: false,
                        },
                    );
                }
            }

            if auto_flag.load(Ordering::SeqCst) && last_auto_tick.elapsed() >= Duration::from_millis(360) {
                last_auto_tick = Instant::now();
                send_mouse_wheel_at(
                    phys_rect.x + phys_rect.width / 2,
                    phys_rect.y + phys_rect.height / 2,
                    -360,
                );
                auto_idle_ticks += 1;
                if auto_idle_ticks >= 6 {
                    auto_flag.store(false, Ordering::SeqCst);
                    let count = app_handle
                        .state::<AppState>()
                        .0
                        .lock()
                        .map(|g| g.raw_frames.len())
                        .unwrap_or(1);
                    let _ = app_handle.emit(
                        "capture-progress",
                        CaptureProgressPayload {
                            frames: count,
                            width: phys_rect.width,
                            height: phys_rect.height,
                            auto_scroll: false,
                            reached_bottom: true,
                        },
                    );
                }
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub fn get_capture_status(state: State<'_, AppState>) -> Result<CaptureProgressPayload, String> {
    let guard = state.0.lock().map_err(|_| "Session state lock poisoned".to_string())?;
    let (width, height) = guard
        .active_region
        .map(|r| (r.physical.width, r.physical.height))
        .unwrap_or((0, 0));
    Ok(CaptureProgressPayload {
        frames: guard.raw_frames.len(),
        width,
        height,
        auto_scroll: guard.auto_scroll.load(Ordering::SeqCst),
        reached_bottom: false,
    })
}

#[tauri::command]
pub fn set_auto_scroll(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<CaptureProgressPayload, String> {
    let guard = state.0.lock().map_err(|_| "Session state lock poisoned".to_string())?;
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
        reached_bottom: false,
    };
    let _ = app.emit("capture-progress", payload.clone());
    Ok(payload)
}

#[tauri::command]
pub fn manual_snap(app: AppHandle, state: State<'_, AppState>) -> Result<CaptureProgressPayload, String> {
    let region = {
        let guard = state.0.lock().map_err(|_| "Session state lock poisoned".to_string())?;
        guard
            .active_region
            .ok_or_else(|| "No active capture region".to_string())?
    };

    let curr = grab_physical_rgba(
        region.physical.x,
        region.physical.y,
        region.physical.width,
        region.physical.height,
    )?;

    let mut guard = state.0.lock().map_err(|_| "Session state lock poisoned".to_string())?;
    let should_push = guard
        .raw_frames
        .last()
        .map(|prev| frame_diff_mae(&curr, prev) > 1.0)
        .unwrap_or(true);
    if should_push {
        guard.raw_frames.push(curr);
    }

    let payload = CaptureProgressPayload {
        frames: guard.raw_frames.len(),
        width: region.physical.width,
        height: region.physical.height,
        auto_scroll: guard.auto_scroll.load(Ordering::SeqCst),
        reached_bottom: false,
    };
    let _ = app.emit("capture-progress", payload.clone());
    Ok(payload)
}

pub async fn perform_finish_capture(app: AppHandle) -> Result<CaptureCompletedPayload, String> {
    let (frames, min_conf, region) = {
        let state = app.state::<AppState>();
        let guard = state.0.lock().map_err(|_| "Session state lock poisoned".to_string())?;
        guard.capture_running.store(false, Ordering::SeqCst);
        guard.auto_scroll.store(false, Ordering::SeqCst);
        (
            guard.raw_frames.clone(),
            guard.settings.stitch_min_confidence,
            guard.active_region,
        )
    };

    close_overlay_windows(&app);
    tokio_sleep_ms(40).await;

    let mut final_frames = frames;
    if final_frames.is_empty() {
        if let Some(reg) = region {
            final_frames.push(grab_physical_rgba(
                reg.physical.x,
                reg.physical.y,
                reg.physical.width,
                reg.physical.height,
            )?);
        }
    }

    let stitcher = ScrollStitcher {
        min_confidence: min_conf,
        ..ScrollStitcher::default()
    };
    let res = stitcher.stitch(&final_frames).inspect_err(|_| {
        show_main_window(&app);
    })?;

    let (w, h) = res.image.dimensions();
    let png_bytes = encode_rgba_as_png(&res.image).inspect_err(|_| {
        show_main_window(&app);
    })?;

    let filename = format!(
        "ScrollForge_capture_{}.png",
        Local::now().format("%Y-%m-%d_%H-%M-%S")
    );
    let payload = CaptureCompletedPayload {
        image_base64: B64.encode(png_bytes),
        width: w,
        height: h,
        used_frames: res.used_frames,
        seam_ys: res.seam_ys,
        gaps: res.gaps,
        filename,
    };

    if let Ok(mut guard) = app.state::<AppState>().0.lock() {
        guard.latest_capture = Some(payload.clone());
    }

    show_main_window(&app);
    let _ = app.emit("capture-completed", payload.clone());
    Ok(payload)
}

#[tauri::command]
pub async fn finish_scroll_capture(app: AppHandle) -> Result<CaptureCompletedPayload, String> {
    perform_finish_capture(app).await
}

#[tauri::command]
pub fn take_latest_capture(state: State<'_, AppState>) -> Result<Option<CaptureCompletedPayload>, String> {
    let mut guard = state.0.lock().map_err(|_| "Session state lock poisoned".to_string())?;
    Ok(guard.latest_capture.take())
}

#[tauri::command]
pub fn open_image_file(state: State<'_, AppState>, path: String) -> Result<ImagePayload, String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err(format!("Image file not found: {}", p.display()));
    }
    let img = image::open(p).map_err(|e| format!("Could not read image file: {e}"))?;
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let png_bytes = encode_rgba_as_png(&rgba)?;

    if let Ok(mut guard) = state.0.lock() {
        guard.raw_frames.clear();
    }

    let filename = p
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("image.png")
        .to_string();

    Ok(ImagePayload {
        image_base64: B64.encode(png_bytes),
        width: w,
        height: h,
        filename,
    })
}

#[tauri::command]
pub fn paste_clipboard_image(state: State<'_, AppState>) -> Result<ImagePayload, String> {
    let (png_bytes, w, h) = read_png_from_clipboard()?;
    if let Ok(mut guard) = state.0.lock() {
        guard.raw_frames.clear();
    }
    let filename = format!("Clipboard_{}.png", Local::now().format("%Y-%m-%d_%H-%M-%S"));
    Ok(ImagePayload {
        image_base64: B64.encode(png_bytes),
        width: w,
        height: h,
        filename,
    })
}

#[tauri::command]
pub fn save_composite_image(png_base64: String, path: String) -> Result<String, String> {
    let png_bytes = decode_b64_png(&png_base64)?;
    let saved = save_png_bytes_as(&png_bytes, Path::new(&path))?;
    Ok(saved.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn save_all_frames(
    state: State<'_, AppState>,
    png_base64: String,
    dir: String,
    prefix: String,
) -> Result<usize, String> {
    let png_bytes = decode_b64_png(&png_base64)?;
    let guard = state.0.lock().map_err(|_| "Session state lock poisoned".to_string())?;
    let raw_frames = guard.raw_frames.clone();
    let saved = save_all_session(&png_bytes, &raw_frames, Path::new(&dir), &prefix)?;
    Ok(saved.len())
}

#[tauri::command]
pub fn copy_composite_image(png_base64: String) -> Result<(), String> {
    let png_bytes = decode_b64_png(&png_base64)?;
    copy_png_to_clipboard(&png_bytes)
}

#[tauri::command]
pub fn export_composite_pdf(png_base64: String, path: String, mode: String) -> Result<String, String> {
    let png_bytes = decode_b64_png(&png_base64)?;
    let saved = export_pdf_from_png(&png_bytes, Path::new(&path), &mode)?;
    Ok(saved.to_string_lossy().into_owned())
}

#[allow(dead_code)]
fn _ensure_image_formats_linked() -> ImageFormat {
    ImageFormat::Png
}
