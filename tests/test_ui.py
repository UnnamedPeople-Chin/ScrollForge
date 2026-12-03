from pathlib import Path

import numpy as np
import pytest
from PySide6.QtCore import QPoint, Qt
from PySide6.QtGui import QGuiApplication
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

from scrollforge.app import ScrollForgeWindow
from scrollforge.document import CanvasDocument
from scrollforge.stitcher import ScrollStitcher


def _make_demo_frames() -> tuple[list[np.ndarray], np.ndarray]:
    page = np.full((900, 560, 3), 246, dtype=np.uint8)
    for i, y in enumerate(range(40, 840, 110)):
        bg = (36, 46, 28) if i % 2 == 0 else (228, 238, 210)
        card_w = 240 + ((i * 53) % 200)
        page[y : y + 76, 36 : 36 + card_w] = bg
        accent = (201, 243, 29) if i % 2 == 0 else (28, 42, 6)
        page[y + 18 : y + 32, 56 : 160 + (i * 23) % 120] = accent
        page[y + 44 : y + 56, 56 : 210 + (i * 31) % 150] = (140, 150, 130)
    frames = [page[0:360].copy(), page[220:580].copy(), page[440:800].copy(), page[540:900].copy()]
    stitched = ScrollStitcher().stitch(frames)
    return frames, stitched


