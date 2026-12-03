use image::{Rgba, RgbaImage};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SeamGap {
    pub frame_index: usize,
    pub y_position: u32,
    pub confidence: f32,
}

#[derive(Debug, Clone)]
pub struct StitchResult {
    pub image: RgbaImage,
    pub gaps: Vec<SeamGap>,
    pub used_frames: usize,
    pub seam_ys: Vec<u32>,
}

#[derive(Debug, Clone)]
pub struct ScrollStitcher {
    pub scrollbar_margin: u32,
    pub min_confidence: f32,
    pub max_overlap_mae: f32,
    pub duplicate_mae_threshold: f32,
}

impl Default for ScrollStitcher {
    fn default() -> Self {
        Self {
            scrollbar_margin: 24,
            min_confidence: 0.78,
            max_overlap_mae: 12.0,
            duplicate_mae_threshold: 1.2,
        }
    }
}

impl ScrollStitcher {
    pub fn stitch(&self, frames: &[RgbaImage]) -> Result<StitchResult, String> {
        if frames.is_empty() {
            return Err("At least one frame is required".to_string());
        }
        let width = frames[0].width();
        if width == 0 || frames[0].height() == 0 {
            return Err("Frames must have non-zero dimensions".to_string());
        }
        for (idx, frame) in frames.iter().enumerate().skip(1) {
            if frame.width() != width {
                return Err(format!("Frame {idx} width {} != {width}", frame.width()));
            }
            if frame.height() == 0 {
                return Err(format!("Frame {idx} has zero height"));
            }
        }

        let kept = self.drop_duplicate_frames(frames);
        if kept.len() == 1 {
            return Ok(StitchResult {
                image: kept[0].clone(),
                gaps: Vec::new(),
                used_frames: 1,
                seam_ys: Vec::new(),
            });
        }

        let (top_trim, bottom_trim) = self.detect_sticky_chrome(&kept);
        let header_band = if top_trim > 0 {
            Some(crop_rows(&kept[0], 0, top_trim))
        } else {
            None
        };
        let footer_band = if bottom_trim > 0 {
            let last = &kept[kept.len() - 1];
            Some(crop_rows(last, last.height() - bottom_trim, last.height()))
        } else {
            None
        };

        let bodies: Vec<RgbaImage> = kept
            .iter()
            .map(|f| crop_rows(f, top_trim, f.height() - bottom_trim))
            .collect();

        let mut canvas = bodies[0].clone();
        let mut gaps = Vec::new();
        let mut seam_ys = Vec::new();

        for (frame_idx, curr) in bodies.iter().enumerate().skip(1) {
            let (overlap, score) = self.find_vertical_overlap(&canvas, curr);
            let seam_y = canvas.height() + top_trim;
            seam_ys.push(seam_y);
            match overlap {
                Some(ov) if ov > 0 && ov < curr.height() => {
                    let tail = crop_rows(curr, ov, curr.height());
                    canvas = vstack_images(&[&canvas, &tail]);
                }
                _ => {
                    gaps.push(SeamGap {
                        frame_index: frame_idx,
                        y_position: seam_y,
                        confidence: score,
                    });
                    canvas = vstack_images(&[&canvas, curr]);
                }
            }
        }

        let mut parts: Vec<&RgbaImage> = Vec::new();
        if let Some(ref h) = header_band {
            if h.height() > 0 {
                parts.push(h);
            }
        }
        if canvas.height() > 0 {
            parts.push(&canvas);
        }
        if let Some(ref f) = footer_band {
            if f.height() > 0 {
                parts.push(f);
            }
        }

        let final_image = if parts.len() == 1 {
            parts[0].clone()
        } else {
            vstack_images(&parts)
        };

        Ok(StitchResult {
            image: final_image,
            gaps,
            used_frames: kept.len(),
            seam_ys,
        })
    }

    fn match_width(&self, width: u32) -> u32 {
        let min_w = 140.max(self.scrollbar_margin.saturating_mul(3));
        if width > min_w {
            width - self.scrollbar_margin
        } else {
            width
        }
    }

    fn drop_duplicate_frames(&self, frames: &[RgbaImage]) -> Vec<RgbaImage> {
        let match_w = self.match_width(frames[0].width());
        let mut kept = vec![frames[0].clone()];
        for frame in frames.iter().skip(1) {
            let prev = &kept[kept.len() - 1];
            if prev.height() == frame.height() {
                let mae = region_rgb_mae(prev, 0, frame, 0, prev.height(), match_w);
                if mae <= self.duplicate_mae_threshold {
                    continue;
                }
            }
            kept.push(frame.clone());
        }
        kept
    }

