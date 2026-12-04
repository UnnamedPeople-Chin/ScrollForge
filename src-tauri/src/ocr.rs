use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use image::imageops::FilterType;
use image::{DynamicImage, RgbaImage};
use serde::{Deserialize, Serialize};

use crate::exporter::decode_png_to_rgba;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct OcrExtractResult {
    pub text: String,
    pub lines: usize,
    pub chars: usize,
    pub language: String,
}

/// Computes vertical overlapping tiles `(y, tile_h)` covering `0..height` without cutting text lines.
pub fn compute_vertical_tiles(height: u32, max_tile_h: u32, overlap: u32) -> Vec<(u32, u32)> {
    if height == 0 {
        return Vec::new();
    }
    let cap = max_tile_h.max(128);
    if height <= cap {
        return vec![(0, height)];
    }
    let ov = overlap.min(cap / 2);
    let step = (cap - ov).max(1);
    let mut tiles = Vec::new();
    let mut y = 0u32;
    while y < height {
        let th = cap.min(height - y);
        tiles.push((y, th));
        if y + th >= height {
            break;
        }
        y = y.saturating_add(step);
    }
    tiles
}

/// Concatenates per-tile recognized lines while deduplicating overlapping boundary lines.
pub fn merge_tile_lines(tile_outputs: &[Vec<String>]) -> Vec<String> {
    let mut merged: Vec<String> = Vec::new();
    for tile in tile_outputs {
        let clean: Vec<String> = tile
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if clean.is_empty() {
            continue;
        }
        if merged.is_empty() {
            merged.extend(clean);
            continue;
        }

        let max_k = merged.len().min(clean.len()).min(5);
        let mut overlap_k = 0usize;
        for k in (1..=max_k).rev() {
            let tail = &merged[merged.len() - k..];
            let head = &clean[..k];
            let matched = tail
                .iter()
                .zip(head.iter())
                .all(|(a, b)| a.eq_ignore_ascii_case(b));
            if matched {
                overlap_k = k;
                break;
            }
        }
        merged.extend(clean.into_iter().skip(overlap_k));
    }
    merged
}

pub fn prepare_image_for_ocr(rgba: &RgbaImage, max_dim: u32) -> Result<RgbaImage, String> {
    let (w, h) = rgba.dimensions();
    if w == 0 || h == 0 {
        return Err("Cannot run OCR on an empty image".to_string());
    }
    let cap = max_dim.clamp(512, 2400);

    if w > cap {
        let new_h = (((h as u64) * (cap as u64)) / (w as u64)).max(1) as u32;
        return Ok(DynamicImage::ImageRgba8(rgba.clone())
            .resize_exact(cap, new_h, FilterType::Triangle)
            .to_rgba8());
    }

    if w < 320 && h < 120 {
        let target_w = (w * 2).min(cap);
        let target_h = (h * 2).min(cap);
        return Ok(DynamicImage::ImageRgba8(rgba.clone())
            .resize_exact(target_w, target_h, FilterType::Triangle)
            .to_rgba8());
    }

    Ok(rgba.clone())
}

pub fn extract_text_from_png_bytes(png_bytes: &[u8]) -> Result<OcrExtractResult, String> {
    let rgba = decode_png_to_rgba(png_bytes)?;
    extract_text_from_rgba(&rgba)
}

pub fn extract_text_from_b64_png(b64: &str) -> Result<OcrExtractResult, String> {
    let clean = b64.trim().strip_prefix("data:image/png;base64,").unwrap_or(b64.trim());
    if clean.is_empty() {
        return Err("Image payload is empty".to_string());
    }
    let bytes = B64
        .decode(clean)
        .map_err(|e| format!("Invalid base64 image payload: {e}"))?;
    extract_text_from_png_bytes(&bytes)
}

