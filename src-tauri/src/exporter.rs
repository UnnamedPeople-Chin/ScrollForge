use arboard::{Clipboard, ImageData};
use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::{DynamicImage, ExtendedColorType, ImageEncoder, ImageFormat, RgbaImage};
use std::borrow::Cow;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

pub fn encode_rgba_as_png(img: &RgbaImage) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let enc = PngEncoder::new(&mut out);
    enc.write_image(img.as_raw(), img.width(), img.height(), ExtendedColorType::Rgba8)
        .map_err(|e| format!("Failed to encode PNG: {e}"))?;
    Ok(out)
}

pub fn decode_png_to_rgba(png_bytes: &[u8]) -> Result<RgbaImage, String> {
    let dyn_img = image::load_from_memory_with_format(png_bytes, ImageFormat::Png)
        .map_err(|e| format!("Invalid PNG payload: {e}"))?;
    Ok(dyn_img.to_rgba8())
}

pub fn save_png_bytes_as(png_bytes: &[u8], path: &Path) -> Result<PathBuf, String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create directory: {e}"))?;
        }
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();

    if ext == "png" {
        fs::write(path, png_bytes).map_err(|e| format!("Failed to write PNG: {e}"))?;
        return Ok(path.to_path_buf());
    }

    let rgba = decode_png_to_rgba(png_bytes)?;
    let dyn_img = DynamicImage::ImageRgba8(rgba);
    match ext.as_str() {
        "jpg" | "jpeg" => {
            let rgb = dyn_img.to_rgb8();
            let mut file = File::create(path).map_err(|e| format!("Failed to create JPEG: {e}"))?;
            let mut enc = JpegEncoder::new_with_quality(&mut file, 92);
            enc.encode_image(&rgb).map_err(|e| format!("Failed to encode JPEG: {e}"))?;
        }
        "webp" => {
            dyn_img
                .save_with_format(path, ImageFormat::WebP)
                .map_err(|e| format!("Failed to save WebP: {e}"))?;
        }
        "bmp" => {
            dyn_img
                .save_with_format(path, ImageFormat::Bmp)
                .map_err(|e| format!("Failed to save BMP: {e}"))?;
        }
        _ => {
            dyn_img
                .save_with_format(path, ImageFormat::Png)
                .map_err(|e| format!("Failed to save image: {e}"))?;
        }
    }
    Ok(path.to_path_buf())
}

pub fn save_all_session(
    stitched_png: &[u8],
    raw_frames: &[RgbaImage],
    dir: &Path,
    prefix: &str,
) -> Result<Vec<PathBuf>, String> {
    fs::create_dir_all(dir).map_err(|e| format!("Failed to create export folder: {e}"))?;
    let safe_prefix = if prefix.trim().is_empty() {
        "scrollforge"
    } else {
        prefix.trim()
    };
    let mut saved = Vec::new();
    let stitched_path = dir.join(format!("{safe_prefix}_stitched.png"));
    save_png_bytes_as(stitched_png, &stitched_path)?;
    saved.push(stitched_path);

    for (idx, frame) in raw_frames.iter().enumerate() {
        let frame_path = dir.join(format!("{safe_prefix}_frame_{:03}.png", idx + 1));
        frame
            .save_with_format(&frame_path, ImageFormat::Png)
            .map_err(|e| format!("Failed to save raw frame {}: {e}", idx + 1))?;
        saved.push(frame_path);
    }
    Ok(saved)
}

pub fn copy_text_to_clipboard(text: &str) -> Result<(), String> {
    let mut cb = Clipboard::new().map_err(|e| format!("Clipboard unavailable: {e}"))?;
    cb.set_text(text.to_string())
        .map_err(|e| format!("Failed to copy text to clipboard: {e}"))
}

pub fn copy_png_to_clipboard(png_bytes: &[u8]) -> Result<(), String> {
    let rgba = decode_png_to_rgba(png_bytes)?;
    let (w, h) = rgba.dimensions();
    let mut cb = Clipboard::new().map_err(|e| format!("Clipboard unavailable: {e}"))?;
    cb.set_image(ImageData {
        width: w as usize,
        height: h as usize,
        bytes: Cow::Owned(rgba.into_raw()),
    })
    .map_err(|e| format!("Failed to copy image to clipboard: {e}"))
}

pub fn read_png_from_clipboard() -> Result<(Vec<u8>, u32, u32), String> {
    let mut cb = Clipboard::new().map_err(|e| format!("Clipboard unavailable: {e}"))?;
    let img = cb
        .get_image()
        .map_err(|_| "Clipboard does not contain an image. Copy a screenshot first or click Capture.".to_string())?;
    let w = u32::try_from(img.width).map_err(|_| "Invalid clipboard image width".to_string())?;
    let h = u32::try_from(img.height).map_err(|_| "Invalid clipboard image height".to_string())?;
    let rgba = RgbaImage::from_raw(w, h, img.bytes.into_owned())
        .ok_or_else(|| "Clipboard image buffer size mismatch".to_string())?;
    let png = encode_rgba_as_png(&rgba)?;
    Ok((png, w, h))
}