    fn detect_sticky_chrome(&self, frames: &[RgbaImage]) -> (u32, u32) {
        let min_h = frames.iter().map(|f| f.height()).min().unwrap_or(0);
        let max_trim = ((min_h as f32) * 0.30) as u32;
        if max_trim == 0 {
            return (0, 0);
        }

        let match_w = self.match_width(frames[0].width());
        let mut top_trim = max_trim;
        let mut bottom_trim = max_trim;

        for pair in frames.windows(2) {
            let prev = &pair[0];
            let curr = &pair[1];

            let mut same_top = 0u32;
            for y in 0..max_trim {
                if row_rgb_mae(prev, y, curr, y, match_w) <= 1.5 {
                    same_top += 1;
                } else {
                    break;
                }
            }
            top_trim = top_trim.min(same_top);

            let mut same_bot = 0u32;
            for offset in 1..=max_trim {
                let py = prev.height() - offset;
                let cy = curr.height() - offset;
                if row_rgb_mae(prev, py, curr, cy, match_w) <= 1.5 {
                    same_bot += 1;
                } else {
                    break;
                }
            }
            bottom_trim = bottom_trim.min(same_bot);
        }

        if top_trim > 0 && region_rgb_stddev(&frames[0], 0, top_trim, match_w) <= 2.0 {
            top_trim = 0;
        }
        if bottom_trim > 0 {
            let last = &frames[frames.len() - 1];
            if region_rgb_stddev(last, last.height() - bottom_trim, last.height(), match_w) <= 2.0 {
                bottom_trim = 0;
            }
        }

        if top_trim + bottom_trim >= min_h.saturating_sub(32) {
            return (0, 0);
        }
        (top_trim, bottom_trim)
    }

