use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use image::codecs::jpeg::JpegEncoder;
use image::imageops::{self, FilterType};
use image::{DynamicImage, RgbaImage};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const MAX_RECENT_ENTRIES: usize = 12;
pub const MAX_MANAGED_CACHE_FILES: usize = 8;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RecentCaptureEntry {
    pub id: String,
    pub path: String,
    pub filename: String,
    pub width: u32,
    pub height: u32,
    pub used_frames: usize,
    pub timestamp_ms: i64,
    pub source: String,
    pub managed_cache: bool,
    pub thumb_base64: String,
}

fn paths_equal(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

pub fn generate_thumbnail_jpeg_b64(rgba: &RgbaImage) -> Result<String, String> {
    let (w, h) = rgba.dimensions();
    if w == 0 || h == 0 {
        return Err("Cannot generate thumbnail for an empty image".to_string());
    }

    // Crop the top region of tall scrolling captures so thumbnails stay readable.
    let cropped = if h > (w * 12) / 10 {
        let crop_h = h.min(((w * 65) / 100).max(160));
        DynamicImage::ImageRgba8(imageops::crop_imm(rgba, 0, 0, w, crop_h).to_image())
    } else {
        DynamicImage::ImageRgba8(rgba.clone())
    };

    let thumb = cropped.resize(240, 150, FilterType::Triangle).to_rgb8();
    let mut buf = Vec::new();
    let mut enc = JpegEncoder::new_with_quality(&mut buf, 72);
    enc.encode_image(&thumb)
        .map_err(|e| format!("Failed to encode thumbnail JPEG: {e}"))?;
    Ok(B64.encode(buf))
}

pub fn load_history(history_path: &Path) -> Vec<RecentCaptureEntry> {
    let Ok(raw) = fs::read_to_string(history_path) else {
        return Vec::new();
    };
    let parsed = serde_json::from_str::<Vec<RecentCaptureEntry>>(&raw).unwrap_or_default();
    parsed
        .into_iter()
        .filter(|e| Path::new(&e.path).exists())
        .take(MAX_RECENT_ENTRIES)
        .collect()
}

pub fn save_history(history_path: &Path, entries: &[RecentCaptureEntry]) -> Result<(), String> {
    if let Some(parent) = history_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create history directory: {e}"))?;
    }
    let json = serde_json::to_string_pretty(entries)
        .map_err(|e| format!("Failed to serialize recent captures: {e}"))?;
    fs::write(history_path, json).map_err(|e| format!("Failed to write recent captures: {e}"))
}

pub fn cache_capture_png(
    history_dir: &Path,
    filename: &str,
    png_bytes: &[u8],
) -> Result<PathBuf, String> {
    fs::create_dir_all(history_dir)
        .map_err(|e| format!("Failed to create recent captures cache folder: {e}"))?;
    let safe_name: String = Path::new(filename)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("ScrollForge_capture.png")
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let mut target = history_dir.join(&safe_name);
    if target.exists() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let stem = Path::new(&safe_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("capture");
        target = history_dir.join(format!("{stem}_{nanos}.png"));
    }
    fs::write(&target, png_bytes).map_err(|e| format!("Failed to write cached capture PNG: {e}"))?;
    Ok(target)
}

pub fn record_recent(
    history_path: &Path,
    entry: RecentCaptureEntry,
) -> Result<Vec<RecentCaptureEntry>, String> {
    let existing = load_history(history_path);
    let mut kept: Vec<RecentCaptureEntry> = Vec::with_capacity(MAX_RECENT_ENTRIES);
    kept.push(entry.clone());

    for prev in existing {
        if prev.id == entry.id || paths_equal(&prev.path, &entry.path) {
            continue;
        }
        kept.push(prev);
    }

    let mut managed_seen = 0usize;
    let mut final_list: Vec<RecentCaptureEntry> = Vec::with_capacity(MAX_RECENT_ENTRIES);
    let mut to_delete: Vec<String> = Vec::new();

    for item in kept {
        let over_entries = final_list.len() >= MAX_RECENT_ENTRIES;
        let over_managed = item.managed_cache && managed_seen >= MAX_MANAGED_CACHE_FILES;
        if over_entries || over_managed {
            if item.managed_cache {
                to_delete.push(item.path);
            }
            continue;
        }
        if item.managed_cache {
            managed_seen += 1;
        }
        final_list.push(item);
    }

    for stale_path in to_delete {
        let _ = fs::remove_file(stale_path);
    }

    save_history(history_path, &final_list)?;
    Ok(final_list)
}