struct PdfPageEntry {
    page_w_pt: f64,
    page_h_pt: f64,
    draw_x_pt: f64,
    draw_y_pt: f64,
    draw_w_pt: f64,
    draw_h_pt: f64,
    img_w_px: u32,
    img_h_px: u32,
    jpeg_bytes: Vec<u8>,
}

fn encode_rgb_jpeg(rgb: &image::RgbImage) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    let mut enc = JpegEncoder::new_with_quality(&mut buf, 92);
    enc.encode_image(rgb).map_err(|e| format!("Failed to encode PDF image: {e}"))?;
    Ok(buf)
}

pub fn export_pdf_from_png(png_bytes: &[u8], path: &Path, mode: &str) -> Result<PathBuf, String> {
    let rgba = decode_png_to_rgba(png_bytes)?;
    if rgba.width() == 0 || rgba.height() == 0 {
        return Err("Cannot export empty image to PDF".to_string());
    }
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create directory: {e}"))?;
        }
    }

    let rgb = DynamicImage::ImageRgba8(rgba).to_rgb8();
    let img_w = rgb.width();
    let img_h = rgb.height();

    let mut pages: Vec<PdfPageEntry> = Vec::new();
    match mode {
        "continuous" => {
            // PDF viewers cap page height at 14400pt (~19200px at 96 DPI). Split without scaling.
            let page_w_pt = ((img_w as f64) * 72.0 / 96.0).max(72.0);
            let max_page_h_pt = 14_400.0f64;
            let max_slice_px = ((max_page_h_pt * 96.0 / 72.0).floor() as u32).max(1);
            let mut y = 0u32;
            while y < img_h {
                let chunk_h = max_slice_px.min(img_h - y);
                let slice = if y == 0 && chunk_h == img_h {
                    Cow::Borrowed(&rgb)
                } else {
                    Cow::Owned(image::imageops::crop_imm(&rgb, 0, y, img_w, chunk_h).to_image())
                };
                let page_h_pt = ((chunk_h as f64) * 72.0 / 96.0).max(72.0);
                let jpeg = encode_rgb_jpeg(slice.as_ref())?;
                pages.push(PdfPageEntry {
                    page_w_pt,
                    page_h_pt,
                    draw_x_pt: 0.0,
                    draw_y_pt: 0.0,
                    draw_w_pt: page_w_pt,
                    draw_h_pt: page_h_pt,
                    img_w_px: img_w,
                    img_h_px: chunk_h,
                    jpeg_bytes: jpeg,
                });
                y += chunk_h;
            }
        }
        "paginated" => {
            // A4 portrait in points with 10mm (~28.35pt) margins.
            let page_w_pt = 595.28f64;
            let page_h_pt = 841.89f64;
            let margin_pt = 28.35f64;
            let content_w_pt = page_w_pt - margin_pt * 2.0;
            let content_h_pt = page_h_pt - margin_pt * 2.0;
            let scale = content_w_pt / (img_w as f64);
            let slice_px_h = ((content_h_pt / scale).floor() as u32).max(1);

            let mut y = 0u32;
            while y < img_h {
                let chunk_h = slice_px_h.min(img_h - y);
                let slice = image::imageops::crop_imm(&rgb, 0, y, img_w, chunk_h).to_image();
                let draw_h_pt = (chunk_h as f64) * scale;
                let draw_y_pt = page_h_pt - margin_pt - draw_h_pt;
                let jpeg = encode_rgb_jpeg(&slice)?;
                pages.push(PdfPageEntry {
                    page_w_pt,
                    page_h_pt,
                    draw_x_pt: margin_pt,
                    draw_y_pt,
                    draw_w_pt: content_w_pt,
                    draw_h_pt,
                    img_w_px: img_w,
                    img_h_px: chunk_h,
                    jpeg_bytes: jpeg,
                });
                y += chunk_h;
            }
        }
        other => return Err(format!("Unsupported PDF export mode: {other}")),
    }

    write_pdf_document(path, &pages)?;
    Ok(path.to_path_buf())
}