    fn find_vertical_overlap(&self, canvas: &RgbaImage, curr: &RgbaImage) -> (Option<u32>, f32) {
        let curr_h = curr.height();
        let match_w = self.match_width(curr.width());
        let patch_h = (curr_h / 4).clamp(24, 72);
        if curr_h <= patch_h + 8 {
            return (None, 0.0);
        }

        let mut best_ty = 0u32;
        let mut best_std = -1.0f32;
        let max_ty = (curr_h - patch_h).min(curr_h / 2);
        let mut ty = 0u32;
        while ty <= max_ty {
            let s = region_rgb_stddev(curr, ty, ty + patch_h, match_w);
            if s > best_std {
                best_std = s;
                best_ty = ty;
            }
            if s >= 12.0 {
                break;
            }
            ty += 8;
        }

        if best_std < 1.5 {
            return (None, 0.0);
        }

        let search_h = canvas.height().min(((curr_h as f32) * 1.35) as u32);
        if search_h <= patch_h {
            return (None, 0.0);
        }

        let search_top = canvas.height() - search_h;
        let max_match_y = search_h - patch_h;

        let patch_gray = to_gray_strip(curr, best_ty, patch_h, match_w);
        let patch_mean = patch_gray.iter().sum::<f32>() / (patch_gray.len() as f32);
        let mut patch_centered = Vec::with_capacity(patch_gray.len());
        let mut patch_norm_sq = 0.0f64;
        for &v in &patch_gray {
            let d = (v - patch_mean) as f64;
            patch_centered.push(d as f32);
            patch_norm_sq += d * d;
        }
        let patch_norm = patch_norm_sq.sqrt();
        if patch_norm <= 1e-3 {
            return (None, 0.0);
        }

        let search_gray = to_gray_strip(canvas, search_top, search_h, match_w);
        let stride = match_w as usize;

        // Precompute per-row sums and squared sums for O(1) window variance lookup.
        let mut pref_sum = vec![0.0f64; (search_h + 1) as usize];
        let mut pref_sq = vec![0.0f64; (search_h + 1) as usize];
        for r in 0..search_h as usize {
            let row = &search_gray[r * stride..(r + 1) * stride];
            let mut rs = 0.0f64;
            let mut rq = 0.0f64;
            for &v in row {
                let vf = v as f64;
                rs += vf;
                rq += vf * vf;
            }
            pref_sum[r + 1] = pref_sum[r] + rs;
            pref_sq[r + 1] = pref_sq[r] + rq;
        }

        let n_pixels = (patch_h as usize * stride) as f64;

        let eval_ncc = |match_y: u32, x_step: usize, y_step: usize| -> Option<(u32, f32)> {
            let canvas_match_y = search_top + match_y;
            let canvas_start_y = canvas_match_y as i64 - best_ty as i64;
            let overlap = canvas.height() as i64 - canvas_start_y;
            if overlap < 8 || overlap > (curr_h as i64 - 2) || canvas_start_y < 0 {
                return None;
            }

            let y0 = match_y as usize;
            let y1 = y0 + patch_h as usize;
            let sum_s = pref_sum[y1] - pref_sum[y0];
            let sum_sq = pref_sq[y1] - pref_sq[y0];
            let var_s = (sum_sq - (sum_s * sum_s) / n_pixels).max(0.0);
            let norm_s = var_s.sqrt();
            if norm_s <= 1e-3 {
                return Some((overlap as u32, 0.0));
            }

            let mut dot = 0.0f64;
            let mut pr = 0usize;
            while pr < patch_h as usize {
                let s_row = &search_gray[(y0 + pr) * stride..(y0 + pr + 1) * stride];
                let t_row = &patch_centered[pr * stride..(pr + 1) * stride];
                let mut c = 0usize;
                while c < stride {
                    dot += (s_row[c] as f64) * (t_row[c] as f64);
                    c += x_step;
                }
                pr += y_step;
            }
            let scale = (x_step * y_step) as f64;
            let score = ((dot * scale) / (norm_s * patch_norm)) as f32;
            Some((overlap as u32, score))
        };

        // Coarse scan (step 2) to shortlist valid scroll offsets quickly.
        let mut coarse: Vec<(u32, f32)> = Vec::new();
        let mut my = 0u32;
        while my <= max_match_y {
            if let Some((_, score)) = eval_ncc(my, 2, 2) {
                coarse.push((my, score));
            }
            my += 2;
        }
        if coarse.is_empty() {
            return (None, 0.0);
        }

        coarse.sort_by(|a, b| b.1.total_cmp(&a.1));

        let mut peaks: Vec<u32> = Vec::new();
        for (cand_y, _) in &coarse {
            if peaks.iter().all(|&p| cand_y.abs_diff(p) >= 6) {
                peaks.push(*cand_y);
                if peaks.len() >= 8 {
                    break;
                }
            }
        }

        // Refine peaks at 1px resolution and validate against full-overlap RGB MAE.
        let mut best_score = 0.0f32;
        let mut best_overlap: Option<u32> = None;
        let mut best_mae = f32::INFINITY;

        for peak in peaks {
            let start = peak.saturating_sub(3);
            let end = (peak + 3).min(max_match_y);
            for fy in start..=end {
                let Some((overlap, score)) = eval_ncc(fy, 1, 1) else {
                    continue;
                };
                if score > best_score {
                    best_score = score;
                }
                if score < self.min_confidence {
                    continue;
                }
                let canvas_start_y = canvas.height() - overlap;
                let mae = region_rgb_mae(canvas, canvas_start_y, curr, 0, overlap, match_w);
                if mae <= self.max_overlap_mae
                    && (mae + 0.5 < best_mae
                        || ((mae - best_mae).abs() <= 0.5
                            && best_overlap.is_none_or(|bo| overlap > bo)))
                {
                    best_mae = mae;
                    best_overlap = Some(overlap);
                }
            }
        }

        (best_overlap, best_score)
    }
}

fn crop_rows(img: &RgbaImage, y_start: u32, y_end: u32) -> RgbaImage {
    let h = y_end.saturating_sub(y_start);
    let w = img.width();
    let row_bytes = (w as usize) * 4;
    let start = (y_start as usize) * row_bytes;
    let end = start + (h as usize) * row_bytes;
    let slice = &img.as_raw()[start..end];
    RgbaImage::from_raw(w, h, slice.to_vec()).unwrap_or_else(|| RgbaImage::new(w, h))
}

fn vstack_images(parts: &[&RgbaImage]) -> RgbaImage {
    let w = parts[0].width();
    let total_h: u32 = parts.iter().map(|p| p.height()).sum();
    let mut raw = Vec::with_capacity((w as usize) * (total_h as usize) * 4);
    for p in parts {
        raw.extend_from_slice(p.as_raw());
    }
    RgbaImage::from_raw(w, total_h, raw).unwrap_or_else(|| RgbaImage::from_pixel(w, total_h, Rgba([0, 0, 0, 255])))
}

