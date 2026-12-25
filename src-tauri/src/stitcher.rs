use image::{Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

const TILE_W: usize = 32;
const TILE_H: usize = 12;
const MIN_EXACT_OVERLAP: u32 = 16;

pub const MAX_OUTPUT_H: u32 = 30_000;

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
    /// Input frame index that starts at each seam, in the same order as `seam_ys`.
    pub seam_frames: Vec<usize>,
    pub reached_limit: bool,
}

#[derive(Debug, Clone)]
pub struct ScrollStitcher {
    pub scrollbar_margin: u32,
    /// Rows at the top of a frame that may hold a sticky date pill, never copied into a seam.
    pub top_pill_guard: u32,
    /// Most rows above a seam that are redrawn to drop a floating bottom button.
    pub max_bottom_overwrite: u32,
    pub min_confidence: f32,
    pub max_overlap_mae: f32,
    pub duplicate_mae_threshold: f32,
    pub max_output_height: u32,
}

impl Default for ScrollStitcher {
    fn default() -> Self {
        Self {
            scrollbar_margin: 24,
            top_pill_guard: 48,
            max_bottom_overwrite: 120,
            min_confidence: 0.78,
            max_overlap_mae: 12.0,
            duplicate_mae_threshold: 1.2,
            max_output_height: MAX_OUTPUT_H,
        }
    }
}

impl ScrollStitcher {
    pub fn with_scale(scale_factor: f64) -> Self {
        let s = if scale_factor > 0.0 { scale_factor } else { 1.0 };
        Self {
            scrollbar_margin: (24.0 * s).ceil() as u32,
            top_pill_guard: (48.0 * s).ceil() as u32,
            max_bottom_overwrite: (120.0 * s).ceil() as u32,
            ..Self::default()
        }
    }
    pub fn stitch(&self, frames: &[RgbaImage]) -> Result<StitchResult, String> {
        self.stitch_with_overrides(frames, &HashMap::new())
    }

