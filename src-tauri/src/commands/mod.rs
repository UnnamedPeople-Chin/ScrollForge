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
    exclude_hwnd_from_capture, frame_diff_mae, get_monitor_available_logical_rect,
    get_scale_for_point, get_virtual_screen_bounds, grab_physical_rgba, send_mouse_wheel_at,
    CaptureRegion, LogicalRect, VirtualBounds,
};
use crate::exporter::{
    copy_png_to_clipboard, encode_rgba_as_png, export_pdf_from_png, read_png_from_clipboard,
    save_all_session, save_png_bytes_as,
};
use crate::settings::{save_settings, AppSettings};
use crate::state::AppState;
use crate::stitcher::{ScrollStitcher, SeamGap};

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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureCompletedPayload {
    pub image_base64: String,
    pub width: u32,
    pub height: u32,
    pub used_frames: usize,
    pub seam_ys: Vec<u32>,
    pub gaps: Vec<SeamGap>,
    pub filename: String,
}

fn close_overlay_windows(app: &AppHandle) {
    for label in ["region-selector", "capture-hud", "region-border"] {
        if let Some(win) = app.get_webview_window(label) {
            let _ = win.close();
        }
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.unminimize();
        let _ = main_win.show();
        let _ = main_win.set_focus();
    }
}

fn exclude_overlay_window(win: &WebviewWindow) {
    #[cfg(windows)]
    {
        if let Ok(hwnd) = win.hwnd() {
            let _ = exclude_hwnd_from_capture(hwnd.0 as isize);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = win;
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

#[tauri::command]
pub async fn begin_region_selection(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    close_overlay_windows(&app);
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.hide();
    }

    tokio_sleep_ms(190).await;

    let bounds = get_virtual_screen_bounds();
    let backdrop = grab_physical_rgba(bounds.x, bounds.y, bounds.width, bounds.height)?;
    let png_bytes = encode_rgba_as_png(&backdrop)?;
    let b64 = B64.encode(png_bytes);

    let scale = get_scale_for_point(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    let logical_w = ((bounds.width as f64) / scale).round().max(320.0);
    let logical_h = ((bounds.height as f64) / scale).round().max(240.0);
    let logical_x = (bounds.x as f64) / scale;
    let logical_y = (bounds.y as f64) / scale;

    {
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

async fn tokio_sleep_ms(ms: u64) {
    // Avoid pulling tokio runtime feature dependency solely for a short UI settle delay.
    tauri::async_runtime::spawn_blocking(move || {
        thread::sleep(Duration::from_millis(ms));
    })
    .await
    .ok();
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

#[tauri::command]
pub fn cancel_capture(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    {
        let mut guard = state.0.lock().map_err(|_| "Session state lock poisoned".to_string())?;
        guard.capture_running.store(false, Ordering::SeqCst);
        guard.auto_scroll.store(false, Ordering::SeqCst);
        guard.backdrop_png_b64 = None;
        guard.active_region = None;
    }
    close_overlay_windows(&app);
    show_main_window(&app);
    let _ = app.emit("capture-cancelled", ());
    Ok(())
}

#[tauri::command]
pub fn start_scroll_capture(
    app: AppHandle,
    state: State<'_, AppState>,
    region: LogicalRect,
) -> Result<(), String> {
    if region.width < 24 || region.height < 24 {
        return Err("Capture region must be at least 24x24 pixels".to_string());
    }

    if let Some(sel) = app.get_webview_window("region-selector") {
        let _ = sel.close();
    }

    let bounds = get_virtual_screen_bounds();
    let approx_scale = get_scale_for_point(
        bounds.x + ((region.x + region.width / 2) as f64 * 1.25) as i32,
        bounds.y + ((region.y + region.height / 2) as f64 * 1.25) as i32,
    );
    let center_phys_x = ((region.x + region.width / 2) as f64 * approx_scale).round() as i32;
    let center_phys_y = ((region.y + region.height / 2) as f64 * approx_scale).round() as i32;
    let scale = get_scale_for_point(center_phys_x, center_phys_y);

    let phys_rect = LogicalRect {
        x: ((region.x as f64) * scale).round() as i32,
        y: ((region.y as f64) * scale).round() as i32,
        width: ((region.width as f64) * scale).round().max(16.0) as i32,
        height: ((region.height as f64) * scale).round().max(16.0) as i32,
    };

    let capture_region = CaptureRegion {
        logical: region,
        physical: phys_rect,
        scale_factor: scale,
    };

    let initial_frame = grab_physical_rgba(
        phys_rect.x,
        phys_rect.y,
        phys_rect.width,
        phys_rect.height,
    )?;

    let (running_flag, auto_flag) = {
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
    .position((region.x - border_pad) as f64, (region.y - border_pad) as f64)
    .inner_size(
        (region.width + border_pad * 2) as f64,
        (region.height + border_pad * 2) as f64,
    )
    .build()
    .map_err(|e| format!("Failed to open region border overlay: {e}"))?;
    let _ = border_win.set_ignore_cursor_events(true);
    exclude_overlay_window(&border_win);

    // Position floating HUD outside the capture region when space permits.
    let hud_w = 560;
    let hud_h = 54;
    let avail = get_monitor_available_logical_rect(center_phys_x, center_phys_y, scale);
    let x_clamped = region
        .x
        .max(avail.x + 8)
        .min(avail.x + avail.width - hud_w - 8);
    let y_clamped = (region.y + region.height - hud_h)
        .max(avail.y + 8)
        .min(avail.y + avail.height - hud_h - 8);

    let below_y = region.y + region.height + 10;
    let above_y = region.y - hud_h - 10;
    let right_x = region.x + region.width + 10;
    let left_x = region.x - hud_w - 10;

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
    exclude_overlay_window(&hud_win);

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
            thread::sleep(Duration::from_millis(120));
            if !running_flag.load(Ordering::SeqCst) {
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

#[tauri::command]
pub fn finish_scroll_capture(app: AppHandle, state: State<'_, AppState>) -> Result<CaptureCompletedPayload, String> {
    let (frames, min_conf, region) = {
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

    show_main_window(&app);
    let _ = app.emit("capture-completed", payload.clone());
    Ok(payload)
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