fn to_gray_strip(img: &RgbaImage, y_start: u32, height: u32, match_w: u32) -> Vec<f32> {
    let mut out = Vec::with_capacity((match_w as usize) * (height as usize));
    let raw = img.as_raw();
    let full_stride = (img.width() as usize) * 4;
    for r in 0..height as usize {
        let row_off = (y_start as usize + r) * full_stride;
        for c in 0..match_w as usize {
            let p = row_off + c * 4;
            let g = 0.299 * (raw[p] as f32) + 0.587 * (raw[p + 1] as f32) + 0.114 * (raw[p + 2] as f32);
            out.push(g);
        }
    }
    out
}

fn row_rgb_mae(a: &RgbaImage, ay: u32, b: &RgbaImage, by: u32, match_w: u32) -> f32 {
    region_rgb_mae(a, ay, b, by, 1, match_w)
}

fn region_rgb_mae(a: &RgbaImage, ay: u32, b: &RgbaImage, by: u32, rows: u32, match_w: u32) -> f32 {
    let a_raw = a.as_raw();
    let b_raw = b.as_raw();
    let a_stride = (a.width() as usize) * 4;
    let b_stride = (b.width() as usize) * 4;
    let mut sum = 0u64;
    let mut count = 0u64;
    for r in 0..rows as usize {
        let ao = (ay as usize + r) * a_stride;
        let bo = (by as usize + r) * b_stride;
        for c in 0..match_w as usize {
            let ap = ao + c * 4;
            let bp = bo + c * 4;
            sum += (a_raw[ap] as i32 - b_raw[bp] as i32).unsigned_abs() as u64;
            sum += (a_raw[ap + 1] as i32 - b_raw[bp + 1] as i32).unsigned_abs() as u64;
            sum += (a_raw[ap + 2] as i32 - b_raw[bp + 2] as i32).unsigned_abs() as u64;
            count += 3;
        }
    }
    if count == 0 {
        0.0
    } else {
        (sum as f32) / (count as f32)
    }
}