    pub fn stitch_with_overrides(
        &self,
        frames: &[RgbaImage],
        overlap_nudges: &HashMap<usize, i32>,
    ) -> Result<StitchResult, String> {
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

        let (mut kept, mut source) = self.drop_duplicate_frames(frames);
        if kept.len() == 1 {
            let mut img = kept[0].clone();
            let reached_limit = img.height() > self.max_output_height;
            if reached_limit {
                img = crop_rows(&img, 0, self.max_output_height);
            }
            return Ok(StitchResult {
                image: img,
                gaps: Vec::new(),
                used_frames: 1,
                seam_ys: Vec::new(),
                seam_frames: Vec::new(),
                reached_limit,
            });
        }

        let (top_trim, bottom_trim) = self.detect_sticky_chrome(&kept);

        let mut bodies: Vec<RgbaImage> = kept
            .iter()
            .map(|f| crop_rows(f, top_trim, f.height() - bottom_trim))
            .collect();

        let right_limit = self.match_width(bodies[0].width());
        let x_start = self.detect_static_left_sidebar(&bodies);
        let active_match_w = right_limit.saturating_sub(x_start);

        // Fixed wallpapers (e.g. WhatsApp) stay put while content scrolls; match on moving pixels only.
        let bg = estimate_static_background(&bodies, x_start, active_match_w);
        let mut masked: Option<Vec<RgbaImage>> = bg
            .as_ref()
            .map(|b| bodies.iter().map(|f| mask_foreground(f, b)).collect());

        // When most pairs line up to the pixel, a pair that does not is missing content in between.
        // Report that as a gap instead of guessing, or repeated rows would vanish unnoticed.
        let pairs = bodies.len() - 1;
        let mut steps_down: Vec<u32> = Vec::new();
        let mut steps_up: Vec<u32> = Vec::new();
        // Match the real pixels first; only when they disagree, the frames without their wallpaper.
        let exact_match = |a: &RgbaImage, b: &RgbaImage, without_bg: Option<(&RgbaImage, &RgbaImage)>| {
            let raw = exact_overlap(a, b, x_start, active_match_w);
            if raw.is_some_and(|m| m.sure && m.share >= 0.9) {
                return raw;
            }
            let fg = without_bg.and_then(|(a, b)| exact_overlap(a, b, x_start, active_match_w));
            match (raw, fg) {
                (Some(r), Some(f)) if (r.sure, r.share) >= (f.sure, f.share) => Some(r),
                (r, f) => f.or(r),
            }
        };
        for (i, p) in bodies.windows(2).enumerate() {
            let fg = masked.as_ref().map(|m| (&m[i], &m[i + 1]));
            let down = exact_match(&p[0], &p[1], fg).filter(|m| m.sure);
            let up = if down.is_some_and(|m| m.share >= 0.995) {
                None
            } else {
                exact_match(&p[1], &p[0], fg.map(|(a, b)| (b, a))).filter(|m| m.sure)
            };
            match (down, up) {
                (Some(d), u) if u.is_none_or(|u| d.share >= u.share) => {
                    steps_down.push(p[1].height() - d.overlap)
                }
                (_, Some(u)) => steps_up.push(p[0].height() - u.overlap),
                _ => {}
            }
        }
        steps_down.retain(|&s| s > 0);
        steps_up.retain(|&s| s > 0);
        let exact_only = pairs >= 3 && (steps_down.len() + steps_up.len()) * 2 > pairs;
        let steps = if steps_up.len() > steps_down.len() { &mut steps_up } else { &mut steps_down };
        steps.sort_unstable();
        let usual_step = steps.get(steps.len() / 2).copied();
        let known_direction = (steps_up.len() != steps_down.len()).then_some(steps_up.len() > steps_down.len());

        // Detect scroll direction from the first pair with a clear non-zero vertical match.
        let mut is_upward = known_direction.unwrap_or(false);
        let dir_src: &[RgbaImage] = masked.as_deref().unwrap_or(&bodies);
        let dir_masked = masked.is_some();
        let undecided_pairs = if known_direction.is_some() { 0 } else { pairs };
        for i in 0..undecided_pairs {
            if is_unscrolled_with_local_animation(
                &dir_src[i],
                &dir_src[i + 1],
                x_start,
                active_match_w,
                dir_masked,
            ) {
                continue;
            }
            let min_advance = 4u32;
            let (ufwd, _) =
                self.find_vertical_overlap(&bodies[i], &bodies[i + 1], x_start, active_match_w);
            if ufwd.is_some_and(|ov| ov < bodies[i + 1].height().saturating_sub(min_advance)) {
                break;
            }
            if let Some(ref m) = masked {
                let (mfwd, _) =
                    self.find_vertical_overlap(&m[i], &m[i + 1], x_start, active_match_w);
                if mfwd.is_some_and(|ov| ov < m[i + 1].height().saturating_sub(min_advance)) {
                    break;
                }
            }
            let (urev, _) =
                self.find_vertical_overlap(&bodies[i + 1], &bodies[i], x_start, active_match_w);
            if urev.is_some_and(|ov| ov < bodies[i].height().saturating_sub(min_advance)) {
                is_upward = true;
                break;
            }
            if let Some(ref m) = masked {
                let (mrev, _) =
                    self.find_vertical_overlap(&m[i + 1], &m[i], x_start, active_match_w);
                if mrev.is_some_and(|ov| ov < m[i].height().saturating_sub(min_advance)) {
                    is_upward = true;
                    break;
                }
            }
        }
        if is_upward {
            kept.reverse();
            source.reverse();
            bodies.reverse();
            if let Some(ref mut m) = masked {
                m.reverse();
            }
        }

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

        let chrome_h = top_trim + bottom_trim;
        let max_body_h = self.max_output_height.saturating_sub(chrome_h).max(1);

        let mut canvas = if bodies[0].height() > max_body_h {
            crop_rows(&bodies[0], 0, max_body_h)
        } else {
            bodies[0].clone()
        };
        let mut match_canvas = masked.as_ref().map(|m| {
            if m[0].height() > max_body_h {
                crop_rows(&m[0], 0, max_body_h)
            } else {
                m[0].clone()
            }
        });
        let mut gaps = Vec::new();
        let mut seam_ys = Vec::new();
        let mut seam_frames = Vec::new();
        let mut used_frames = 1usize;
        let mut last_stitched_idx = 0usize;
        let mut reached_limit = bodies[0].height() > max_body_h;

        if !reached_limit {
            const MIN_ADVANCE: u32 = 4;
            for (frame_idx, curr) in bodies.iter().enumerate().skip(1) {
                let masked_curr = masked.as_ref().map(|m| &m[frame_idx]);
                let exact = exact_match(&canvas, curr, match_canvas.as_ref().zip(masked_curr));
                let sure = exact.is_some_and(|m| m.sure);
                let (mut overlap, mut score) = match exact {
                    Some(m) if m.sure => (Some(m.overlap), m.share),
                    _ => self.find_vertical_overlap(&canvas, curr, x_start, active_match_w),
                };
                let unmasked_is_scroll =
                    overlap.is_some_and(|ov| ov < curr.height().saturating_sub(MIN_ADVANCE));
                if !sure && !unmasked_is_scroll {
                    if let (Some(mc), Some(mcurr)) = (&match_canvas, masked_curr) {
                        let (mov, mscore) =
                            self.find_vertical_overlap(mc, mcurr, x_start, active_match_w);
                        if mov.is_some() {
                            overlap = mov;
                        }
                        score = score.max(mscore);
                    }
                }
                if exact_only && !sure {
                    // The tolerant matcher alone may not decide here; both have to agree.
                    overlap = overlap.filter(|ov| exact.is_some_and(|m| m.overlap.abs_diff(*ov) <= 1));
                }

                if overlap.is_none() {
                    let unmoved = || {
                        let fg = masked.as_ref().map(|m| (&m[last_stitched_idx], &m[frame_idx]));
                        exact_match(&bodies[last_stitched_idx], curr, fg)
                            .is_some_and(|m| m.sure && m.overlap == curr.height())
                    };
                    if exact_only
                        && (unmoved() || exact_contains(&canvas, curr, x_start, active_match_w))
                    {
                        continue;
                    }
                    overlap = usual_step
                        .and_then(|step| curr.height().checked_sub(step))
                        .filter(|&ov| blank_overlap(&canvas, curr, ov, x_start, active_match_w));
                }

                match overlap {
                    Some(ov) if ov >= curr.height().saturating_sub(MIN_ADVANCE) => {
                        // Zero or tiny scroll (e.g. hover/caret change): skip without gap or seam.
                        continue;
                    }
                    Some(base_ov) if base_ov > 0 => {
                        let nudge = overlap_nudges.get(&source[frame_idx]).copied().unwrap_or(0);
                        let ov = ((base_ov as i64) + (nudge as i64))
                            .clamp(1, curr.height().saturating_sub(1) as i64) as u32;
                        let remaining = max_body_h.saturating_sub(canvas.height());
                        let tail_h = curr.height() - ov;
                        if remaining == 0 {
                            reached_limit = true;
                            break;
                        }
                        // Overwrite bottom overlap rows with curr's clean middle rows to drop floating bottom buttons
                        // while staying below any top sticky date pill (top_pill_guard).
                        let overwrite = if ov > self.top_pill_guard {
                            (ov / 2)
                                .min(self.max_bottom_overwrite)
                                .min(ov - self.top_pill_guard)
                                .min(canvas.height())
                        } else {
                            0
                        };
                        let seam_y = canvas.height().saturating_sub(overwrite) + top_trim;
                        seam_ys.push(seam_y);
                        seam_frames.push(source[frame_idx]);
                        let take_h = tail_h.min(remaining);
                        canvas = replace_and_append_rows(canvas, overwrite, curr, ov - overwrite, ov + take_h);
                        if let (Some(mc), Some(mcurr)) = (match_canvas.take(), masked_curr) {
                            match_canvas = Some(replace_and_append_rows(
                                mc,
                                overwrite,
                                mcurr,
                                ov - overwrite,
                                ov + take_h,
                            ));
                        }
                        used_frames += 1;
                        last_stitched_idx = frame_idx;
                        if take_h < tail_h || canvas.height() >= max_body_h {
                            reached_limit = true;
                            break;
                        }
                    }
                    _ => {
                        // Skip unscrolled frames that only differ in a local animated sticker/GIF region.
                        let idle_animated = !exact_only && match (masked.as_deref(), masked_curr) {
                            (Some(m), Some(mcurr)) => is_unscrolled_with_local_animation(
                                &m[last_stitched_idx],
                                mcurr,
                                x_start,
                                active_match_w,
                                true,
                            ),
                            _ => is_unscrolled_with_local_animation(
                                &bodies[last_stitched_idx],
                                curr,
                                x_start,
                                active_match_w,
                                false,
                            ),
                        };
                        if idle_animated {
                            continue;
                        }
                        // Before declaring a gap, check if user scrolled backward into already-captured content.
                        let contained_masked = !exact_only && match (&match_canvas, masked_curr) {
                            (Some(mc), Some(mcurr)) => {
                                self.is_contained_in_canvas(mc, mcurr, x_start, active_match_w)
                            }
                            _ => false,
                        };
                        if contained_masked
                            || !exact_only && self.is_contained_in_canvas(&canvas, curr, x_start, active_match_w)
                        {
                            continue;
                        }
                        let remaining = max_body_h.saturating_sub(canvas.height());
                        if remaining == 0 {
                            reached_limit = true;
                            break;
                        }
                        let seam_y = canvas.height() + top_trim;
                        seam_ys.push(seam_y);
                        seam_frames.push(source[frame_idx]);
                        gaps.push(SeamGap {
                            frame_index: source[frame_idx],
                            y_position: seam_y,
                            confidence: score,
                        });
                        // Nothing overlaps here, so a manual nudge trims the top of the new frame.
                        let trim = overlap_nudges.get(&source[frame_idx]).copied().unwrap_or(0);
                        let trim = trim.clamp(0, curr.height() as i32 - 1) as u32;
                        let take_h = (curr.height() - trim).min(remaining);
                        canvas = replace_and_append_rows(canvas, 0, curr, trim, trim + take_h);
                        if let (Some(mc), Some(mcurr)) = (match_canvas.take(), masked_curr) {
                            match_canvas = Some(replace_and_append_rows(mc, 0, mcurr, trim, trim + take_h));
                        }
                        used_frames += 1;
                        last_stitched_idx = frame_idx;
                        if take_h < curr.height() - trim || canvas.height() >= max_body_h {
                            reached_limit = true;
                            break;
                        }
                    }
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
            used_frames,
            seam_ys,
            seam_frames,
            reached_limit,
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

    fn drop_duplicate_frames(&self, frames: &[RgbaImage]) -> (Vec<RgbaImage>, Vec<usize>) {
        let match_w = self.match_width(frames[0].width());
        let mut kept = vec![frames[0].clone()];
        let mut source = vec![0];
        for (idx, frame) in frames.iter().enumerate().skip(1) {
            let prev = &kept[kept.len() - 1];
            if prev.height() == frame.height() {
                let mae = region_rgb_mae(prev, 0, frame, 0, prev.height(), 0, match_w);
                if mae <= self.duplicate_mae_threshold {
                    continue;
                }
            }
            kept.push(frame.clone());
            source.push(idx);
        }
        (kept, source)
    }

    fn detect_static_left_sidebar(&self, bodies: &[RgbaImage]) -> u32 {
        let right_limit = self.match_width(bodies[0].width());
        let max_left = ((bodies[0].width() as f32) * 0.45) as u32;
        let scan_w = max_left.min(right_limit);
        let min_h = bodies.iter().map(|b| b.height()).min().unwrap_or(0);
        if scan_w == 0 || min_h < 16 || right_limit <= 120 {
            return 0;
        }

        let mut samples: Vec<u32> = Vec::new();
        for pair in bodies.windows(2) {
            let prev = &pair[0];
            let curr = &pair[1];
            if prev.height() == curr.height()
                && region_rgb_mae(prev, 0, curr, 0, min_h, 0, right_limit) <= 2.5
            {
                continue;
            }
            let a_raw = prev.as_raw();
            let b_raw = curr.as_raw();
            let a_stride = (prev.width() as usize) * 4;
            let b_stride = (curr.width() as usize) * 4;
            let sampled_rows = (0..min_h as usize).step_by(2).count() as u64;
            let mut same_left = 0u32;
            for x in 0..scan_w as usize {
                let mut diff = 0u64;
                let mut y = 0usize;
                while y < min_h as usize {
                    let ap = y * a_stride + x * 4;
                    let bp = y * b_stride + x * 4;
                    diff += (a_raw[ap] as i32 - b_raw[bp] as i32).unsigned_abs() as u64;
                    diff += (a_raw[ap + 1] as i32 - b_raw[bp + 1] as i32).unsigned_abs() as u64;
                    diff += (a_raw[ap + 2] as i32 - b_raw[bp + 2] as i32).unsigned_abs() as u64;
                    y += 2;
                }
                let col_mae = (diff as f32) / ((sampled_rows * 3).max(1) as f32);
                if col_mae <= 2.5 {
                    same_left += 1;
                } else {
                    break;
                }
            }
            if same_left == scan_w
                && region_rgb_mae(prev, 0, curr, 0, min_h, scan_w, right_limit - scan_w) <= 2.5
            {
                continue;
            }
            samples.push(same_left);
        }

        if samples.is_empty() {
            return 0;
        }
        samples.sort_unstable();
        let left_trim = samples[(samples.len() - 1) / 2];
        if left_trim + 120 >= right_limit {
            0
        } else {
            left_trim
        }
    }

    fn detect_sticky_chrome(&self, frames: &[RgbaImage]) -> (u32, u32) {
        let min_h = frames.iter().map(|f| f.height()).min().unwrap_or(0);
        let max_trim = ((min_h as f32) * 0.30) as u32;
        if max_trim == 0 {
            return (0, 0);
        }

        let match_w = self.match_width(frames[0].width());
        let mut top_samples: Vec<u32> = Vec::new();
        let mut bot_samples: Vec<u32> = Vec::new();

        for pair in frames.windows(2) {
            let prev = &pair[0];
            let curr = &pair[1];

            let same_top = measure_static_top(prev, curr, max_trim, match_w);
            let same_bot = measure_static_bottom(prev, curr, max_trim, match_w);

            // Skip zero-scroll pairs (top and bottom 30% both unchanged, e.g. local hover/caret).
            if same_top == max_trim && same_bot == max_trim {
                continue;
            }
            let last_row = curr.height() - 1;
            top_samples.push(without_blank_edge(curr, same_top, match_w, |i| i));
            bot_samples.push(without_blank_edge(curr, same_bot, match_w, |i| last_row - i));
        }

        if top_samples.is_empty() {
            return (0, 0);
        }
        top_samples.sort_unstable();
        bot_samples.sort_unstable();
        let mut top_trim = top_samples[(top_samples.len() - 1) / 2];
        let mut bottom_trim = bot_samples[(bot_samples.len() - 1) / 2];

        // Check stddev on a representative frame that actually has the chrome (last frame for header/footer).
        let check_frame = &frames[frames.len() - 1];
        if top_trim > 0 && region_rgb_stddev(check_frame, 0, top_trim, 0, match_w) <= 2.0 {
            top_trim = 0;
        }
        if bottom_trim > 0
            && region_rgb_stddev(
                check_frame,
                check_frame.height() - bottom_trim,
                check_frame.height(),
                0,
                match_w,
            ) <= 2.0
        {
            bottom_trim = 0;
        }

        if top_trim + bottom_trim >= min_h.saturating_sub(32) {
            return (0, 0);
        }
        (top_trim, bottom_trim)
    }

    fn find_vertical_overlap(
        &self,
        canvas: &RgbaImage,
        curr: &RgbaImage,
        x_start: u32,
        match_w: u32,
    ) -> (Option<u32>, f32) {
        let curr_h = curr.height();
        let patch_h = (curr_h / 6).clamp(24, 48);
        if curr_h <= patch_h + 8 || match_w == 0 {
            return (None, 0.0);
        }

        let max_ty = (curr_h - patch_h).min((curr_h * 2) / 3);
        // Probe multiple well-spaced template zones, starting below the top sticky date-pill band (~48px),
        // with a top-edge fallback so small manual overlaps still match cleanly.
        let safe_top = if curr_h >= 240 {
            52u32.min(curr_h / 5)
        } else {
            0
        };
        let zones: [(u32, u32); 4] = [
            (safe_top, (curr_h / 3).max(safe_top).min(max_ty)),
            (
                (curr_h / 4).max(safe_top + patch_h).min(max_ty),
                (curr_h / 2).min(max_ty),
            ),
            ((curr_h / 2).min(max_ty), max_ty),
            (0, safe_top.min(max_ty)),
        ];

        let mut templates: Vec<u32> = Vec::with_capacity(4);
        for (z_start, z_end) in zones {
            if z_start > z_end {
                continue;
            }
            let mut best_ty = z_start;
            let mut best_std = -1.0f32;
            let mut ty = z_start;
            while ty <= z_end {
                let s = region_rgb_stddev(curr, ty, ty + patch_h, x_start, match_w);
                if s > best_std {
                    best_std = s;
                    best_ty = ty;
                }
                if s >= 12.0 {
                    break;
                }
                ty += 8;
            }
            if best_std >= 1.5
                && templates
                    .iter()
                    .all(|&prev| prev.abs_diff(best_ty) >= patch_h / 2)
            {
                templates.push(best_ty);
            }
        }

        if templates.is_empty() {
            return (None, 0.0);
        }

        let search_h = canvas.height().min(((curr_h as f32) * 1.35) as u32);
        if search_h <= patch_h {
            return (None, 0.0);
        }

        let search_top = canvas.height() - search_h;
        let max_match_y = search_h - patch_h;
        let search_gray = to_gray_strip(canvas, search_top, search_h, x_start, match_w);
        let stride = match_w as usize;

        // Precompute per-row sums and squared sums once across all template zones for O(1) window variance lookup.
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
        let mut best_score = 0.0f32;
        let mut best_overlap: Option<u32> = None;
        let mut best_mae = f32::INFINITY;
        let mut best_overlap_ncc = -1.0f32;
        let mut mae_cache: HashMap<u32, Option<f32>> = HashMap::new();

        for best_ty in templates {
            let patch_gray = to_gray_strip(curr, best_ty, patch_h, x_start, match_w);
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
                continue;
            }

            let eval_ncc = |match_y: u32, x_step: usize, y_step: usize| -> Option<(u32, f32)> {
                let canvas_match_y = search_top + match_y;
                let canvas_start_y = canvas_match_y as i64 - best_ty as i64;
                let overlap = canvas.height() as i64 - canvas_start_y;
                if overlap < 8 || overlap > curr_h as i64 || canvas_start_y < 0 {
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

            let mut coarse: Vec<(u32, f32)> = Vec::new();
            let mut my = 0u32;
            while my <= max_match_y {
                if let Some((_, score)) = eval_ncc(my, 2, 2) {
                    coarse.push((my, score));
                }
                my += 2;
            }
            if coarse.is_empty() {
                continue;
            }

            coarse.sort_by(|a, b| b.1.total_cmp(&a.1));

            let mut peaks: Vec<u32> = Vec::new();
            for (cand_y, _) in &coarse {
                if peaks.iter().all(|&p| cand_y.abs_diff(p) >= 6) {
                    peaks.push(*cand_y);
                    if peaks.len() >= 6 {
                        break;
                    }
                }
            }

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
                    let mae_opt = *mae_cache.entry(overlap).or_insert_with(|| {
                        let canvas_start_y = canvas.height() - overlap;
                        overlap_fg_mae(
                            canvas,
                            canvas_start_y,
                            curr,
                            0,
                            overlap,
                            x_start,
                            match_w,
                            self.max_overlap_mae,
                        )
                    });
                    if let Some(mae) = mae_opt {
                        if mae <= self.max_overlap_mae {
                            let same_peak = best_overlap.is_some_and(|bo| overlap.abs_diff(bo) < 16);
                            let better = if same_peak {
                                mae + 0.05 < best_mae
                                    || ((mae - best_mae).abs() <= 0.05 && score > best_overlap_ncc)
                            } else {
                                mae + 0.5 < best_mae
                                    || ((mae - best_mae).abs() <= 0.5
                                        && best_overlap.is_none_or(|bo| overlap > bo))
                            };
                            if better {
                                best_mae = mae;
                                best_overlap = Some(overlap);
                                best_overlap_ncc = score;
                            }
                        }
                    }
                }
            }

            // Fast exit once a clean high-confidence scroll overlap is confirmed.
            if best_mae <= 1.5
                && best_score >= 0.94
                && best_overlap.is_some_and(|ov| ov >= curr_h / 4 && ov < curr_h.saturating_sub(4))
            {
                break;
            }
        }

        (best_overlap, best_score)
    }

    fn is_contained_in_canvas(
        &self,
        canvas: &RgbaImage,
        curr: &RgbaImage,
        x_start: u32,
        match_w: u32,
    ) -> bool {
        let curr_h = curr.height();
        if canvas.height() < curr_h || match_w == 0 {
            return false;
        }
        let patch_h = (curr_h / 4).clamp(24, 72);
        if curr_h <= patch_h + 8 {
            return false;
        }

        let mut best_ty = 0u32;
        let mut best_std = -1.0f32;
        let max_ty = (curr_h - patch_h).min(curr_h / 2);
        let mut ty = 0u32;
        while ty <= max_ty {
            let s = region_rgb_stddev(curr, ty, ty + patch_h, x_start, match_w);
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
            return false;
        }

        let search_h = canvas.height();
        let max_match_y = search_h.saturating_sub(patch_h);
        let patch_gray = to_gray_strip(curr, best_ty, patch_h, x_start, match_w);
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
            return false;
        }

        let search_gray = to_gray_strip(canvas, 0, search_h, x_start, match_w);
        let stride = match_w as usize;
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

        let eval = |match_y: u32, step: usize| -> Option<(u32, f32)> {
            let canvas_start_y = match_y as i64 - best_ty as i64;
            if canvas_start_y < 0 || (canvas_start_y as u32) + curr_h > canvas.height() {
                return None;
            }
            let y0 = match_y as usize;
            let y1 = y0 + patch_h as usize;
            let sum_s = pref_sum[y1] - pref_sum[y0];
            let sum_sq = pref_sq[y1] - pref_sq[y0];
            let var_s = (sum_sq - (sum_s * sum_s) / n_pixels).max(0.0);
            let norm_s = var_s.sqrt();
            if norm_s <= 1e-3 {
                return Some((canvas_start_y as u32, 0.0));
            }
            let mut dot = 0.0f64;
            let mut pr = 0usize;
            while pr < patch_h as usize {
                let s_row = &search_gray[(y0 + pr) * stride..(y0 + pr + 1) * stride];
                let t_row = &patch_centered[pr * stride..(pr + 1) * stride];
                let mut c = 0usize;
                while c < stride {
                    dot += (s_row[c] as f64) * (t_row[c] as f64);
                    c += step;
                }
                pr += step;
            }
            let scale = (step * step) as f64;
            let score = ((dot * scale) / (norm_s * patch_norm)) as f32;
            Some((canvas_start_y as u32, score))
        };

        let mut coarse: Vec<(u32, f32)> = Vec::new();
        let mut my = 0u32;
        while my <= max_match_y {
            if let Some((_, score)) = eval(my, 4) {
                if score >= self.min_confidence * 0.85 {
                    coarse.push((my, score));
                }
            }
            my += 4;
        }
        coarse.sort_by(|a, b| b.1.total_cmp(&a.1));

        for (peak, _) in coarse.into_iter().take(6) {
            let start = peak.saturating_sub(4);
            let end = (peak + 4).min(max_match_y);
            for fy in start..=end {
                if let Some((canvas_start_y, score)) = eval(fy, 1) {
                    if score >= self.min_confidence {
                        if let Some(mae) = overlap_fg_mae(
                            canvas,
                            canvas_start_y,
                            curr,
                            0,
                            curr_h,
                            x_start,
                            match_w,
                            self.max_overlap_mae,
                        ) {
                            if mae <= self.max_overlap_mae {
                                return true;
                            }
                        }
                    }
                }
            }
        }
        false
    }
}

/// Exact-match fingerprint of the bottom `rows` rows: one hash per sliding `TILE_W` x `TILE_H` tile,
/// plus one for the full width in the last column. Tiles of a single colour are 0.
struct TileMap {
    hashes: Vec<u64>,
    cols: usize,
    counts: HashMap<(usize, u64), u32>,
}

impl TileMap {
    fn new(img: &RgbaImage, rows: u32, x_start: u32, match_w: u32) -> Self {
        let mix = |h: u64, v: u64| (h ^ v).wrapping_mul(0x9e37_79b9_7f4a_7c15).rotate_left(23);
        let strips = (match_w as usize).div_ceil(TILE_W);
        let stride = (img.width() as usize) * 4;
        let mut lines: Vec<(u64, bool)> = Vec::with_capacity(rows as usize * strips);
        for y in (img.height() - rows) as usize..img.height() as usize {
            let from = y * stride + (x_start as usize) * 4;
            for strip in img.as_raw()[from..from + (match_w as usize) * 4].chunks(TILE_W * 4) {
                let pixels = strip.as_chunks::<4>().0;
                let flat = pixels.iter().all(|px| px == &pixels[0]);
                let hash = pixels.iter().fold(1, |h, px| mix(h, u64::from(u32::from_le_bytes(*px))));
                lines.push((hash, flat));
            }
        }
        let cols = strips + 1;
        let tile_rows = (rows as usize + 1).saturating_sub(TILE_H);
        let mut hashes = Vec::with_capacity(tile_rows * cols);
        let mut counts = HashMap::new();
        for y in 0..tile_rows {
            let mut full = 0u64;
            for x in 0..strips {
                let (first, _) = lines[y * strips + x];
                let mut blank = true;
                let mut hash = 7u64;
                for dy in 0..TILE_H {
                    let (h, flat) = lines[(y + dy) * strips + x];
                    blank &= flat && h == first;
                    hash = mix(hash, h);
                }
                let hash = if blank { 0 } else { hash | 1 };
                full = if hash == 0 && full == 0 { 0 } else { mix(full, hash.wrapping_add(x as u64)) | 1 };
                hashes.push(hash);
            }
            hashes.push(full);
        }
        for (i, &h) in hashes.iter().enumerate().filter(|(_, h)| **h != 0) {
            *counts.entry((i % cols, h)).or_default() += 1;
        }
        Self { hashes, cols, counts }
    }

    fn count(&self, i: usize, hash: u64) -> u32 {
        self.counts.get(&(i % self.cols, hash)).copied().unwrap_or(0)
    }
}

#[derive(Clone, Copy)]
struct ExactMatch {
    overlap: u32,
    share: f32,
    /// False when the evidence is weak: only good enough to back up the tolerant matcher.
    sure: bool,
}

/// Finds the overlap where pixels line up exactly. Each tile counts by how rare it is, so one
/// changing ID in a table outweighs hundreds of identical cells. Returns `None` when the evidence
/// is thin (sub-pixel scrolling, blank frames, look-alike rows only).
fn exact_overlap(
    canvas: &RgbaImage,
    curr: &RgbaImage,
    x_start: u32,
    match_w: u32,
) -> Option<ExactMatch> {
    let rows = curr.height().min(canvas.height());
    if rows < MIN_EXACT_OVERLAP || match_w == 0 {
        return None;
    }
    let tail = TileMap::new(canvas, rows, x_start, match_w);
    let head = TileMap::new(curr, curr.height(), x_start, match_w);
    let cols = head.cols;

    struct Tile {
        at: usize,
        weight: f32,
        known: bool,
        unique: bool,
    }
    let same_size = canvas.height() >= curr.height();
    let mut tiles: Vec<Tile> = Vec::new();
    let (mut still_rows, mut all_rows) = (0.0f32, 0.0f32);
    for (at, &h) in head.hashes.iter().enumerate().take(tail.hashes.len()) {
        if h == 0 {
            continue;
        }
        let (in_head, in_tail) = (head.count(at, h), tail.count(at, h));
        let weight = 1.0 / in_head.max(in_tail) as f32;
        let still = same_size && tail.hashes[at] == h;
        if at % cols == cols - 1 {
            all_rows += weight;
            if still {
                still_rows += weight;
            }
        }
        // A tile that did not move between frames belongs to a fixed sidebar or widget.
        if !still {
            tiles.push(Tile { at, weight, known: in_tail > 0, unique: in_head == 1 && in_tail == 1 });
        }
    }
    if still_rows >= 4.0 && still_rows >= all_rows * 0.5 {
        return Some(ExactMatch { overlap: curr.height(), share: still_rows / all_rows, sure: true });
    }

    #[derive(Clone, Copy)]
    struct Score {
        overlap: u32,
        hit: f32,
        unique: u32,
        rank: f32,
        share: f32,
    }
    let mut scores: Vec<Score> = Vec::with_capacity(rows as usize);
    for overlap in MIN_EXACT_OVERLAP..rows {
        let shift = (rows - overlap) as usize * cols;
        let end = (overlap as usize + 1 - TILE_H) * cols;
        let (mut hit, mut known, mut total, mut unique) = (0.0f32, 0.0f32, 0.0f32, 0u32);
        for t in tiles.iter().take_while(|t| t.at < end) {
            total += t.weight;
            if t.known {
                known += t.weight;
                if tail.hashes[shift + t.at] == head.hashes[t.at] {
                    hit += t.weight;
                    unique += u32::from(t.unique);
                }
            }
        }
        if hit > 0.0 {
            scores.push(Score { overlap, hit, unique, rank: hit / (known + 2.0), share: hit / total });
        }
    }
    // A clean alignment wins outright, even a short one: periodic look-alikes always miss a few.
    let clean = |s: &&Score| s.rank >= 0.6 && s.share >= 0.9;
    let best_clean = scores
        .iter()
        .filter(clean)
        .filter(|s| s.unique >= 4)
        .max_by(|a, b| a.hit.total_cmp(&b.hit));
    if let Some(best) = best_clean {
        return Some(ExactMatch { overlap: best.overlap, share: best.share, sure: true });
    }
    // Part of the view changed (video, wallpaper, sub-pixel text): accept only a clear winner.
    let best = scores.iter().max_by_key(|s| s.unique)?;
    let rivals = || scores.iter().filter(|s| s.overlap.abs_diff(best.overlap) > 8);
    let runner_up = rivals().map(|s| s.unique).max().unwrap_or(0);
    let ambiguous = rivals().filter(clean).any(|s| s.hit >= 10.0);
    let broad = best.share >= 0.25 && best.rank >= 0.4 && runner_up * 2 < best.unique;
    let narrow = best.share >= 0.05 && best.rank >= 0.85 && runner_up * 8 < best.unique;
    let sure = best.unique >= 20 && !ambiguous && (broad || narrow);
    (best.unique >= 4 && best.rank >= 0.6).then_some(ExactMatch { overlap: best.overlap, share: best.share, sure })
}

/// True when `curr` already sits somewhere inside `canvas`, i.e. the user scrolled back.
fn exact_contains(canvas: &RgbaImage, curr: &RgbaImage, x_start: u32, match_w: u32) -> bool {
    if canvas.height() < curr.height() || curr.height() < MIN_EXACT_OVERLAP || match_w == 0 {
        return false;
    }
    let page = TileMap::new(canvas, canvas.height(), x_start, match_w);
    let head = TileMap::new(curr, curr.height(), x_start, match_w);
    let tiles: Vec<(usize, u64, f32)> = head
        .hashes
        .iter()
        .enumerate()
        .filter(|(_, h)| **h != 0)
        .map(|(i, &h)| (i, h, 1.0 / head.count(i, h) as f32))
        .collect();
    let total: f32 = tiles.iter().map(|t| t.2).sum();
    total >= 10.0
        && (0..=(canvas.height() - curr.height()) as usize).any(|top| {
            let mut missed = 0.0f32;
            tiles.iter().all(|&(i, h, w)| {
                if page.hashes[top * head.cols + i] != h {
                    missed += w;
                }
                missed <= total * 0.1
            })
        })
}

/// True when the shared rows are blank on both sides, so no content can be lost at this overlap.
fn blank_overlap(canvas: &RgbaImage, curr: &RgbaImage, overlap: u32, x_start: u32, match_w: u32) -> bool {
    overlap >= 8
        && overlap <= canvas.height()
        && region_rgb_stddev(canvas, canvas.height() - overlap, canvas.height(), x_start, match_w) <= 1.0
        && region_rgb_stddev(curr, 0, overlap, x_start, match_w) <= 1.0
}

/// Drops blank page rows from a measured sticky band: `at(i)` maps the i-th row, counted from the
/// outer edge, to an image row. Blank space under a header scrolls, it only looks static.
fn without_blank_edge(img: &RgbaImage, mut band: u32, match_w: u32, at: impl Fn(u32) -> u32) -> u32 {
    while band > 0
        && region_rgb_stddev(img, at(band - 1), at(band - 1) + 1, 0, match_w) <= 1.0
        && row_rgb_mae(img, at(band - 1), img, at(band), 0, match_w) <= 1.0
    {
        band -= 1;
    }
    band
}

/// Counts leading rows that are identical between two frames, bridging one narrow dimmed band
/// (e.g. a window titlebar that dims when focus moves to the capture HUD) above a textured static band.
fn measure_static_top(prev: &RgbaImage, curr: &RgbaImage, max_trim: u32, match_w: u32) -> u32 {
    let mut same_top = 0u32;
    while same_top < max_trim && row_rgb_mae(prev, same_top, curr, same_top, 0, match_w) <= 2.5 {
        same_top += 1;
    }

    let max_gap_start = 64u32.min(max_trim / 2);
    let max_gap_len = 56u32.min(max_trim / 2);
    let min_static_band = 24u32;

    if same_top <= max_gap_start && same_top + min_static_band < max_trim {
        let mut gap_end = same_top;
        while gap_end < max_trim
            && gap_end - same_top < max_gap_len
            && row_rgb_mae(prev, gap_end, curr, gap_end, 0, match_w) > 2.5
        {
            gap_end += 1;
        }
        if gap_end > same_top && gap_end < max_trim {
            let mut band_end = gap_end;
            while band_end < max_trim
                && row_rgb_mae(prev, band_end, curr, band_end, 0, match_w) <= 2.5
            {
                band_end += 1;
            }
            let right_x = match_w / 2;
            let right_w = match_w.saturating_sub(right_x);
            if band_end - gap_end >= min_static_band
                && region_rgb_stddev(curr, gap_end, band_end, 0, match_w) > 2.5
                && (right_w == 0 || region_rgb_stddev(curr, gap_end, band_end, right_x, right_w) > 2.5)
            {
                same_top = band_end;
            }
        }
    }
    same_top
}

/// Counts trailing rows identical between two frames, bridging one narrow blinking-caret band
/// that sits just above a textured static footer.
fn measure_static_bottom(prev: &RgbaImage, curr: &RgbaImage, max_trim: u32, match_w: u32) -> u32 {
    let row_same = |offset: u32| -> bool {
        row_rgb_mae(
            prev,
            prev.height() - offset,
            curr,
            curr.height() - offset,
            0,
            match_w,
        ) <= 2.5
    };

    let mut same_bot = 0u32;
    while same_bot < max_trim && row_same(same_bot + 1) {
        same_bot += 1;
    }

    let max_footer = 48u32.min(max_trim / 2);
    let max_gap = 24u32.min(max_trim / 2);
    if same_bot <= max_footer && same_bot + 12 < max_trim {
        let mut gap_len = 0u32;
        while same_bot + gap_len < max_trim && gap_len < max_gap && !row_same(same_bot + gap_len + 1)
        {
            gap_len += 1;
        }
        if gap_len > 0 && same_bot + gap_len < max_trim {
            let band_start = same_bot + gap_len;
            let mut band_len = 0u32;
            while band_start + band_len < max_trim && row_same(band_start + band_len + 1) {
                band_len += 1;
            }
            if band_len >= 12 {
                let y0 = curr.height() - (band_start + band_len);
                let y1 = curr.height() - band_start;
                if region_rgb_stddev(curr, y0, y1, 0, match_w) > 2.5 {
                    same_bot = band_start + band_len;
                }
            }
        }
    }
    same_bot
}

#[allow(clippy::too_many_arguments)]
fn overlap_fg_mae(
    a: &RgbaImage,
    ay: u32,
    b: &RgbaImage,
    by: u32,
    rows: u32,
    x_start: u32,
    match_w: u32,
    max_mae: f32,
) -> Option<f32> {
    let a_raw = a.as_raw();
    let b_raw = b.as_raw();
    let a_stride = (a.width() as usize) * 4;
    let b_stride = (b.width() as usize) * 4;
    let x0 = x_start as usize;
    let mw = match_w as usize;
    let inlier_px_limit = (max_mae * 3.0).round() as u64;
    let mut sum = 0u64;
    let mut both_fg = 0u64;
    let mut either_fg = 0u64;
    let mut inlier_fg = 0u64;
    let mut inlier_sum = 0u64;

    for r in 0..rows as usize {
        let ao = (ay as usize + r) * a_stride;
        let bo = (by as usize + r) * b_stride;
        for c in x0..(x0 + mw) {
            let ap = ao + c * 4;
            let bp = bo + c * 4;
            let afg = a_raw[ap + 3] > 0;
            let bfg = b_raw[bp + 3] > 0;
            if afg || bfg {
                either_fg += 1;
            }
            if afg && bfg {
                both_fg += 1;
                let px_err = (a_raw[ap] as i32 - b_raw[bp] as i32).unsigned_abs() as u64
                    + (a_raw[ap + 1] as i32 - b_raw[bp + 1] as i32).unsigned_abs() as u64
                    + (a_raw[ap + 2] as i32 - b_raw[bp + 2] as i32).unsigned_abs() as u64;
                sum += px_err;
                if px_err <= inlier_px_limit {
                    inlier_fg += 1;
                    inlier_sum += px_err;
                }
            }
        }
    }

    let total = (rows as u64) * (match_w as u64);
    if both_fg == 0 || both_fg * 50 < total || both_fg * 100 < either_fg * 25 {
        return None;
    }

    let full_mae = (sum as f32) / ((both_fg * 3) as f32);
    if full_mae <= max_mae {
        return Some(full_mae);
    }

    // In masked foreground mode (fixed wallpaper stripped to alpha=0), tolerate a localized
    // animated sticker/GIF, sticky date pill, or floating button when a large share of overlapping
    // foreground pixels match tightly. Add an outlier-weighted floor so exact full matches always
    // win and higher-inlier alignments outrank slightly shifted alignments.
    let masked_mode = either_fg * 100 < total * 95;
    if masked_mode && both_fg * 100 >= either_fg * 45 && inlier_fg > 0 {
        let inlier_mae = (inlier_sum as f32) / ((inlier_fg * 3) as f32);
        let strong_inliers =
            inlier_fg * 100 >= both_fg * 55 && inlier_mae <= max_mae * 0.45;
        let tight_animated_inliers = inlier_fg * 100 >= both_fg * 42
            && inlier_fg * 25 >= total
            && inlier_mae <= 3.5;
        if strong_inliers || tight_animated_inliers {
            let outlier_frac = 1.0 - (inlier_fg as f32) / (both_fg as f32);
            return Some((inlier_mae + 0.8 + outlier_frac * 3.0).min(max_mae));
        }
    }

    Some(full_mae)
}

fn estimate_static_background(
    frames: &[RgbaImage],
    x_start: u32,
    match_w: u32,
) -> Option<Vec<[u8; 4]>> {
    if frames.len() < 3 || match_w == 0 {
        return None;
    }
    let (w, h) = frames[0].dimensions();
    if w == 0 || h == 0 || frames.iter().any(|f| f.dimensions() != (w, h)) {
        return None;
    }

    // Drop consecutive stationary frames so paused animated content cannot dominate the median.
    let mut distinct: Vec<&RgbaImage> = Vec::with_capacity(frames.len());
    distinct.push(&frames[0]);
    for f in frames.iter().skip(1) {
        let prev = distinct[distinct.len() - 1];
        let mut same_rows = 0u32;
        for y in 0..h {
            if row_rgb_mae(prev, y, f, y, 0, w) <= 2.5 {
                same_rows += 1;
            }
        }
        if (same_rows as f32) / (h as f32) < 0.60 {
            distinct.push(f);
        }
    }
    let pool: Vec<&RgbaImage> = if distinct.len() >= 3 {
        distinct
    } else {
        frames.iter().collect()
    };

    let max_samples = 15usize.min(pool.len());
    let mut sampled: Vec<&[u8]> = Vec::with_capacity(max_samples);
    for i in 0..max_samples {
        let idx = if max_samples == pool.len() {
            i
        } else {
            (i * (pool.len() - 1)) / (max_samples - 1)
        };
        sampled.push(pool[idx].as_raw());
    }

    let n_pixels = (w as usize) * (h as usize);
    let n_frames = sampled.len();
    // Require 70% consensus on short captures (< 8 frames) so repeated bubble colors cannot
    // imitate static wallpaper, and 58% strict-majority cluster consensus on long captures
    // where busy chats occupy 35-40% of frames across a column.
    let min_agree = if n_frames >= 8 {
        (n_frames * 58).div_ceil(100)
    } else {
        (n_frames * 7).div_ceil(10)
    };
    let mut median_rgba = vec![[0u8; 4]; n_pixels];
    let mut static_count = 0usize;
    let mut sum_luma = 0.0f64;
    let mut sq_luma = 0.0f64;

    let mut r_buf = [0u8; 15];
    let mut g_buf = [0u8; 15];
    let mut b_buf = [0u8; 15];

    let x0 = x_start as usize;
    let x1 = (x0 + match_w as usize).min(w as usize);

    for (p, med_slot) in median_rgba.iter_mut().enumerate() {
        let off = p * 4;
        for (s, raw) in sampled.iter().enumerate() {
            r_buf[s] = raw[off];
            g_buf[s] = raw[off + 1];
            b_buf[s] = raw[off + 2];
        }

        let mut agreed = false;
        let mut mr = r_buf[0];
        let mut mg = g_buf[0];
        let mut mb = b_buf[0];

        // Since min_agree > n_frames / 2, at most one disjoint cluster can reach strict majority.
        for i in 0..n_frames {
            let cr = r_buf[i];
            let cg = g_buf[i];
            let cb = b_buf[i];
            let mut agree = 0usize;
            let mut sr = 0u32;
            let mut sg = 0u32;
            let mut sb = 0u32;
            for j in 0..n_frames {
                if r_buf[j].abs_diff(cr) <= 12
                    && g_buf[j].abs_diff(cg) <= 12
                    && b_buf[j].abs_diff(cb) <= 12
                {
                    agree += 1;
                    sr += r_buf[j] as u32;
                    sg += g_buf[j] as u32;
                    sb += b_buf[j] as u32;
                }
            }
            if agree >= min_agree {
                agreed = true;
                mr = (sr / agree as u32) as u8;
                mg = (sg / agree as u32) as u8;
                mb = (sb / agree as u32) as u8;
                break;
            }
        }
        *med_slot = [mr, mg, mb, if agreed { 255 } else { 0 }];

        let col = p % (w as usize);
        if agreed && col >= x0 && col < x1 {
            static_count += 1;
            let lum = 0.299 * (mr as f64) + 0.587 * (mg as f64) + 0.114 * (mb as f64);
            sum_luma += lum;
            sq_luma += lum * lum;
        }
    }

    let active_pixels = (x1.saturating_sub(x0)) * (h as usize);
    if static_count == 0 || active_pixels == 0 {
        return None;
    }
    let static_fraction = (static_count as f64) / (active_pixels as f64);
    let mean = sum_luma / (static_count as f64);
    let stddev = ((sq_luma / (static_count as f64)) - mean * mean).max(0.0).sqrt();

    // Only mask when a textured/non-uniform wallpaper covers >= 25% of frames; solid backgrounds need no mask.
    if static_fraction >= 0.25 && stddev >= 4.0 {
        Some(median_rgba)
    } else {
        None
    }
}

fn mask_foreground(img: &RgbaImage, bg: &[[u8; 4]]) -> RgbaImage {
    let raw = img.as_raw();
    let mut out = vec![0u8; raw.len()];
    for (p, chunk) in raw.as_chunks::<4>().0.iter().enumerate() {
        let [br, bg_g, bb, ba] = bg[p];
        let dst = &mut out[p * 4..(p + 1) * 4];
        if ba > 0
            && chunk[0].abs_diff(br) <= 14
            && chunk[1].abs_diff(bg_g) <= 14
            && chunk[2].abs_diff(bb) <= 14
        {
            dst.copy_from_slice(&[128, 128, 128, 0]);
        } else {
            dst.copy_from_slice(&[chunk[0], chunk[1], chunk[2], 255]);
        }
    }
    RgbaImage::from_raw(img.width(), img.height(), out).unwrap_or_else(|| img.clone())
}

fn is_unscrolled_with_local_animation(
    canvas: &RgbaImage,
    curr: &RgbaImage,
    x_start: u32,
    match_w: u32,
    masked_mode: bool,
) -> bool {
    let h = curr.height();
    if canvas.height() < h || h == 0 || match_w == 0 {
        return false;
    }
    let ay_base = canvas.height() - h;
    let c_raw = canvas.as_raw();
    let k_raw = curr.as_raw();
    let c_stride = (canvas.width() as usize) * 4;
    let k_stride = (curr.width() as usize) * 4;
    let x0 = x_start as usize;
    let x1 = (x0 + match_w as usize).min(canvas.width() as usize).min(curr.width() as usize);
    if x1 <= x0 {
        return false;
    }

    let mut active_rows = 0u32;
    let mut unchanged_rows = 0u32;

    for r in 0..h {
        if masked_mode {
            let co = ((ay_base + r) as usize) * c_stride;
            let ko = (r as usize) * k_stride;
            let mut row_active = 0u64;
            let mut diff_sum = 0u64;
            for c in x0..x1 {
                let cp = co + c * 4;
                let kp = ko + c * 4;
                if c_raw[cp + 3] > 0 || k_raw[kp + 3] > 0 {
                    row_active += 1;
                    diff_sum += (c_raw[cp] as i32 - k_raw[kp] as i32).unsigned_abs() as u64;
                    diff_sum += (c_raw[cp + 1] as i32 - k_raw[kp + 1] as i32).unsigned_abs() as u64;
                    diff_sum += (c_raw[cp + 2] as i32 - k_raw[kp + 2] as i32).unsigned_abs() as u64;
                }
            }
            if row_active < 16 {
                continue;
            }
            active_rows += 1;
            if (diff_sum as f32) / ((row_active * 3) as f32) <= 4.0 {
                unchanged_rows += 1;
            }
        } else {
            if region_rgb_stddev(canvas, ay_base + r, ay_base + r + 1, x_start, match_w) <= 2.0
                && region_rgb_stddev(curr, r, r + 1, x_start, match_w) <= 2.0
            {
                continue;
            }
            active_rows += 1;
            if row_rgb_mae(canvas, ay_base + r, curr, r, x_start, match_w) <= 2.5 {
                unchanged_rows += 1;
            }
        }
    }

    active_rows >= 8 && (unchanged_rows as f32) / (active_rows as f32) >= 0.55
}

fn replace_and_append_rows(
    canvas: RgbaImage,
    overwrite: u32,
    src: &RgbaImage,
    y_start: u32,
    y_end: u32,
) -> RgbaImage {
    let trim = overwrite.min(canvas.height());
    let add_h = y_end.saturating_sub(y_start);
    if trim == 0 && add_h == 0 {
        return canvas;
    }
    let w = canvas.width();
    let kept_h = canvas.height() - trim;
    let new_h = kept_h + add_h;
    let row_bytes = (w as usize) * 4;
    let mut raw = canvas.into_raw();
    raw.truncate((kept_h as usize) * row_bytes);
    if add_h > 0 {
        let start = (y_start as usize) * row_bytes;
        let end = start + (add_h as usize) * row_bytes;
        raw.extend_from_slice(&src.as_raw()[start..end]);
    }
    RgbaImage::from_raw(w, new_h, raw)
        .unwrap_or_else(|| RgbaImage::from_pixel(w, new_h, Rgba([0, 0, 0, 255])))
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

fn to_gray_strip(
    img: &RgbaImage,
    y_start: u32,
    height: u32,
    x_start: u32,
    match_w: u32,
) -> Vec<f32> {
    let mut out = Vec::with_capacity((match_w as usize) * (height as usize));
    let raw = img.as_raw();
    let full_stride = (img.width() as usize) * 4;
    let x0 = x_start as usize;
    let mw = match_w as usize;
    for r in 0..height as usize {
        let row_off = (y_start as usize + r) * full_stride;
        for c in x0..(x0 + mw) {
            let p = row_off + c * 4;
            let g = 0.299 * (raw[p] as f32) + 0.587 * (raw[p + 1] as f32) + 0.114 * (raw[p + 2] as f32);
            out.push(g);
        }
    }
    out
}

fn row_rgb_mae(a: &RgbaImage, ay: u32, b: &RgbaImage, by: u32, x_start: u32, match_w: u32) -> f32 {
    region_rgb_mae(a, ay, b, by, 1, x_start, match_w)
}

fn region_rgb_mae(
    a: &RgbaImage,
    ay: u32,
    b: &RgbaImage,
    by: u32,
    rows: u32,
    x_start: u32,
    match_w: u32,
) -> f32 {
    let a_raw = a.as_raw();
    let b_raw = b.as_raw();
    let a_stride = (a.width() as usize) * 4;
    let b_stride = (b.width() as usize) * 4;
    let x0 = x_start as usize;
    let mw = match_w as usize;
    let mut sum = 0u64;
    let mut count = 0u64;
    for r in 0..rows as usize {
        let ao = (ay as usize + r) * a_stride;
        let bo = (by as usize + r) * b_stride;
        for c in x0..(x0 + mw) {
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

fn region_rgb_stddev(
    img: &RgbaImage,
    y_start: u32,
    y_end: u32,
    x_start: u32,
    match_w: u32,
) -> f32 {
    let raw = img.as_raw();
    let stride = (img.width() as usize) * 4;
    let x0 = x_start as usize;
    let mw = match_w as usize;
    let mut sum = 0.0f64;
    let mut sq = 0.0f64;
    let mut count = 0.0f64;
    for y in y_start..y_end {
        let ro = (y as usize) * stride;
        for c in x0..(x0 + mw) {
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
        let res = ScrollStitcher::default().stitch(std::slice::from_ref(&page)).expect("stitch");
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
        let mae = region_rgb_mae(&res.image, 0, &page, 0, page.height(), 0, page.width());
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
            let bg = if i.is_multiple_of(2) { [36, 46, 28, 255] } else { [228, 238, 210, 255] };
            let card_w = 240 + ((i * 53) % 200);
            fill_rect(&mut page, 36, y, 36 + card_w, y + 76, bg);
            let accent = if i.is_multiple_of(2) { [201, 243, 29, 255] } else { [28, 42, 6, 255] };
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

    #[test]
    fn skips_frame_with_zero_scroll_but_local_change() {
        let page = make_long_document(360, 600);
        let f1 = crop_rows(&page, 0, 280);
        let mut f1_hover = f1.clone();
        // Local UI hover change (MAE > 1.2) with zero vertical scroll
        fill_rect(&mut f1_hover, 40, 120, 180, 165, [201, 243, 29, 255]);
        let f2 = crop_rows(&page, 160, 440);
        let res = ScrollStitcher::default()
            .stitch(&[f1, f1_hover, f2])
            .expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert_eq!(res.image.height(), 440);
    }

    #[test]
    fn skips_frame_with_1px_scroll() {
        let page = make_long_document(360, 600);
        let f1 = crop_rows(&page, 0, 280);
        let f1_tiny = crop_rows(&page, 1, 281);
        let f2 = crop_rows(&page, 160, 440);
        let res = ScrollStitcher::default()
            .stitch(&[f1, f1_tiny, f2])
            .expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert_eq!(res.image.height(), 440);
    }

    #[test]
    fn backward_scroll_frame_is_not_duplicated() {
        let page = make_long_document(400, 700);
        let frames = vec![
            crop_rows(&page, 0, 260),
            crop_rows(&page, 160, 420),
            crop_rows(&page, 60, 320), // scrolled backward
            crop_rows(&page, 320, 580),
        ];
        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert_eq!(res.image.height(), 580);
    }

    #[test]
    fn upward_scroll_sequence_stitches() {
        let page = make_long_document(400, 900);
        let frames = vec![
            crop_rows(&page, 600, 900),
            crop_rows(&page, 420, 720),
            crop_rows(&page, 240, 540),
            crop_rows(&page, 0, 300),
        ];
        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert_eq!(res.image.dimensions(), page.dimensions());
    }

    #[test]
    fn sticky_header_present_only_after_first_frame() {
        let body = make_long_document(420, 900);
        let mut header = RgbaImage::from_pixel(420, 48, Rgba([30, 30, 30, 255]));
        fill_rect(&mut header, 20, 14, 180, 32, [200, 240, 30, 255]);

        let compose_with_header = |start_y: u32| -> RgbaImage {
            let vp = crop_rows(&body, start_y, start_y + 240);
            vstack_images(&[&header, &vp])
        };
        // Frame 0 has no header yet (e.g. sticky bar appears after scrolling)
        let f0 = crop_rows(&body, 0, 288);
        let frames = vec![
            f0,
            compose_with_header(140),
            compose_with_header(280),
            compose_with_header(420),
        ];
        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert!(
            res.image.height() < 760,
            "header should not duplicate across frames, h={}",
            res.image.height()
        );
    }

    #[test]
    fn chat_footer_input_bar_with_blinking_caret() {
        let body = make_long_document(420, 800);
        let mut footer_a = RgbaImage::from_pixel(420, 48, Rgba([36, 36, 36, 255]));
        fill_rect(&mut footer_a, 24, 12, 360, 34, [80, 84, 90, 255]);
        let mut footer_b = footer_a.clone();
        // Blinking caret inside input box
        fill_rect(&mut footer_b, 42, 16, 44, 30, [240, 240, 240, 255]);

        let compose = |start_y: u32, footer: &RgbaImage| -> RgbaImage {
            let vp = crop_rows(&body, start_y, start_y + 240);
            vstack_images(&[&vp, footer])
        };

        let frames = vec![
            compose(0, &footer_a),
            compose(140, &footer_b),
            compose(280, &footer_a),
            compose(420, &footer_b),
        ];
        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert!(
            (res.image.height() as i32 - 708).abs() <= 4,
            "expected footer once (~708px), got h={}",
            res.image.height()
        );
    }

    #[test]
    fn scrollbar_margin_scales_with_dpi() {
        let page = make_long_document(440, 700);
        let mut f1 = crop_rows(&page, 0, 300);
        let mut f2 = crop_rows(&page, 180, 480);
        // 34px wide scrollbar strip on right edge (150% DPI) with moving thumb
        fill_rect(&mut f1, 406, 0, 440, 300, [215, 215, 215, 255]);
        fill_rect(&mut f1, 412, 20, 434, 110, [110, 110, 110, 255]);
        fill_rect(&mut f2, 406, 0, 440, 300, [215, 215, 215, 255]);
        fill_rect(&mut f2, 412, 150, 434, 240, [110, 110, 110, 255]);

        let stitcher = ScrollStitcher::with_scale(1.5);
        assert_eq!(stitcher.scrollbar_margin, 36);
        let res = stitcher.stitch(&[f1, f2]).expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert!((res.image.height() as i32 - 480).abs() <= 2);
    }

    #[test]
    fn respects_max_output_height() {
        let page = make_long_document(360, 1100);
        let frames = vec![
            crop_rows(&page, 0, 300),
            crop_rows(&page, 200, 500),
            crop_rows(&page, 400, 700),
            crop_rows(&page, 600, 900),
            crop_rows(&page, 800, 1100),
        ];
        let stitcher = ScrollStitcher {
            max_output_height: 600,
            ..ScrollStitcher::default()
        };
        let res = stitcher.stitch(&frames).expect("stitch");
        assert!(res.reached_limit);
        assert!(res.image.height() <= 600, "h={}", res.image.height());
    }

    fn noise_wallpaper(w: u32, h: u32, seed: u64) -> RgbaImage {
        let mut img = RgbaImage::new(w, h);
        let mut s = seed;
        let mut next = || -> u64 {
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            s >> 32
        };
        for y in 0..h {
            for x in 0..w {
                let r = (30 + (next() % 61)) as u8;
                let g = (90 + (next() % 81)) as u8;
                let b = (30 + (next() % 61)) as u8;
                img.put_pixel(x, y, Rgba([r, g, b, 255]));
            }
        }
        // Bright pitch field lines at fixed positions
        fill_rect(&mut img, 0, h / 2, w, h / 2 + 3, [235, 240, 230, 255]);
        fill_rect(&mut img, w / 3, 0, w / 3 + 3, h, [235, 240, 230, 255]);
        img
    }

    fn chat_overlay_page(w: u32, h: u32) -> RgbaImage {
        let mut page = RgbaImage::from_pixel(w, h, Rgba([0, 0, 0, 0]));
        let mut s = 7u64;
        let mut next = || -> u32 {
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1);
            (s >> 32) as u32
        };
        let mut y = 16u32;
        while y + 70 < h {
            let bh = 28 + (next() % 34);
            let bw = 120 + (next() % (w / 2 - 40).max(40));
            let bx = if (next() % 2) == 0 { 16 } else { w / 2 - 10 };
            fill_rect(&mut page, bx, y, (bx + bw).min(w - 16), y + bh, [32, 36, 34, 255]);
            fill_rect(
                &mut page,
                bx + 12,
                y + 8,
                (bx + bw - 20).min(w - 24),
                y + 15,
                [230, 236, 225, 255],
            );
            if bh >= 42 {
                fill_rect(
                    &mut page,
                    bx + 12,
                    y + 22,
                    (bx + bw / 2 + 24).min(w - 24),
                    y + 28,
                    [230, 236, 225, 255],
                );
            }
            y += 38 + (next() % 47);
        }
        page
    }

    fn compose_over_wallpaper(wall: &RgbaImage, page: &RgbaImage, off_y: u32, h: u32) -> RgbaImage {
        let w = wall.width();
        let mut out = RgbaImage::new(w, h);
        for y in 0..h {
            for x in 0..w {
                let p = *page.get_pixel(x, y + off_y);
                let px = if p[3] > 0 { p } else { *wall.get_pixel(x, y) };
                out.put_pixel(x, y, px);
            }
        }
        out
    }

    #[test]
    fn stitches_chat_over_fixed_wallpaper_background() {
        let w = 420u32;
        let vp_h = 300u32;
        let wall = noise_wallpaper(w, vp_h, 99);
        let page = chat_overlay_page(w, 900);
        let frames: Vec<RgbaImage> = [0u32, 170, 340, 510, 600]
            .iter()
            .map(|&off| compose_over_wallpaper(&wall, &page, off, vp_h))
            .collect();

        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert!(
            (res.image.height() as i32 - 900).abs() <= 4,
            "h={}",
            res.image.height()
        );
    }

    #[test]
    fn skips_unscrolled_frames_with_animated_gif_region() {
        let w = 420u32;
        let vp_h = 300u32;
        let wall = noise_wallpaper(w, vp_h, 99);
        let page = chat_overlay_page(w, 900);

        let mut f0 = compose_over_wallpaper(&wall, &page, 600, vp_h);
        let mut f1 = compose_over_wallpaper(&wall, &page, 600, vp_h);
        let mut f2 = compose_over_wallpaper(&wall, &page, 600, vp_h);

        // Animated sticker/GIF region (140x95) changing dramatically across unscrolled frames
        fill_rect(&mut f0, 250, 185, 390, 280, [20, 220, 240, 255]);
        fill_rect(&mut f1, 250, 185, 390, 280, [245, 40, 40, 255]);
        fill_rect(&mut f1, 270, 200, 370, 260, [250, 250, 20, 255]);
        fill_rect(&mut f2, 250, 185, 390, 280, [220, 245, 220, 255]);
        fill_rect(&mut f2, 260, 195, 380, 270, [15, 15, 200, 255]);

        let frames = vec![
            f0,
            f1,
            f2,
            compose_over_wallpaper(&wall, &page, 510, vp_h),
            compose_over_wallpaper(&wall, &page, 340, vp_h),
            compose_over_wallpaper(&wall, &page, 170, vp_h),
            compose_over_wallpaper(&wall, &page, 0, vp_h),
        ];

        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert!(
            (res.image.height() as i32 - 900).abs() <= 4,
            "expected ~900px without duplicate screen, got h={}",
            res.image.height()
        );
    }

    #[test]
    fn overwrites_bottom_floating_button_during_overlap_stitch() {
        let w = 420u32;
        let vp_h = 300u32;
        let wall = noise_wallpaper(w, vp_h, 99);
        let page = chat_overlay_page(w, 900);

        let mut frames: Vec<RgbaImage> = [0u32, 170, 340, 510, 600]
            .iter()
            .map(|&off| compose_over_wallpaper(&wall, &page, off, vp_h))
            .collect();

        // Floating scroll-to-bottom button at bottom-right (20..60px from bottom) in frames 0..4 only
        for frame in &mut frames[..4] {
            fill_rect(frame, 350, 240, 390, 280, [255, 0, 255, 255]);
        }

        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert!(
            (res.image.height() as i32 - 900).abs() <= 4,
            "h={}",
            res.image.height()
        );

        let magenta_pixels = res
            .image
            .pixels()
            .filter(|p| p[0] > 240 && p[1] < 20 && p[2] > 240)
            .count();
        assert_eq!(
            magenta_pixels, 0,
            "floating bottom button leaked into stitched image ({magenta_pixels} pixels)"
        );
    }

    /// Frames of one page as the display shows it at `scale`, with a 60px help button 24px above the
    /// bottom edge (gone in the last frame) and, if asked, a date pill in the top 44px of every frame.
    fn frames_with_floating_button(scale: f64, step: u32, date_pill: bool) -> Vec<RgbaImage> {
        let px = |v: u32| (v as f64 * scale).round() as u32;
        let page = make_long_document(px(420), px(400 + 4 * step));
        (0..5u32)
            .map(|i| {
                let mut frame = crop_rows(&page, px(i * step), px(i * step) + px(400));
                if i < 4 {
                    fill_rect(&mut frame, px(330), px(316), px(390), px(376), [255, 0, 255, 255]);
                }
                if date_pill {
                    fill_rect(&mut frame, px(160), px(14), px(260), px(44), [0, 255, 255, 255]);
                }
                frame
            })
            .collect()
    }

    fn count_color(img: &RgbaImage, color: [u8; 4]) -> usize {
        img.pixels().filter(|p| p.0 == color).count()
    }

    #[test]
    fn removes_floating_button_at_every_display_scale() {
        for scale in [1.0, 1.25, 1.5, 2.0, 3.0] {
            let frames = frames_with_floating_button(scale, 200, false);
            let res = ScrollStitcher::with_scale(scale).stitch(&frames).expect("stitch");
            assert!(res.gaps.is_empty(), "scale {scale}: gaps={:?}", res.gaps);
            assert_eq!(res.image.height(), (1200.0 * scale) as u32, "scale {scale}");
            let left = count_color(&res.image, [255, 0, 255, 255]);
            assert_eq!(left, 0, "scale {scale}: {left} button pixels left in the image");
        }
    }

    #[test]
    fn keeps_date_pill_out_of_seams_at_every_display_scale() {
        for scale in [1.0, 1.25, 1.5, 2.0, 3.0] {
            let frames = frames_with_floating_button(scale, 320, true);
            let res = ScrollStitcher::with_scale(scale).stitch(&frames).expect("stitch");
            assert!(res.gaps.is_empty(), "scale {scale}: gaps={:?}", res.gaps);
            let one_pill = count_color(&frames[0], [0, 255, 255, 255]);
            let kept = count_color(&res.image, [0, 255, 255, 255]);
            assert_eq!(kept, one_pill, "scale {scale}: the pill was copied into a seam");
        }
    }

    #[test]
    fn stitches_browser_page_with_sticky_navbar_and_fixed_left_sidebar() {
        let w = 640u32;
        let nav_h = 44u32;
        let vp_body_h = 316u32;
        let side_w = 180u32;

        let mut navbar = RgbaImage::from_pixel(w, nav_h, Rgba([22, 24, 30, 255]));
        fill_rect(&mut navbar, 18, 12, 130, 30, [201, 243, 29, 255]);
        fill_rect(&mut navbar, 200, 14, 480, 28, [56, 62, 74, 255]);

        let mut sidebar = RgbaImage::from_pixel(side_w, vp_body_h, Rgba([28, 32, 40, 255]));
        for i in 0..8u32 {
            let y = 16 + i * 36;
            fill_rect(&mut sidebar, 16, y, 152, y + 20, [52, 60, 74, 255]);
            fill_rect(&mut sidebar, 24, y + 6, 90 + (i % 4) * 14, y + 13, [215, 222, 232, 255]);
        }

        let mut article = RgbaImage::from_pixel(w - side_w, 916, Rgba([248, 250, 252, 255]));
        let mut y = 18u32;
        let mut idx = 0u32;
        while y + 64 < 916 {
            let cw = 260 + ((idx * 47) % 150);
            fill_rect(&mut article, 24, y, 24 + cw, y + 16, [25, 32, 46, 255]);
            fill_rect(&mut article, 24, y + 24, 24 + (cw * 4 / 5), y + 36, [95, 108, 128, 255]);
            fill_rect(&mut article, 24, y + 42, 24 + ((cw / 2) + 40), y + 52, [130, 142, 160, 255]);
            y += 74 + (idx % 3) * 14;
            idx += 1;
        }

        let compose = |off: u32| -> RgbaImage {
            let mut body = RgbaImage::new(w, vp_body_h);
            for r in 0..vp_body_h {
                for x in 0..side_w {
                    body.put_pixel(x, r, *sidebar.get_pixel(x, r));
                }
                for x in side_w..w {
                    body.put_pixel(x, r, *article.get_pixel(x - side_w, off + r));
                }
            }
            vstack_images(&[&navbar, &body])
        };

        let frames: Vec<RgbaImage> = [0u32, 170, 340, 510, 600].into_iter().map(compose).collect();
        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert!(
            (res.image.height() as i32 - 960).abs() <= 4,
            "expected ~960px, got h={}",
            res.image.height()
        );
    }

    #[test]
    fn stitches_discord_dark_chat_with_sticky_header_and_input_bar() {
        let w = 540u32;
        let head_h = 46u32;
        let vp_h = 260u32;
        let foot_h = 54u32;

        let mut header = RgbaImage::from_pixel(w, head_h, Rgba([43, 45, 49, 255]));
        fill_rect(&mut header, 18, 14, 180, 30, [242, 243, 245, 255]);

        let mut footer_a = RgbaImage::from_pixel(w, foot_h, Rgba([49, 51, 56, 255]));
        fill_rect(&mut footer_a, 16, 8, w - 16, foot_h - 10, [56, 58, 64, 255]);
        let mut footer_b = footer_a.clone();
        fill_rect(&mut footer_b, 32, 14, 34, 38, [235, 237, 239, 255]);

        let mut feed = RgbaImage::from_pixel(w, 780, Rgba([49, 51, 56, 255]));
        let mut y = 16u32;
        let mut msg = 0u32;
        while y + 48 < 765 {
            let av_col = if msg.is_multiple_of(2) {
                [88, 101, 242, 255]
            } else {
                [35, 165, 90, 255]
            };
            fill_rect(&mut feed, 18, y, 50, y + 32, av_col);
            let line1_w = 140 + ((msg * 59) % 240);
            let line2_w = 100 + ((msg * 37) % 210);
            fill_rect(&mut feed, 64, y + 2, 64 + line1_w, y + 12, [219, 222, 225, 255]);
            fill_rect(&mut feed, 64, y + 20, 64 + line2_w, y + 29, [181, 186, 193, 255]);
            y += 52 + (msg % 3) * 12;
            msg += 1;
        }

        let frames: Vec<RgbaImage> = [0u32, 130, 260, 390, 520]
            .into_iter()
            .enumerate()
            .map(|(i, off)| {
                let vp = crop_rows(&feed, off, off + vp_h);
                let foot = if i.is_multiple_of(2) { &footer_a } else { &footer_b };
                vstack_images(&[&header, &vp, foot])
            })
            .collect();

        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert!(
            (res.image.height() as i32 - 880).abs() <= 4,
            "expected ~880px, got h={}",
            res.image.height()
        );
    }

    #[test]
    fn stitches_dense_code_and_table_document_without_false_skips() {
        let w = 560u32;
        let h = 900u32;
        let mut doc = RgbaImage::from_pixel(w, h, Rgba([18, 20, 26, 255]));
        let mut r = 0u32;
        let mut y = 12u32;
        while y + 18 < h {
            if r.is_multiple_of(2) {
                fill_rect(&mut doc, 12, y, w - 12, y + 18, [26, 30, 39, 255]);
            }
            let c1 = 70 + ((r * 31) % 120);
            let c2 = 90 + ((r * 53) % 150);
            fill_rect(&mut doc, 24, y + 4, 24 + c1, y + 12, [125, 211, 252, 255]);
            fill_rect(&mut doc, 230, y + 4, 230 + c2, y + 12, [201, 243, 29, 255]);
            y += 24;
            r += 1;
        }
        let frames: Vec<RgbaImage> = [0u32, 180, 360, 540, 600]
            .into_iter()
            .map(|off| crop_rows(&doc, off, off + 300))
            .collect();
        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert!((res.image.height() as i32 - 900).abs() <= 2, "h={}", res.image.height());
    }

    #[test]
    fn restitch_with_overlap_nudge_adjusts_height_deterministically() {
        let page = make_long_document(400, 600);
        let frames = vec![crop_rows(&page, 0, 300), crop_rows(&page, 180, 480)];

        let stitcher = ScrollStitcher::default();
        let base = stitcher.stitch(&frames).expect("base stitch");
        assert_eq!(base.image.height(), 480);

        let mut plus = HashMap::new();
        plus.insert(1usize, 12i32);
        let tighter = stitcher.stitch_with_overrides(&frames, &plus).expect("+12 nudge");
        assert_eq!(tighter.image.height(), 468);

        let mut minus = HashMap::new();
        minus.insert(1usize, -12i32);
        let looser = stitcher.stitch_with_overrides(&frames, &minus).expect("-12 nudge");
        assert_eq!(looser.image.height(), 492);
    }

    #[test]
    fn stitches_busy_wallpaper_chat_with_sticky_date_pill_and_animated_sticker() {
        let w = 520u32;
        let vp_h = 460u32;
        let wall = noise_wallpaper(w, vp_h, 1337);
        let mut page = RgbaImage::from_pixel(w, 1660, Rgba([0, 0, 0, 0]));
        // Realistic busy WhatsApp chat (~40% bubble occupancy across left & right columns)
        let mut y = 24u32;
        let mut idx = 0u32;
        while y + 80 < 1640 {
            let col = if idx.is_multiple_of(2) {
                [28, 34, 32, 255]
            } else {
                [18, 76, 54, 255]
            };
            let bw = 180 + ((idx * 47) % 110);
            let bx = if idx.is_multiple_of(2) { 24 } else { w - 24 - bw };
            fill_rect(&mut page, bx, y, bx + bw, y + 54, col);
            fill_rect(&mut page, bx + 14, y + 12, bx + bw - 18, y + 21, [235, 240, 230, 255]);
            fill_rect(
                &mut page,
                bx + 14,
                y + 30,
                bx + (bw / 2).max(40) + ((idx * 19) % 36),
                y + 39,
                [195, 210, 198, 255],
            );
            y += 88 + (idx % 3) * 18;
            idx += 1;
        }

        let offsets = [0u32, 120, 240, 360, 480, 600, 720, 840, 960, 1080, 1200];
        let mut frames: Vec<RgbaImage> = offsets
            .iter()
            .enumerate()
            .map(|(i, &off)| {
                let mut f = compose_over_wallpaper(&wall, &page, off, vp_h);
                // Floating sticky date pill pinned at y=12..38 that shifts/changes across frames
                let pill_w = 88 + ((i as u32 % 3) * 26);
                let px0 = (w - pill_w) / 2;
                fill_rect(&mut f, px0, 12, px0 + pill_w, 38, [34, 42, 46, 255]);
                fill_rect(&mut f, px0 + 16, 21, px0 + pill_w - 16, 29, [230, 236, 232, 255]);
                // Floating scroll-to-bottom button at bottom-right
                fill_rect(&mut f, w - 58, vp_h - 68, w - 18, vp_h - 28, [38, 44, 48, 255]);
                fill_rect(&mut f, w - 46, vp_h - 54, w - 30, vp_h - 42, [230, 236, 232, 255]);
                // Large animated sticker in page coordinates y=650..780 (changes pose every frame!)
                let st_top = 650i32 - off as i32;
                let st_bot = 780i32 - off as i32;
                if st_bot > 0 && st_top < vp_h as i32 {
                    let y0 = st_top.max(0) as u32;
                    let y1 = st_bot.min(vp_h as i32) as u32;
                    let anim_col = match i % 3 {
                        0 => [250, 250, 250, 255],
                        1 => [245, 200, 70, 255],
                        _ => [90, 215, 245, 255],
                    };
                    fill_rect(&mut f, 40, y0, 180, y1, anim_col);
                    if y1 > y0 + 30 {
                        let eye_x = 64 + ((i as u32 % 4) * 14);
                        fill_rect(&mut f, eye_x, y0 + 12, eye_x + 40, (y0 + 34).min(y1), [20, 20, 20, 255]);
                    }
                }
                f
            })
            .collect();
        // Last frame at bottom without floating scroll-to-bottom button
        let last = frames.len() - 1;
        let last_clean = compose_over_wallpaper(&wall, &page, offsets[last], vp_h);
        frames[last] = last_clean;

        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty(), "expected 0 gaps, got {:?}", res.gaps);
        assert!(
            (res.image.height() as i32 - 1660).abs() <= 6,
            "expected ~1660px, got h={}, seams={:?}",
            res.image.height(),
            res.seam_ys
        );
    }

    fn textured_band(w: u32, h: u32, base: [u8; 4], accent: [u8; 4]) -> RgbaImage {
        let mut img = RgbaImage::from_pixel(w, h, Rgba(base));
        let mut y = 4u32;
        let mut i = 0u32;
        while y + 6 < h {
            let bw = 60 + (i * 53) % w.saturating_sub(120).max(1);
            fill_rect(&mut img, 16, y, 16 + bw, y + 6, accent);
            let rx = w / 2 + 10;
            fill_rect(&mut img, rx, y + 1, rx + 40 + (i * 17) % 80, y + 5, accent);
            y += 10;
            i += 1;
        }
        img
    }

    #[test]
    fn bridges_focus_dimmed_titlebar_in_two_frame_split_pane_window() {
        let w = 640u32;
        let side_w = 200u32;
        let vp_h = 368u32;
        let header_for = |titlebar: [u8; 4]| -> RgbaImage {
            let mut hdr = RgbaImage::from_pixel(w, 72, Rgba([30, 30, 34, 255]));
            let mut y = 16u32;
            let mut i = 0u32;
            while y + 6 < 72 {
                fill_rect(&mut hdr, 20, y, 120 + (i * 41) % 200, y + 6, [120, 200, 40, 255]);
                fill_rect(&mut hdr, w / 2 + 20, y, w / 2 + 80 + (i * 29) % 120, y + 6, [90, 130, 200, 255]);
                y += 10;
                i += 1;
            }
            fill_rect(&mut hdr, 0, 6, w, 13, titlebar);
            hdr
        };
        let sidebar = textured_band(side_w, vp_h, [28, 32, 40, 255], [210, 220, 235, 255]);
        let pane = make_long_document(w - side_w, 900);
        let footer = textured_band(w, 40, [36, 38, 44, 255], [200, 205, 215, 255]);

        let compose = |off: u32, titlebar: [u8; 4]| -> RgbaImage {
            let mut body = RgbaImage::new(w, vp_h);
            for r in 0..vp_h {
                for x in 0..side_w {
                    body.put_pixel(x, r, *sidebar.get_pixel(x, r));
                }
                for x in side_w..w {
                    body.put_pixel(x, r, *pane.get_pixel(x - side_w, off + r));
                }
            }
            vstack_images(&[&header_for(titlebar), &body, &footer])
        };

        let frames = vec![compose(0, [44, 44, 48, 255]), compose(140, [34, 34, 38, 255])];
        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert!(
            (res.image.height() as i32 - 620).abs() <= 4,
            "expected ~620px without duplicated header, got h={}",
            res.image.height()
        );
    }

    #[test]
    fn bridges_full_accent_titlebar_dim_without_false_positive_on_plain_scroll() {
        let body = make_long_document(420, 900);
        let toolbar = textured_band(420, 44, [26, 28, 34, 255], [190, 200, 215, 255]);
        let bar_a = RgbaImage::from_pixel(420, 28, Rgba([48, 50, 56, 255]));
        let bar_b = RgbaImage::from_pixel(420, 28, Rgba([30, 32, 38, 255]));
        let compose = |start_y: u32, bar: &RgbaImage| -> RgbaImage {
            let vp = crop_rows(&body, start_y, start_y + 240);
            vstack_images(&[bar, &toolbar, &vp])
        };
        let res = ScrollStitcher::default()
            .stitch(&[compose(0, &bar_a), compose(140, &bar_b)])
            .expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert!(
            (res.image.height() as i32 - 452).abs() <= 4,
            "expected ~452px, got h={}",
            res.image.height()
        );

        let blank = RgbaImage::from_pixel(400, 30, Rgba([245, 245, 245, 255]));
        let page = vstack_images(&[&blank, &make_long_document(400, 900)]);
        let plain = ScrollStitcher::default()
            .stitch(&[crop_rows(&page, 0, 260), crop_rows(&page, 140, 400)])
            .expect("stitch plain");
        assert!(plain.gaps.is_empty(), "gaps={:?}", plain.gaps);
        assert!(
            (plain.image.height() as i32 - 400).abs() <= 4,
            "plain page must keep full height, got h={}",
            plain.image.height()
        );
    }

    /// Draws `value` as four 6x10 bar-coded digits, so neighbouring values share most pixels.
    fn draw_id(img: &mut RgbaImage, x: u32, y: u32, value: u32) {
        for (slot, div) in [1000u32, 100, 10, 1].into_iter().enumerate() {
            let digit = (value / div) % 10;
            let dx = x + (slot as u32) * 8;
            for bit in 0..4 {
                if (digit >> bit) & 1 == 1 {
                    fill_rect(img, dx, y + bit * 3, dx + 6, y + bit * 3 + 2, [30, 30, 30, 255]);
                }
            }
            fill_rect(img, dx, y + 12, dx + 6, y + 13, [30, 30, 30, 255]);
        }
    }

    fn make_uniform_table(rows: u32) -> RgbaImage {
        let mut page = RgbaImage::from_pixel(720, rows * 34, Rgba([255, 255, 255, 255]));
        for i in 0..rows {
            let y = i * 34;
            if i % 2 == 1 {
                fill_rect(&mut page, 0, y, 720, y + 33, [247, 247, 247, 255]);
            }
            fill_rect(&mut page, 0, y + 33, 720, y + 34, [229, 229, 229, 255]);
            draw_id(&mut page, 10, y + 10, 1000 + i);
            for x in [200u32, 400, 560] {
                fill_rect(&mut page, x, y + 12, x + 44, y + 21, [60, 60, 60, 255]);
            }
        }
        page
    }

    #[test]
    fn keeps_every_row_of_a_table_that_only_differs_in_its_ids() {
        let page = make_uniform_table(90);
        let frames: Vec<_> = [0u32, 300, 600, 900, 1200, 1500, 1800, 2100, 2400]
            .iter()
            .map(|&y| crop_rows(&page, y, y + 640))
            .collect();
        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert_eq!(res.image.height(), 3040);
        assert_eq!(res.image.as_raw(), crop_rows(&page, 0, 3040).as_raw());
    }

    #[test]
    fn stitches_page_behind_a_playing_corner_video() {
        let page = make_long_document(720, 2400);
        let frames: Vec<_> = (0..6u32)
            .map(|i| {
                let mut f = crop_rows(&page, i * 300, i * 300 + 640);
                for y in 0..160 {
                    for x in 0..280 {
                        let v = (x * 3 + y * 5 + i * 71) % 256;
                        f.put_pixel(424 + x, 464 + y, Rgba([v as u8, (255 - v) as u8, (i * 40) as u8, 255]));
                    }
                }
                f
            })
            .collect();
        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert_eq!(res.image.height(), 5 * 300 + 640);
    }

    #[test]
    fn stitches_a_long_manual_scroll_with_a_small_overlap() {
        let page = make_uniform_table(60);
        let frames = vec![
            crop_rows(&page, 0, 640),
            crop_rows(&page, 570, 1210),
            crop_rows(&page, 1140, 1780),
        ];
        let res = ScrollStitcher::default().stitch(&frames).expect("stitch");
        assert!(res.gaps.is_empty(), "gaps={:?}", res.gaps);
        assert_eq!(res.image.height(), 1780);
    }

    #[test]
    fn seams_point_at_the_original_frames_after_skipped_ones() {
        let page = make_long_document(400, 900);
        let at = |y: u32| crop_rows(&page, y, y + 300);
        // Frame 1 repeats frame 0 and frame 3 scrolls back, so neither owns a seam.
        let frames = vec![at(0), at(0), at(180), at(90), at(360)];
        let stitcher = ScrollStitcher::default();
        let base = stitcher.stitch(&frames).expect("stitch");
        assert_eq!(base.seam_frames, vec![2, 4]);
        assert_eq!(base.image.height(), 660);
        let tighter = stitcher
            .stitch_with_overrides(&frames, &HashMap::from([(4, 4)]))
            .expect("stitch");
        assert_eq!(tighter.seam_ys[0], base.seam_ys[0]);
        assert_eq!(tighter.image.height(), 656);
    }

    #[test]
    fn a_gap_can_be_tightened_by_hand() {
        let page = make_long_document(380, 900);
        let frames = vec![crop_rows(&page, 0, 260), crop_rows(&page, 460, 720)];
        let res = ScrollStitcher::default()
            .stitch_with_overrides(&frames, &HashMap::from([(1, 8)]))
            .expect("stitch");
        assert_eq!(res.gaps.len(), 1);
        assert_eq!(res.image.height(), 512);
    }
}
