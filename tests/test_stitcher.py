import numpy as np
import pytest

from scrollforge.stitcher import ScrollStitcher, StitchResult


def _make_long_document(width: int = 400, height: int = 1200) -> np.ndarray:
    """Create a deterministic BGR test page with distinct horizontal bands and text-like stripes."""
    rng = np.random.default_rng(42)
    canvas = np.full((height, width, 3), 245, dtype=np.uint8)
    for y in range(20, height - 20, 36):
        color = tuple(int(c) for c in rng.integers(30, 170, size=3))
        line_w = int(rng.integers(120, width - 60))
        canvas[y : y + 14, 24 : 24 + line_w] = color
        # Small unique marker pattern on the left so every row region is distinct
        marker_x = 8 + ((y // 36) % 3) * 4
        canvas[y + 2 : y + 10, marker_x : marker_x + 4] = (20, 20, 20)
    return canvas


def test_single_frame_returns_exact_copy():
    page = _make_long_document(320, 260)
    stitcher = ScrollStitcher()

    result = stitcher.stitch([page])

    assert isinstance(result, StitchResult)
    assert result.image.shape == page.shape
    assert np.array_equal(result.image, page)
    assert result.gaps == []
    assert result.used_frames == 1


def test_empty_frames_raises_value_error():
    stitcher = ScrollStitcher()
    with pytest.raises(ValueError, match="At least one frame"):
        stitcher.stitch([])


def test_stitches_overlapping_scroll_frames_accurately():
    page = _make_long_document(400, 900)
    frame_h = 300
    # Scroll by 180px each step (120px overlap)
    frames = [
        page[0:300].copy(),
        page[180:480].copy(),
        page[360:660].copy(),
        page[540:840].copy(),
        page[600:900].copy(),
    ]

    result = ScrollStitcher().stitch(frames)

    assert result.gaps == []
    assert result.image.shape == page.shape
    mean_diff = float(np.mean(np.abs(result.image.astype(np.int16) - page.astype(np.int16))))
    assert mean_diff < 1.0


def test_ignores_static_right_scrollbar_during_matching():
    page = _make_long_document(400, 700)
    f1 = page[0:300].copy()
    f2 = page[180:480].copy()
    # Paint an identical static scrollbar on the right 18px of both frames
    for frame in (f1, f2):
        frame[:, -18:] = (220, 220, 220)
        frame[40:120, -14:-4] = (120, 120, 120)

    result = ScrollStitcher().stitch([f1, f2])

    assert result.gaps == []
    assert abs(result.image.shape[0] - 480) <= 2


def test_handles_sticky_top_header_and_bottom_bar_without_duplication():
    body = _make_long_document(420, 800)
    header = np.full((50, 420, 3), 30, dtype=np.uint8)
    header[15:32, 20:160] = (200, 240, 30)
    footer = np.full((48, 420, 3), 42, dtype=np.uint8)
    footer[12:34, 24:360] = (90, 95, 100)

    def compose(start_y: int) -> np.ndarray:
        viewport = body[start_y : start_y + 240].copy()
        return np.vstack([header, viewport, footer])

    frames = [compose(0), compose(140), compose(280)]
    result = ScrollStitcher().stitch(frames)

    assert result.gaps == []
    # Expected total: 50 header + (240 + 140 + 140) scrollable body + 48 footer = 618
    assert abs(result.image.shape[0] - 618) <= 3


def test_skips_duplicate_unscrolled_frame():
    page = _make_long_document(360, 600)
    f1 = page[0:280].copy()
    f1_dup = page[0:280].copy()
    f2 = page[160:440].copy()

    result = ScrollStitcher().stitch([f1, f1_dup, f2])

    assert result.used_frames == 2
    assert result.gaps == []
    assert result.image.shape[0] == 440


def test_detects_scroll_gap_when_frames_do_not_overlap():
    page = _make_long_document(380, 900)
    f1 = page[0:260].copy()
    # Jump completely past f1 with zero shared region
    f2 = page[460:720].copy()

    result = ScrollStitcher().stitch([f1, f2])

    assert len(result.gaps) == 1
    assert result.gaps[0].frame_index == 1
    assert result.image.shape[0] == 520


def test_handles_repeating_list_patterns_cleanly():
    page = np.full((900, 560, 3), 246, dtype=np.uint8)
    for i, y in enumerate(range(40, 840, 110)):
        bg = (36, 46, 28) if i % 2 == 0 else (228, 238, 210)
        card_w = 240 + ((i * 53) % 200)
        page[y : y + 76, 36 : 36 + card_w] = bg
        page[y + 18 : y + 32, 56 : 160 + (i * 23) % 120] = (201, 243, 29) if i % 2 == 0 else (28, 42, 6)
    frames = [page[0:360].copy(), page[220:580].copy(), page[440:800].copy(), page[540:900].copy()]

    result = ScrollStitcher().stitch(frames)

    assert result.gaps == []
    assert result.image.shape == page.shape