def test_window_empty_state_theme_toggle_and_full_tool_clickthrough(qapp):
    win = ScrollForgeWindow(initial_theme="dark")
    win.show()
    QTest.qWait(40)

    # Empty state: tools disabled, capture/open/paste/theme active
    assert win.stage_stack.currentWidget() is win.empty_view
    assert not win.save_btn.isEnabled()
    assert not win.undo_btn.isEnabled()
    assert win.capture_btn.isEnabled()
    assert win.theme_btn.text() == "Light"

    # Toggle to Light and back to Dark
    QTest.mouseClick(win.theme_btn, Qt.MouseButton.LeftButton)
    assert win.theme_name == "light"
    assert win.theme_btn.text() == "Dark"
    QTest.mouseClick(win.theme_btn, Qt.MouseButton.LeftButton)
    assert win.theme_name == "dark"

    # Load stitched document
    frames, result = _make_demo_frames()
    doc = CanvasDocument.from_bgr(result.image, raw_frames=frames, gaps=result.gaps, seam_ys=result.seam_ys)
    win.load_document(doc, "demo_scroll.png")
    QTest.qWait(40)

    assert win.stage_stack.currentWidget() is win.scroll_area
    assert win.save_btn.isEnabled()
    assert win.review_btn.isEnabled()
    assert win.capture_btn.text() == "Recapture"

    # Click through Pen tool & draw
    QTest.mouseClick(win.tool_buttons["pen"], Qt.MouseButton.LeftButton)
    assert win.canvas.tool == "pen"
    QTest.mousePress(win.canvas, Qt.MouseButton.LeftButton, pos=QPoint(80, 90))
    QTest.mouseMove(win.canvas, pos=QPoint(180, 140))
    QTest.mouseRelease(win.canvas, Qt.MouseButton.LeftButton, pos=QPoint(180, 140))
    assert len(doc.annotations) == 1
    assert win.undo_btn.isEnabled()

    # Highlight
    QTest.mouseClick(win.tool_buttons["highlight"], Qt.MouseButton.LeftButton)
    QTest.mousePress(win.canvas, Qt.MouseButton.LeftButton, pos=QPoint(90, 210))
    QTest.mouseMove(win.canvas, pos=QPoint(250, 210))
    QTest.mouseRelease(win.canvas, Qt.MouseButton.LeftButton, pos=QPoint(250, 210))
    assert len(doc.annotations) == 2

    # Blur
    QTest.mouseClick(win.tool_buttons["blur"], Qt.MouseButton.LeftButton)
    QTest.mousePress(win.canvas, Qt.MouseButton.LeftButton, pos=QPoint(70, 280))
    QTest.mouseMove(win.canvas, pos=QPoint(210, 340))
    QTest.mouseRelease(win.canvas, Qt.MouseButton.LeftButton, pos=QPoint(210, 340))
    assert len(doc.annotations) == 3

    # Shape -> Arrow
    win._select_shape_kind("arrow")
    assert win.canvas.tool == "shapes"
    QTest.mousePress(win.canvas, Qt.MouseButton.LeftButton, pos=QPoint(260, 120))
    QTest.mouseMove(win.canvas, pos=QPoint(190, 180))
    QTest.mouseRelease(win.canvas, Qt.MouseButton.LeftButton, pos=QPoint(190, 180))
    assert len(doc.annotations) == 4

    # Text inline commit
    QTest.mouseClick(win.tool_buttons["text"], Qt.MouseButton.LeftButton)
    QTest.mouseClick(win.canvas, Qt.MouseButton.LeftButton, pos=QPoint(280, 100))
    assert win.canvas._text_editor.isVisible()
    QTest.keyClicks(win.canvas._text_editor, "Check this seam")
    QTest.keyClick(win.canvas._text_editor, Qt.Key.Key_Return)
    assert len(doc.annotations) == 5

    # Crop & Undo/Redo
    QTest.mouseClick(win.tool_buttons["crop"], Qt.MouseButton.LeftButton)
    QTest.mousePress(win.canvas, Qt.MouseButton.LeftButton, pos=QPoint(40, 40))
    QTest.mouseMove(win.canvas, pos=QPoint(320, 420))
    QTest.mouseRelease(win.canvas, Qt.MouseButton.LeftButton, pos=QPoint(320, 420))
    assert win.apply_crop_btn.isVisible()
    QTest.mouseClick(win.apply_crop_btn, Qt.MouseButton.LeftButton)
    cropped_size = doc.output_size()
    assert cropped_size[0] < 560

    QTest.mouseClick(win.undo_btn, Qt.MouseButton.LeftButton)
    assert doc.output_size() == (560, 900)
    QTest.mouseClick(win.redo_btn, Qt.MouseButton.LeftButton)
    assert doc.output_size() == cropped_size
    QTest.mouseClick(win.undo_btn, Qt.MouseButton.LeftButton)

    # Zoom controls + Seams toggle + Copy
    QTest.mouseClick(win.zoom_in_btn, Qt.MouseButton.LeftButton)
    QTest.mouseClick(win.zoom_out_btn, Qt.MouseButton.LeftButton)
    QTest.mouseClick(win.actual_btn, Qt.MouseButton.LeftButton)
    assert win.zoom_pct_lbl.text() == "100%"

    QTest.mouseClick(win.review_btn, Qt.MouseButton.LeftButton)
    assert win.canvas.show_seams is True

    QTest.mouseClick(win.copy_btn, Qt.MouseButton.LeftButton)
    clip_img = QGuiApplication.clipboard().image()
    assert not clip_img.isNull()

    win.close()


def test_capture_overlay_and_hud_instantiate_and_cancel(qapp):
    import sys
    from PySide6.QtCore import QRect
    from scrollforge.capture import (
        CaptureHudWindow,
        CaptureRegion,
        RegionSelectorOverlay,
        _exclude_window_from_capture,
        logical_rect_to_physical,
    )
    from scrollforge.theme import DARK_THEME

    overlay = RegionSelectorOverlay(DARK_THEME)
    overlay.show()
    QTest.qWait(20)
    overlay.close()

    region = logical_rect_to_physical(QRect(40, 40, 240, 240))
    assert region.physical_rect[2] >= 240
    assert region.physical_rect[3] >= 240

    hud = CaptureHudWindow(region, DARK_THEME)
    hud.start()
    if sys.platform == "win32":
        assert _exclude_window_from_capture(hud) is True
    QTest.qWait(140)
    assert len(hud.frames) >= 1
    hud.cancel_capture()