#[cfg(windows)]
mod platform {
    use super::*;
    use image::imageops;
    use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Security::Cryptography::CryptographicBuffer;
    use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
    use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};

    struct WinRtGuard(bool);

    impl WinRtGuard {
        fn init() -> Result<Self, String> {
            unsafe {
                match RoInitialize(RO_INIT_MULTITHREADED) {
                    Ok(()) => Ok(Self(true)),
                    Err(e) if e.code() == RPC_E_CHANGED_MODE => Ok(Self(false)),
                    Err(e) => Err(format!("Failed to initialize Windows Runtime: {e}")),
                }
            }
        }
    }

    impl Drop for WinRtGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe {
                    RoUninitialize();
                }
            }
        }
    }

    fn acquire_ocr_engine() -> Result<(OcrEngine, String), String> {
        if let Ok(engine) = OcrEngine::TryCreateFromUserProfileLanguages() {
            let lang = engine
                .RecognizerLanguage()
                .ok()
                .and_then(|l| l.LanguageTag().ok())
                .map(|s| s.to_string())
                .unwrap_or_else(|| "system".to_string());
            return Ok((engine, lang));
        }

        let langs = OcrEngine::AvailableRecognizerLanguages()
            .map_err(|e| format!("Failed to enumerate Windows OCR languages: {e}"))?;
        let count = langs.Size().unwrap_or(0);
        if count == 0 {
            return Err(
                "No Windows OCR language pack found. Install a language pack in Windows Settings > Time & language."
                    .to_string(),
            );
        }

        let mut picked = langs
            .GetAt(0)
            .map_err(|e| format!("Failed to read available OCR language: {e}"))?;
        for idx in 0..count {
            if let Ok(candidate) = langs.GetAt(idx) {
                if let Ok(tag) = candidate.LanguageTag() {
                    if tag.to_string().to_ascii_lowercase().starts_with("en") {
                        picked = candidate;
                        break;
                    }
                }
            }
        }

        let tag = picked
            .LanguageTag()
            .map(|s| s.to_string())
            .unwrap_or_else(|_| "default".to_string());
        let engine = OcrEngine::TryCreateFromLanguage(&picked)
            .map_err(|e| format!("Failed to initialize Windows OCR engine ({tag}): {e}"))?;
        Ok((engine, tag))
    }

    fn recognize_rgba_tile(engine: &OcrEngine, tile: &RgbaImage) -> Result<Vec<String>, String> {
        let (w, h) = tile.dimensions();
        let src = tile.as_raw();
        let mut bgra = Vec::with_capacity(src.len());
        for px in src.as_chunks::<4>().0 {
            bgra.push(px[2]);
            bgra.push(px[1]);
            bgra.push(px[0]);
            bgra.push(255);
        }

        let ibuf = CryptographicBuffer::CreateFromByteArray(&bgra)
            .map_err(|e| format!("Failed to allocate OCR image buffer: {e}"))?;
        let bmp = SoftwareBitmap::CreateCopyWithAlphaFromBuffer(
            &ibuf,
            BitmapPixelFormat::Bgra8,
            w as i32,
            h as i32,
            BitmapAlphaMode::Premultiplied,
        )
        .map_err(|e| format!("Failed to build WinRT bitmap: {e}"))?;

        let op = engine
            .RecognizeAsync(&bmp)
            .map_err(|e| format!("Windows OCR recognition failed: {e}"))?;
        let result = op
            .get()
            .map_err(|e| format!("Windows OCR result failed: {e}"))?;
        let lines_view = result
            .Lines()
            .map_err(|e| format!("Failed to read recognized text lines: {e}"))?;
        let len = lines_view.Size().unwrap_or(0);
        let mut out = Vec::with_capacity(len as usize);
        for idx in 0..len {
            if let Ok(line) = lines_view.GetAt(idx) {
                if let Ok(text) = line.Text() {
                    let s = text.to_string();
                    if !s.trim().is_empty() {
                        out.push(s);
                    }
                }
            }
        }
        Ok(out)
    }

    pub fn extract_text_from_rgba(rgba: &RgbaImage) -> Result<OcrExtractResult, String> {
        let _guard = WinRtGuard::init()?;
        let max_dim = OcrEngine::MaxImageDimension().unwrap_or(2400).clamp(512, 2400);
        let prepared = prepare_image_for_ocr(rgba, max_dim)?;
        let (engine, language) = acquire_ocr_engine()?;

        let tiles = compute_vertical_tiles(prepared.height(), max_dim, 120);
        let width = prepared.width();
        let mut per_tile: Vec<Vec<String>> = Vec::with_capacity(tiles.len());

        for (y, th) in tiles {
            let tile_img = if y == 0 && th == prepared.height() {
                prepared.clone()
            } else {
                imageops::crop_imm(&prepared, 0, y, width, th).to_image()
            };
            per_tile.push(recognize_rgba_tile(&engine, &tile_img)?);
        }

        let merged = merge_tile_lines(&per_tile);
        let line_count = merged.len();
        let text = merged.join("\n");
        let char_count = text.chars().count();

        Ok(OcrExtractResult {
            text,
            lines: line_count,
            chars: char_count,
            language,
        })
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;

    pub fn extract_text_from_rgba(_rgba: &RgbaImage) -> Result<OcrExtractResult, String> {
        Err("Windows Native OCR is only supported on Windows.".to_string())
    }
}

pub use platform::extract_text_from_rgba;

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn compute_vertical_tiles_covers_small_exact_and_tall_heights() {
        assert!(compute_vertical_tiles(0, 2400, 120).is_empty());
        assert_eq!(compute_vertical_tiles(800, 2400, 120), vec![(0, 800)]);
        assert_eq!(compute_vertical_tiles(2400, 2400, 120), vec![(0, 2400)]);

        let tall = compute_vertical_tiles(7000, 2400, 120);
        assert!(tall.len() >= 3);
        assert_eq!(tall[0].0, 0);
        let last = tall.last().expect("last tile");
        assert_eq!(last.0 + last.1, 7000);
        for w in tall.windows(2) {
            let prev_end = w[0].0 + w[0].1;
            let next_start = w[1].0;
            assert!(prev_end > next_start, "tiles must overlap");
        }
    }

    #[test]
    fn merge_tile_lines_deduplicates_overlapping_boundaries_only() {
        let tiles = vec![
            vec!["Alpha".to_string(), "Beta".to_string(), "Gamma".to_string()],
            vec!["Beta".to_string(), "Gamma".to_string(), "Delta".to_string()],
            vec!["Delta".to_string(), "Delta".to_string(), "Epsilon".to_string()],
        ];
        let merged = merge_tile_lines(&tiles);
        assert_eq!(
            merged,
            vec!["Alpha", "Beta", "Gamma", "Delta", "Delta", "Epsilon"]
        );
    }

    #[cfg(windows)]
    #[test]
    fn blank_image_returns_zero_lines_or_missing_lang_pack_error() {
        let blank = RgbaImage::from_pixel(240, 120, Rgba([255, 255, 255, 255]));
        match extract_text_from_rgba(&blank) {
            Ok(res) => {
                assert_eq!(res.lines, 0);
                assert!(res.text.is_empty());
            }
            Err(err) => {
                assert!(
                    err.contains("OCR language pack"),
                    "unexpected OCR error: {err}"
                );
            }
        }
    }
}
