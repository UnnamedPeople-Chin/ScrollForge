from pathlib import Path

import numpy as np
import pytest

from scrollforge.document import (
    BlurAnnotation,
    CanvasDocument,
    ShapeAnnotation,
    StrokeAnnotation,
    TextAnnotation,
)
from scrollforge.exporter import export_all, export_image, export_pdf


def _sample_bgr(w: int = 300, h: int = 500) -> np.ndarray:
    img = np.full((h, w, 3), 240, dtype=np.uint8)
    img[40:120, 30:220] = (20, 40, 200)
    img[220:320, 40:260] = (40, 140, 40)
    return img


def test_document_add_undo_redo_and_remove_annotations():
    doc = CanvasDocument.from_bgr(_sample_bgr())
    stroke = StrokeAnnotation(
        id="s1",
        kind="pen",
        points=[(10.0, 10.0), (80.0, 40.0)],
        color="#C9F31D",
        width=4.0,
    )
    rect = ShapeAnnotation(
        id="r1",
        kind="rect",
        x1=20.0,
        y1=20.0,
        x2=120.0,
        y2=100.0,
        color="#EF4444",
        width=3.0,
    )

    doc.add_annotation(stroke)
    doc.add_annotation(rect)
    assert len(doc.annotations) == 2
    assert doc.can_undo

    assert doc.undo() is True
    assert len(doc.annotations) == 1
    assert doc.can_redo

    assert doc.redo() is True
    assert len(doc.annotations) == 2

    doc.remove_annotations(["s1"])
    assert [a.id for a in doc.annotations] == ["r1"]

    assert doc.undo() is True
    assert [a.id for a in doc.annotations] == ["s1", "r1"]


def test_non_destructive_crop_and_undo():
    doc = CanvasDocument.from_bgr(_sample_bgr(300, 500))
    assert doc.output_size() == (300, 500)

    doc.apply_crop(20, 50, 160, 200)
    assert doc.output_size() == (160, 200)

    rendered = doc.render_composite()
    assert rendered.width() == 160
    assert rendered.height() == 200

    assert doc.undo() is True
    assert doc.output_size() == (300, 500)


def test_blur_annotation_modifies_region_pixels_and_undo_restores():
    bgr = np.full((200, 200, 3), 255, dtype=np.uint8)
    # High-frequency checkerboard inside blur box
    bgr[40:100, 40:100:2] = 0
    doc = CanvasDocument.from_bgr(bgr)

    before = doc.render_composite()
    before_pixel = before.pixelColor(45, 45).red()

    doc.add_annotation(BlurAnnotation(id="b1", x=40.0, y=40.0, w=60.0, h=60.0, block_size=12))
    after = doc.render_composite()
    after_pixel = after.pixelColor(45, 45).red()
    assert after_pixel != before_pixel

    doc.undo()
    restored = doc.render_composite()
    assert restored.pixelColor(45, 45).red() == before_pixel


def test_hit_test_finds_topmost_annotation_and_moves_it():
    doc = CanvasDocument.from_bgr(_sample_bgr())
    t1 = TextAnnotation(id="t1", x=60.0, y=90.0, text="Review seam", color="#111111", font_size=16)
    doc.add_annotation(t1)

    hit = doc.hit_test(75.0, 95.0)
    assert hit is not None
    assert hit.id == "t1"

    before = doc.snapshot()
    doc.translate_annotation("t1", 30.0, 20.0)
    assert doc.hit_test(105.0, 115.0) is not None
    assert doc.hit_test(62.0, 92.0) is None
    doc.push_snapshot(before)
    assert doc.undo() is True
    assert doc.hit_test(75.0, 95.0) is not None


def test_exporters_write_png_frames_and_pdf(tmp_path: Path):
    f1 = _sample_bgr(320, 300)
    f2 = _sample_bgr(320, 300)
    doc = CanvasDocument.from_bgr(_sample_bgr(320, 520), raw_frames=[f1, f2])
    doc.add_annotation(
        StrokeAnnotation(
            id="h1",
            kind="highlight",
            points=[(20.0, 50.0), (180.0, 50.0)],
            color="#FACC15",
            width=18.0,
        )
    )

    out_png = tmp_path / "capture.png"
    export_image(doc, out_png)
    assert out_png.exists() and out_png.stat().st_size > 100

    batch_dir = tmp_path / "all"
    saved = export_all(doc, batch_dir, prefix="session")
    assert len(saved) == 3
    assert all(p.exists() for p in saved)

    out_pdf_cont = tmp_path / "continuous.pdf"
    export_pdf(doc, out_pdf_cont, mode="continuous")
    assert out_pdf_cont.read_bytes().startswith(b"%PDF-")

    out_pdf_pages = tmp_path / "paginated.pdf"
    export_pdf(doc, out_pdf_pages, mode="paginated")
    assert out_pdf_pages.read_bytes().startswith(b"%PDF-")