pub fn remove_recent(history_path: &Path, id: &str) -> Result<Vec<RecentCaptureEntry>, String> {
    let existing = load_history(history_path);
    let mut remaining = Vec::with_capacity(existing.len());
    for item in existing {
        if item.id == id {
            if item.managed_cache {
                let _ = fs::remove_file(&item.path);
            }
            continue;
        }
        remaining.push(item);
    }
    save_history(history_path, &remaining)?;
    Ok(remaining)
}

pub fn clear_recent(history_path: &Path) -> Result<(), String> {
    let existing = load_history(history_path);
    for item in existing {
        if item.managed_cache {
            let _ = fs::remove_file(&item.path);
        }
    }
    save_history(history_path, &[])
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("scrollforge_hist_{name}_{nanos}"));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    fn make_entry(
        dir: &Path,
        idx: usize,
        managed_cache: bool,
        ts: i64,
    ) -> RecentCaptureEntry {
        let path = dir.join(format!("item_{idx}.png"));
        let _ = fs::write(&path, b"PNGDATA");
        RecentCaptureEntry {
            id: format!("id_{idx}"),
            path: path.to_string_lossy().into_owned(),
            filename: format!("item_{idx}.png"),
            width: 800,
            height: 1200,
            used_frames: 2,
            timestamp_ms: ts,
            source: if managed_cache {
                "capture".to_string()
            } else {
                "saved".to_string()
            },
            managed_cache,
            thumb_base64: "AAAA".to_string(),
        }
    }

    #[test]
    fn generates_thumbnail_for_wide_and_tall_images() {
        let wide = RgbaImage::from_pixel(640, 320, Rgba([20, 40, 60, 255]));
        let wide_b64 = generate_thumbnail_jpeg_b64(&wide).expect("wide thumb");
        assert!(!wide_b64.is_empty());

        let tall = RgbaImage::from_pixel(1200, 6000, Rgba([200, 220, 180, 255]));
        let tall_b64 = generate_thumbnail_jpeg_b64(&tall).expect("tall thumb");
        assert!(!tall_b64.is_empty());
    }

    #[test]
    fn record_prunes_managed_cache_only_and_skips_missing_files() {
        let dir = temp_dir("prune");
        let hist_path = dir.join("history.json");

        // Record 1 user-saved file (managed_cache = false) first, then 9 managed files.
        let user_entry = make_entry(&dir, 99, false, 1);
        let user_path = PathBuf::from(&user_entry.path);
        record_recent(&hist_path, user_entry).expect("record user");

        for i in 0..9 {
            let e = make_entry(&dir, i, true, 100 + i as i64);
            record_recent(&hist_path, e).expect("record managed");
        }

        let loaded = load_history(&hist_path);
        let managed_count = loaded.iter().filter(|e| e.managed_cache).count();
        assert_eq!(managed_count, MAX_MANAGED_CACHE_FILES);
        assert!(user_path.exists(), "user-owned saved file must never be deleted");
        assert!(
            !dir.join("item_0.png").exists(),
            "oldest managed cache file beyond limit should be pruned"
        );

        // Remove user entry: entry disappears from list, user file remains on disk.
        let after_rm = remove_recent(&hist_path, "id_99").expect("remove user entry");
        assert!(!after_rm.iter().any(|e| e.id == "id_99"));
        assert!(user_path.exists());

        // Clear all deletes managed cache files on disk and empties history.json.
        clear_recent(&hist_path).expect("clear");
        assert!(load_history(&hist_path).is_empty());
        assert!(!dir.join("item_8.png").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_history_filters_deleted_external_files() {
        let dir = temp_dir("stale");
        let hist_path = dir.join("history.json");
        let e = make_entry(&dir, 1, false, 50);
        let p = e.path.clone();
        record_recent(&hist_path, e).expect("record");
        let _ = fs::remove_file(p);
        assert!(load_history(&hist_path).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
