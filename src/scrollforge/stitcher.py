from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np


@dataclass(frozen=True)
class SeamGap:
    frame_index: int
    y_position: int
    confidence: float


@dataclass
class StitchResult:
    image: np.ndarray
    gaps: list[SeamGap]
    used_frames: int
    seam_ys: list[int]


class ScrollStitcher:
    """Stitches vertically scrolled viewport frames into one continuous image."""

    def __init__(
        self,
        scrollbar_margin: int = 24,
        min_confidence: float = 0.78,
        max_overlap_mae: float = 12.0,
        duplicate_mae_threshold: float = 1.2,
    ) -> None:
        self.scrollbar_margin = scrollbar_margin
        self.min_confidence = min_confidence
        self.max_overlap_mae = max_overlap_mae
        self.duplicate_mae_threshold = duplicate_mae_threshold

    def stitch(self, frames: list[np.ndarray]) -> StitchResult:
        if not frames:
            raise ValueError("At least one frame is required")

        normalized = [self._normalize_frame(f) for f in frames]
        width = normalized[0].shape[1]
        for idx, frame in enumerate(normalized[1:], start=1):
            if frame.shape[1] != width:
                raise ValueError(f"Frame {idx} width {frame.shape[1]} != {width}")

        kept = self._drop_duplicate_frames(normalized)
        if len(kept) == 1:
            return StitchResult(image=kept[0].copy(), gaps=[], used_frames=1, seam_ys=[])

        top_trim, bottom_trim = self._detect_sticky_chrome(kept)
        header_band = kept[0][:top_trim].copy() if top_trim > 0 else None
        footer_band = kept[-1][-bottom_trim:].copy() if bottom_trim > 0 else None

        bodies = [self._crop_body(frame, top_trim, bottom_trim) for frame in kept]
        canvas = bodies[0].copy()
        gaps: list[SeamGap] = []
        seam_ys: list[int] = []

        for frame_idx, curr in enumerate(bodies[1:], start=1):
            overlap, score = self._find_vertical_overlap(canvas, curr)
            if overlap is not None and 0 < overlap < curr.shape[0]:
                seam_ys.append(canvas.shape[0] + top_trim)
                canvas = np.vstack([canvas, curr[overlap:]])
            else:
                seam_y = canvas.shape[0] + top_trim
                gaps.append(SeamGap(frame_index=frame_idx, y_position=seam_y, confidence=score))
                seam_ys.append(seam_y)
                canvas = np.vstack([canvas, curr])

        parts = [p for p in (header_band, canvas, footer_band) if p is not None and p.shape[0] > 0]
        final_image = np.vstack(parts) if len(parts) > 1 else parts[0]
        return StitchResult(
            image=final_image,
            gaps=gaps,
            used_frames=len(kept),
            seam_ys=seam_ys,
        )

    def _normalize_frame(self, frame: np.ndarray) -> np.ndarray:
        arr = np.asarray(frame, dtype=np.uint8)
        if arr.ndim != 3 or arr.shape[2] < 3:
            raise ValueError("Frames must be HxWx3 or HxWx4 images")
        return np.ascontiguousarray(arr[:, :, :3])

    def _match_width(self, width: int) -> int:
        if width > max(140, self.scrollbar_margin * 3):
            return width - self.scrollbar_margin
        return width

    def _drop_duplicate_frames(self, frames: list[np.ndarray]) -> list[np.ndarray]:
        match_w = self._match_width(frames[0].shape[1])
        kept = [frames[0]]
        for frame in frames[1:]:
            prev = kept[-1]
            if prev.shape[0] == frame.shape[0]:
                mae = float(
                    np.mean(
                        np.abs(
                            prev[:, :match_w].astype(np.int16)
                            - frame[:, :match_w].astype(np.int16)
                        )
                    )
                )
                if mae <= self.duplicate_mae_threshold:
                    continue
            kept.append(frame)
        return kept

    def _detect_sticky_chrome(self, frames: list[np.ndarray]) -> tuple[int, int]:
        min_h = min(f.shape[0] for f in frames)
        max_trim = int(min_h * 0.30)
        if max_trim <= 0:
            return 0, 0

        match_w = self._match_width(frames[0].shape[1])
        top_trim = max_trim
        bottom_trim = max_trim

        for prev, curr in zip(frames, frames[1:]):
            row_diff_top = np.mean(
                np.abs(prev[:max_trim, :match_w].astype(np.int16) - curr[:max_trim, :match_w].astype(np.int16)),
                axis=(1, 2),
            )
            same_top = 0
            for d in row_diff_top:
                if d <= 1.5:
                    same_top += 1
                else:
                    break
            top_trim = min(top_trim, same_top)

            prev_bot = prev[-max_trim:, :match_w].astype(np.int16)
            curr_bot = curr[-max_trim:, :match_w].astype(np.int16)
            row_diff_bot = np.mean(np.abs(prev_bot - curr_bot), axis=(1, 2))
            same_bot = 0
            for d in reversed(row_diff_bot):
                if d <= 1.5:
                    same_bot += 1
                else:
                    break
            bottom_trim = min(bottom_trim, same_bot)

        # Require real visual structure so flat background padding is not misclassified as sticky chrome.
        if top_trim > 0 and float(np.std(frames[0][:top_trim, :match_w])) <= 2.0:
            top_trim = 0
        if bottom_trim > 0 and float(np.std(frames[-1][-bottom_trim:, :match_w])) <= 2.0:
            bottom_trim = 0

        if top_trim + bottom_trim >= min_h - 32:
            return 0, 0
        return top_trim, bottom_trim

    def _crop_body(self, frame: np.ndarray, top_trim: int, bottom_trim: int) -> np.ndarray:
        end = frame.shape[0] - bottom_trim if bottom_trim > 0 else frame.shape[0]
        return frame[top_trim:end]

    def _find_vertical_overlap(self, canvas: np.ndarray, curr: np.ndarray) -> tuple[int | None, float]:
        curr_h, width = curr.shape[:2]
        match_w = self._match_width(width)
        patch_h = min(72, max(24, curr_h // 4))
        if curr_h <= patch_h + 8:
            return None, 0.0

        # Pick the highest-contrast horizontal band near the top of curr so blank bands do not degenerate.
        best_ty = 0
        best_std = -1.0
        max_ty = min(curr_h - patch_h, curr_h // 2)
        for ty in range(0, max_ty + 1, 8):
            band_std = float(np.std(curr[ty : ty + patch_h, :match_w]))
            if band_std > best_std:
                best_std = band_std
                best_ty = ty
            if band_std >= 12.0:
                break

        if best_std < 1.5:
            return None, 0.0

        search_h = min(canvas.shape[0], int(curr_h * 1.35))
        if search_h <= patch_h:
            return None, 0.0

        search_region = canvas[-search_h:, :match_w]
        patch = curr[best_ty : best_ty + patch_h, :match_w]

        search_gray = cv2.cvtColor(search_region, cv2.COLOR_BGR2GRAY)
        patch_gray = cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY)
        res = cv2.matchTemplate(search_gray, patch_gray, cv2.TM_CCOEFF_NORMED)

        # Restrict candidates to valid forward-scroll offsets (8 <= overlap <= curr_h - 2).
        res_col = res[:, 0].copy()
        valid_mask = np.zeros_like(res_col, dtype=bool)
        for match_y in range(len(res_col)):
            canvas_start_y = (canvas.shape[0] - search_h) + match_y - best_ty
            overlap = canvas.shape[0] - canvas_start_y
            if 8 <= overlap <= curr_h - 2 and canvas_start_y >= 0:
                valid_mask[match_y] = True

        if not np.any(valid_mask):
            return None, 0.0

        res_masked = np.where(valid_mask, res_col, -1.0)
        best_score = float(np.max(res_masked))
        if best_score < self.min_confidence:
            return None, best_score

        # Evaluate top candidate offsets by full overlap MAE to handle repeating UI rows safely.
        order = np.argsort(res_masked)[::-1]
        best_overlap: int | None = None
        best_mae = float("inf")
        checked: list[int] = []
        for match_y in order:
            score = float(res_masked[match_y])
            if score < self.min_confidence:
                break
            if any(abs(int(match_y) - prev_y) < 4 for prev_y in checked):
                continue
            checked.append(int(match_y))

            canvas_start_y = (canvas.shape[0] - search_h) + int(match_y) - best_ty
            overlap = canvas.shape[0] - canvas_start_y
            overlap_canvas = canvas[canvas_start_y:, :match_w].astype(np.int16)
            overlap_curr = curr[:overlap, :match_w].astype(np.int16)
            mae = float(np.mean(np.abs(overlap_canvas - overlap_curr)))
            if mae <= self.max_overlap_mae and (
                mae + 0.5 < best_mae
                or (abs(mae - best_mae) <= 0.5 and (best_overlap is None or overlap > best_overlap))
            ):
                best_mae = mae
                best_overlap = overlap
            if len(checked) >= 6:
                break

        return best_overlap, best_score