fn write_pdf_document(path: &Path, pages: &[PdfPageEntry]) -> Result<(), String> {
    let mut pdf = Vec::<u8>::new();
    pdf.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

    let mut offsets: Vec<usize> = Vec::new();
    // Object 1: Catalog, Object 2: Pages
    let page_count = pages.len();
    let first_page_id = 3usize;
    let kids: String = (0..page_count)
        .map(|i| format!("{} 0 R", first_page_id + i * 3))
        .collect::<Vec<_>>()
        .join(" ");

    offsets.push(pdf.len());
    pdf.extend_from_slice(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

    offsets.push(pdf.len());
    pdf.extend_from_slice(
        format!("2 0 obj\n<< /Type /Pages /Kids [{kids}] /Count {page_count} >>\nendobj\n").as_bytes(),
    );

    for (idx, p) in pages.iter().enumerate() {
        let page_id = first_page_id + idx * 3;
        let content_id = page_id + 1;
        let img_id = page_id + 2;

        // Page object
        offsets.push(pdf.len());
        pdf.extend_from_slice(
            format!(
                "{page_id} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {:.2} {:.2}] /Resources << /XObject << /Im0 {img_id} 0 R >> >> /Contents {content_id} 0 R >>\nendobj\n",
                p.page_w_pt, p.page_h_pt
            )
            .as_bytes(),
        );

        // Content stream
        let stream = format!(
            "q\n{:.2} 0 0 {:.2} {:.2} {:.2} cm\n/Im0 Do\nQ\n",
            p.draw_w_pt, p.draw_h_pt, p.draw_x_pt, p.draw_y_pt
        );
        offsets.push(pdf.len());
        pdf.extend_from_slice(
            format!(
                "{content_id} 0 obj\n<< /Length {} >>\nstream\n{stream}endstream\nendobj\n",
                stream.len()
            )
            .as_bytes(),
        );

        // Image XObject
        offsets.push(pdf.len());
        pdf.extend_from_slice(
            format!(
                "{img_id} 0 obj\n<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream\n",
                p.img_w_px, p.img_h_px, p.jpeg_bytes.len()
            )
            .as_bytes(),
        );
        pdf.extend_from_slice(&p.jpeg_bytes);
        pdf.extend_from_slice(b"\nendstream\nendobj\n");
    }

    let xref_offset = pdf.len();
    let total_objs = offsets.len() + 1;
    pdf.extend_from_slice(format!("xref\n0 {total_objs}\n0000000000 65535 f \n").as_bytes());
    for off in offsets {
        pdf.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!("trailer\n<< /Size {total_objs} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n").as_bytes(),
    );

    let mut file = File::create(path).map_err(|e| format!("Failed to create PDF file: {e}"))?;
    file.write_all(&pdf).map_err(|e| format!("Failed to write PDF file: {e}"))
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
        let dir = std::env::temp_dir().join(format!("scrollforge_{name}_{nanos}"));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    fn sample_rgba(w: u32, h: u32) -> RgbaImage {
        let mut img = RgbaImage::from_pixel(w, h, Rgba([240, 244, 232, 255]));
        for y in 20..h.min(120) {
            for x in 20..w.min(200) {
                img.put_pixel(x, y, Rgba([28, 42, 6, 255]));
            }
        }
        img
    }

    #[test]
    fn saves_png_jpg_batch_and_both_pdf_modes() {
        let dir = temp_dir("exporter");
        let base = sample_rgba(320, 800);
        let png_bytes = encode_rgba_as_png(&base).expect("encode png");

        let out_png = save_png_bytes_as(&png_bytes, &dir.join("out.png")).expect("save png");
        assert!(out_png.exists());

        let out_jpg = save_png_bytes_as(&png_bytes, &dir.join("out.jpg")).expect("save jpg");
        assert!(out_jpg.exists());

        let raw_frames = vec![sample_rgba(320, 300), sample_rgba(320, 300)];
        let batch = save_all_session(&png_bytes, &raw_frames, &dir.join("batch"), "session").expect("save all");
        assert_eq!(batch.len(), 3);
        assert!(batch.iter().all(|p| p.exists()));

        let pdf_cont = export_pdf_from_png(&png_bytes, &dir.join("cont.pdf"), "continuous").expect("pdf cont");
        let cont_bytes = fs::read(&pdf_cont).expect("read cont");
        assert!(cont_bytes.starts_with(b"%PDF-1.4"));
        assert!(String::from_utf8_lossy(&cont_bytes).contains("/Type /Page"));

        let pdf_page = export_pdf_from_png(&png_bytes, &dir.join("paged.pdf"), "paginated").expect("pdf paged");
        let paged_bytes = fs::read(&pdf_page).expect("read paged");
        assert!(paged_bytes.starts_with(b"%PDF-1.4"));
        assert!(String::from_utf8_lossy(&paged_bytes).contains("/Count 2"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn continuous_pdf_splits_pages_exceeding_14400pt_without_scaling() {
        let dir = temp_dir("exporter_tall");
        // 20000px at 96 DPI = 15000pt (> 14400pt limit) -> must split into 2 pages
        let tall = RgbaImage::from_pixel(100, 20_000, Rgba([240, 244, 232, 255]));
        let png_bytes = encode_rgba_as_png(&tall).expect("encode tall png");
        let pdf_path =
            export_pdf_from_png(&png_bytes, &dir.join("tall_cont.pdf"), "continuous")
                .expect("export tall continuous pdf");
        let bytes = fs::read(&pdf_path).expect("read pdf");
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("/Count 2"), "expected 2 split pages in continuous PDF");
        let _ = fs::remove_dir_all(&dir);
    }
}
