from __future__ import annotations

from pathlib import Path

from PySide6.QtCore import QMarginsF, QRectF, QSizeF
from PySide6.QtGui import QPageLayout, QPageSize, QPainter, QPdfWriter

from scrollforge.document import CanvasDocument, bgr_to_qimage


def export_image(doc: CanvasDocument, path: str | Path) -> Path:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    img = doc.render_composite()
    if not img.save(str(target)):
        raise OSError(f"Failed to save image to {target}")
    return target


def export_all(doc: CanvasDocument, directory: str | Path, prefix: str = "scrollforge") -> list[Path]:
    out_dir = Path(directory)
    out_dir.mkdir(parents=True, exist_ok=True)
    saved: list[Path] = []
    stitched_path = out_dir / f"{prefix}_stitched.png"
    export_image(doc, stitched_path)
    saved.append(stitched_path)

    for idx, frame in enumerate(doc.raw_frames, start=1):
        frame_path = out_dir / f"{prefix}_frame_{idx:03d}.png"
        if not bgr_to_qimage(frame).save(str(frame_path)):
            raise OSError(f"Failed to save raw frame to {frame_path}")
        saved.append(frame_path)
    return saved


def export_pdf(doc: CanvasDocument, path: str | Path, mode: str = "continuous") -> Path:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    img = doc.render_composite()
    if img.isNull() or img.width() <= 0 or img.height() <= 0:
        raise ValueError("Cannot export empty image to PDF")

    writer = QPdfWriter(str(target))
    writer.setResolution(96)
    writer.setTitle(target.stem)

    if mode == "continuous":
        # Convert pixels at 96 DPI into millimeters for an unbroken single-page PDF.
        w_mm = max(20.0, img.width() * 25.4 / 96.0)
        h_mm = max(20.0, img.height() * 25.4 / 96.0)
        page_size = QPageSize(QSizeF(w_mm, h_mm), QPageSize.Unit.Millimeter, "Continuous")
        writer.setPageLayout(QPageLayout(page_size, QPageLayout.Orientation.Portrait, QMarginsF(0, 0, 0, 0)))

        painter = QPainter(writer)
        painter.drawImage(QRectF(0, 0, painter.device().width(), painter.device().height()), img)
        painter.end()
        return target

    if mode == "paginated":
        writer.setPageLayout(
            QPageLayout(
                QPageSize(QPageSize.PageSizeId.A4),
                QPageLayout.Orientation.Portrait,
                QMarginsF(10, 10, 10, 10),
                QPageLayout.Unit.Millimeter,
            )
        )
        painter = QPainter(writer)
        page_w = float(painter.device().width())
        page_h = float(painter.device().height())
        scale = page_w / float(img.width())
        slice_src_h = max(1, int(page_h / scale))

        y = 0
        first_page = True
        while y < img.height():
            if not first_page:
                writer.newPage()
            first_page = False
            chunk_h = min(slice_src_h, img.height() - y)
            src_rect = QRectF(0, y, img.width(), chunk_h)
            dst_rect = QRectF(0, 0, page_w, chunk_h * scale)
            painter.drawImage(dst_rect, img, src_rect)
            y += chunk_h
        painter.end()
        return target

    raise ValueError(f"Unsupported PDF export mode: {mode}")