fn region_rgb_stddev(img: &RgbaImage, y_start: u32, y_end: u32, match_w: u32) -> f32 {
    let raw = img.as_raw();
    let stride = (img.width() as usize) * 4;
    let mut sum = 0.0f64;
    let mut sq = 0.0f64;
    let mut count = 0.0f64;
    for y in y_start..y_end {
        let ro = (y as usize) * stride;
        for c in 0..match_w as usize {
            let p = ro + c * 4;
            for ch in 0..3 {
                let v = raw[p + ch] as f64;
                sum += v;
                sq += v * v;
                count += 1.0;
            }
        }
    }
    if count <= 1.0 {
        return 0.0;
    }
    let mean = sum / count;
    ((sq / count) - mean * mean).max(0.0).sqrt() as f32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fill_rect(img: &mut RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32, color: [u8; 4]) {
        for y in y0..y1.min(img.height()) {
            for x in x0..x1.min(img.width()) {
                img.put_pixel(x, y, Rgba(color));
            }
        }
    }

    fn make_long_document(width: u32, height: u32) -> RgbaImage {
        let mut canvas = RgbaImage::from_pixel(width, height, Rgba([245, 245, 245, 255]));
        let mut state: u64 = 42;
        let mut next_u8 = |lo: u8, hi: u8| -> u8 {
            state = state.wrapping_mul(6364136223846793005).wrapping_add(1);
            let span = (hi - lo) as u64;
            lo + ((state >> 32) % span.max(1)) as u8
        };
        let mut y = 20u32;
        while y + 14 < height.saturating_sub(20) {
            let r = next_u8(30, 170);
            let g = next_u8(30, 170);
            let b = next_u8(30, 170);
            let line_w = 120 + (next_u8(0, 180) as u32).min(width.saturating_sub(180));
            fill_rect(&mut canvas, 24, y, 24 + line_w, y + 14, [r, g, b, 255]);
            let marker_x = 8 + ((y / 36) % 3) * 4;
            fill_rect(&mut canvas, marker_x, y + 2, marker_x + 4, y + 10, [20, 20, 20, 255]);
            y += 36;
        }
        canvas
    }

    #[test]
    fn single_frame_returns_exact_copy() {
        let page = make_long_document(320, 260);
        let res = ScrollStitcher::default().stitch(&[page.clone()]).expect("stitch");
        assert_eq!(res.image.dimensions(), page.dimensions());
        assert_eq!(res.image.as_raw(), page.as_raw());
        assert!(res.gaps.is_empty());
        assert_eq!(res.used_frames, 1);
    }

    #[test]
    fn empty_frames_returns_error() {
        let err = ScrollStitcher::default().stitch(&[]).expect_err("empty error");
        assert!(err.contains("At least one frame"));
    }

    #[test]
    fn stitches_overlapping_scroll_frames_accurately() {
        let page = make_long_document(400, 900);
        let frames = vec![
            crop_rows(&page, 0, 300),
            crop_rows(&page, 180, 480),
            crop_rows(&page, 360, 660),
            crop_rows(&page, 540, 840),
            crop_rows(&page, 600, 900),
        ];
        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty());
        assert_eq!(res.image.dimensions(), page.dimensions());
        let mae = region_rgb_mae(&res.image, 0, &page, 0, page.height(), page.width());
        assert!(mae < 1.0, "mae={mae}");
    }

    #[test]
    fn ignores_static_right_scrollbar_during_matching() {
        let page = make_long_document(400, 700);
        let mut f1 = crop_rows(&page, 0, 300);
        let mut f2 = crop_rows(&page, 180, 480);
        for f in [&mut f1, &mut f2] {
            fill_rect(f, 382, 0, 400, 300, [220, 220, 220, 255]);
            fill_rect(f, 386, 40, 396, 120, [120, 120, 120, 255]);
        }
        let res = ScrollStitcher::default().stitch(&[f1, f2]).expect("stitch");
        assert!(res.gaps.is_empty());
        assert!((res.image.height() as i32 - 480).abs() <= 2);
    }

    #[test]
    fn handles_sticky_top_header_and_bottom_bar_without_duplication() {
        let body = make_long_document(420, 800);
        let mut header = RgbaImage::from_pixel(420, 50, Rgba([30, 30, 30, 255]));
        fill_rect(&mut header, 20, 15, 160, 32, [200, 240, 30, 255]);
        let mut footer = RgbaImage::from_pixel(420, 48, Rgba([42, 42, 42, 255]));
        fill_rect(&mut footer, 24, 12, 360, 34, [90, 95, 100, 255]);

        let compose = |start_y: u32| -> RgbaImage {
            let vp = crop_rows(&body, start_y, start_y + 240);
            vstack_images(&[&header, &vp, &footer])
        };

        let frames = vec![compose(0), compose(140), compose(280)];
        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty());
        assert!((res.image.height() as i32 - 618).abs() <= 3, "h={}", res.image.height());
    }

    #[test]
    fn skips_duplicate_unscrolled_frame() {
        let page = make_long_document(360, 600);
        let f1 = crop_rows(&page, 0, 280);
        let f1_dup = f1.clone();
        let f2 = crop_rows(&page, 160, 440);
        let res = ScrollStitcher::default().stitch(&[f1, f1_dup, f2]).expect("stitch");
        assert_eq!(res.used_frames, 2);
        assert!(res.gaps.is_empty());
        assert_eq!(res.image.height(), 440);
    }

    #[test]
    fn detects_scroll_gap_when_frames_do_not_overlap() {
        let page = make_long_document(380, 900);
        let f1 = crop_rows(&page, 0, 260);
        let f2 = crop_rows(&page, 460, 720);
        let res = ScrollStitcher::default().stitch(&[f1, f2]).expect("stitch");
        assert_eq!(res.gaps.len(), 1);
        assert_eq!(res.gaps[0].frame_index, 1);
        assert_eq!(res.image.height(), 520);
    }

    #[test]
    fn handles_repeating_list_patterns_cleanly() {
        let mut page = RgbaImage::from_pixel(560, 900, Rgba([246, 246, 246, 255]));
        let mut i = 0u32;
        let mut y = 40u32;
        while y < 840 {
            let bg = if i % 2 == 0 { [36, 46, 28, 255] } else { [228, 238, 210, 255] };
            let card_w = 240 + ((i * 53) % 200);
            fill_rect(&mut page, 36, y, 36 + card_w, y + 76, bg);
            let accent = if i % 2 == 0 { [201, 243, 29, 255] } else { [28, 42, 6, 255] };
            fill_rect(&mut page, 56, y + 18, 160 + ((i * 23) % 120), y + 32, accent);
            i += 1;
            y += 110;
        }
        let frames = vec![
            crop_rows(&page, 0, 360),
            crop_rows(&page, 220, 580),
            crop_rows(&page, 440, 800),
            crop_rows(&page, 540, 900),
        ];
        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty());
        assert_eq!(res.image.dimensions(), page.dimensions());
    }
}
