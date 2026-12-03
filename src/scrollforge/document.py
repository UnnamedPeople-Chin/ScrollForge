from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
import math
from typing import Union
import uuid

import numpy as np
from PySide6.QtCore import QPointF, QRect, QRectF, QSize, Qt
from PySide6.QtGui import (
    QBrush,
    QColor,
    QFont,
    QFontMetricsF,
    QImage,
    QPainter,
    QPainterPath,
    QPen,
    QPolygonF,
)

from scrollforge.stitcher import SeamGap


def new_annotation_id() -> str:
    return uuid.uuid4().hex[:10]


@dataclass
class StrokeAnnotation:
    id: str
    kind: str  # "pen" | "highlight"
    points: list[tuple[float, float]]
    color: str
    width: float


@dataclass
class ShapeAnnotation:
    id: str
    kind: str  # "rect" | "ellipse" | "arrow" | "line"
    x1: float
    y1: float
    x2: float
    y2: float
    color: str
    width: float


@dataclass
class TextAnnotation:
    id: str
    x: float
    y: float
    text: str
    color: str
    font_size: int = 16


@dataclass
class BlurAnnotation:
    id: str
    x: float
    y: float
    w: float
    h: float
    block_size: int = 12


Annotation = Union[StrokeAnnotation, ShapeAnnotation, TextAnnotation, BlurAnnotation]
DocumentSnapshot = tuple[list[Annotation], tuple[int, int, int, int] | None]


def bgr_to_qimage(bgr: np.ndarray) -> QImage:
    arr = np.ascontiguousarray(bgr[:, :, :3], dtype=np.uint8)
    h, w, _ = arr.shape
    rgb = np.ascontiguousarray(arr[:, :, ::-1])
    img = QImage(rgb.data, w, h, w * 3, QImage.Format.Format_RGB888)
    return img.copy()


def _text_rect(ann: TextAnnotation) -> QRectF:
    font = QFont("Segoe UI", ann.font_size, QFont.Weight.DemiBold)
    metrics = QFontMetricsF(font)
    lines = ann.text.splitlines() or [""]
    width = max(metrics.horizontalAdvance(line) for line in lines) + 12.0
    height = metrics.lineSpacing() * len(lines) + 8.0
    return QRectF(ann.x, ann.y, max(24.0, width), max(24.0, height))


def annotation_bounds(ann: Annotation) -> QRectF:
    if isinstance(ann, StrokeAnnotation):
        if not ann.points:
            return QRectF()
        xs = [p[0] for p in ann.points]
        ys = [p[1] for p in ann.points]
        pad = max(6.0, ann.width * 0.6)
        return QRectF(min(xs) - pad, min(ys) - pad, max(xs) - min(xs) + pad * 2, max(ys) - min(ys) + pad * 2)
    if isinstance(ann, ShapeAnnotation):
        pad = max(6.0, ann.width)
        left = min(ann.x1, ann.x2) - pad
        top = min(ann.y1, ann.y2) - pad
        return QRectF(left, top, abs(ann.x2 - ann.x1) + pad * 2, abs(ann.y2 - ann.y1) + pad * 2)
    if isinstance(ann, TextAnnotation):
        return _text_rect(ann)
    return QRectF(ann.x, ann.y, ann.w, ann.h).normalized()


def _dist_point_to_segment(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    dx, dy = bx - ax, by - ay
    len_sq = dx * dx + dy * dy
    if len_sq <= 1e-6:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / len_sq))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def hit_test_annotation(ann: Annotation, x: float, y: float, tolerance: float = 8.0) -> bool:
    if isinstance(ann, StrokeAnnotation):
        thresh = max(tolerance, ann.width * 0.6)
        if len(ann.points) == 1:
            return math.hypot(x - ann.points[0][0], y - ann.points[0][1]) <= thresh
        return any(
            _dist_point_to_segment(x, y, a[0], a[1], b[0], b[1]) <= thresh
            for a, b in zip(ann.points, ann.points[1:])
        )
    if isinstance(ann, ShapeAnnotation):
        if ann.kind in ("arrow", "line"):
            return _dist_point_to_segment(x, y, ann.x1, ann.y1, ann.x2, ann.y2) <= max(tolerance, ann.width)
        rect = QRectF(ann.x1, ann.y1, ann.x2 - ann.x1, ann.y2 - ann.y1).normalized()
        outer = rect.adjusted(-tolerance, -tolerance, tolerance, tolerance)
        inner = rect.adjusted(tolerance, tolerance, -tolerance, -tolerance)
        if not outer.contains(x, y):
            return False
        if inner.isValid() and inner.width() > 0 and inner.height() > 0 and inner.contains(x, y):
            # Allow grabbing anywhere inside small rectangles, or near edges for large ones
            return rect.width() < 48 or rect.height() < 48
        return True
    return annotation_bounds(ann).adjusted(-4, -4, 4, 4).contains(x, y)


def render_annotation(
    painter: QPainter,
    ann: Annotation,
    source_image: QImage | None = None,
) -> None:
    if isinstance(ann, BlurAnnotation):
        if source_image is None:
            return
        rect = QRectF(ann.x, ann.y, ann.w, ann.h).normalized().toAlignedRect()
        rect = rect.intersected(source_image.rect())
        if rect.width() < 2 or rect.height() < 2:
            return
        block = max(4, ann.block_size)
        small_w = max(1, rect.width() // block)
        small_h = max(1, rect.height() // block)
        patch = source_image.copy(rect)
        pixelated = patch.scaled(
            QSize(small_w, small_h),
            Qt.AspectRatioMode.IgnoreAspectRatio,
            Qt.TransformationMode.SmoothTransformation,
        ).scaled(
            rect.size(),
            Qt.AspectRatioMode.IgnoreAspectRatio,
            Qt.TransformationMode.FastTransformation,
        )
        painter.drawImage(rect.topLeft(), pixelated)
        return

    if isinstance(ann, StrokeAnnotation):
        if not ann.points:
            return
        painter.save()
        color = QColor(ann.color)
        if ann.kind == "highlight":
            color.setAlphaF(0.36)
        pen = QPen(color, ann.width, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin)
        painter.setPen(pen)
        painter.setBrush(Qt.BrushStyle.NoBrush)
        if len(ann.points) == 1:
            painter.drawPoint(QPointF(*ann.points[0]))
        else:
            path = QPainterPath(QPointF(*ann.points[0]))
            for pt in ann.points[1:]:
                path.lineTo(QPointF(*pt))
            painter.drawPath(path)
        painter.restore()
        return

    if isinstance(ann, ShapeAnnotation):
        painter.save()
        color = QColor(ann.color)
        pen = QPen(color, ann.width, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin)
        painter.setPen(pen)
        painter.setBrush(Qt.BrushStyle.NoBrush)
        rect = QRectF(ann.x1, ann.y1, ann.x2 - ann.x1, ann.y2 - ann.y1).normalized()
        if ann.kind == "rect":
            painter.drawRect(rect)
        elif ann.kind == "ellipse":
            painter.drawEllipse(rect)
        elif ann.kind == "line":
            painter.drawLine(QPointF(ann.x1, ann.y1), QPointF(ann.x2, ann.y2))
        elif ann.kind == "arrow":
            dx = ann.x2 - ann.x1
            dy = ann.y2 - ann.y1
            length = math.hypot(dx, dy)
            if length > 1.0:
                ux, uy = dx / length, dy / length
                head_len = min(length * 0.45, max(12.0, ann.width * 3.8))
                head_w = head_len * 0.55
                tip = QPointF(ann.x2, ann.y2)
                base_x = ann.x2 - ux * head_len
                base_y = ann.y2 - uy * head_len
                painter.drawLine(QPointF(ann.x1, ann.y1), QPointF(base_x, base_y))
                left = QPointF(base_x - uy * head_w, base_y + ux * head_w)
                right = QPointF(base_x + uy * head_w, base_y - ux * head_w)
                painter.setPen(Qt.PenStyle.NoPen)
                painter.setBrush(QBrush(color))
                painter.drawPolygon(QPolygonF([tip, left, right]))
        painter.restore()
        return

    if isinstance(ann, TextAnnotation):
        painter.save()
        font = QFont("Segoe UI", ann.font_size, QFont.Weight.DemiBold)
        painter.setFont(font)
        painter.setPen(QColor(ann.color))
        box = _text_rect(ann)
        painter.drawText(box.adjusted(6, 4, -6, -4), Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignTop, ann.text)
        painter.restore()


class CanvasDocument:
    """Non-destructive screenshot document with full undo/redo history."""

    def __init__(
        self,
        base_image: QImage,
        raw_frames: list[np.ndarray] | None = None,
        gaps: list[SeamGap] | None = None,
        seam_ys: list[int] | None = None,
    ) -> None:
        self.base_image = base_image.convertToFormat(QImage.Format.Format_ARGB32)
        self.raw_frames = list(raw_frames) if raw_frames is not None else []
        self.gaps = list(gaps) if gaps is not None else []
        self.seam_ys = list(seam_ys) if seam_ys is not None else []
        self.annotations: list[Annotation] = []
        self.crop_rect: tuple[int, int, int, int] | None = None
        self._undo_stack: list[DocumentSnapshot] = []
        self._redo_stack: list[DocumentSnapshot] = []

    @classmethod
    def from_bgr(
        cls,
        bgr: np.ndarray,
        raw_frames: list[np.ndarray] | None = None,
        gaps: list[SeamGap] | None = None,
        seam_ys: list[int] | None = None,
    ) -> CanvasDocument:
        return cls(
            bgr_to_qimage(bgr),
            raw_frames=raw_frames,
            gaps=gaps,
            seam_ys=seam_ys,
        )

    @property
    def can_undo(self) -> bool:
        return len(self._undo_stack) > 0

    @property
    def can_redo(self) -> bool:
        return len(self._redo_stack) > 0

    def snapshot(self) -> DocumentSnapshot:
        return (deepcopy(self.annotations), self.crop_rect)

    def push_snapshot(self, snap: DocumentSnapshot | None = None) -> None:
        self._undo_stack.append(self.snapshot() if snap is None else snap)
        self._redo_stack.clear()

    def _restore(self, snap: DocumentSnapshot) -> None:
        self.annotations = deepcopy(snap[0])
        self.crop_rect = snap[1]

    def undo(self) -> bool:
        if not self._undo_stack:
            return False
        self._redo_stack.append(self.snapshot())
        self._restore(self._undo_stack.pop())
        return True

    def redo(self) -> bool:
        if not self._redo_stack:
            return False
        self._undo_stack.append(self.snapshot())
        self._restore(self._redo_stack.pop())
        return True

    def add_annotation(self, ann: Annotation) -> None:
        self.push_snapshot()
        self.annotations.append(ann)

    def remove_annotations(self, ids: list[str]) -> bool:
        id_set = set(ids)
        if not any(a.id in id_set for a in self.annotations):
            return False
        self.push_snapshot()
        self.annotations = [a for a in self.annotations if a.id not in id_set]
        return True

    def translate_annotation(self, ann_id: str, dx: float, dy: float) -> bool:
        for ann in self.annotations:
            if ann.id != ann_id:
                continue
            if isinstance(ann, StrokeAnnotation):
                ann.points = [(px + dx, py + dy) for px, py in ann.points]
            elif isinstance(ann, ShapeAnnotation):
                ann.x1 += dx
                ann.y1 += dy
                ann.x2 += dx
                ann.y2 += dy
            elif isinstance(ann, (TextAnnotation, BlurAnnotation)):
                ann.x += dx
                ann.y += dy
            return True
        return False

    def hit_test(self, x: float, y: float) -> Annotation | None:
        for ann in reversed(self.annotations):
            if hit_test_annotation(ann, x, y):
                return ann
        return None

    def apply_crop(self, x: int, y: int, w: int, h: int) -> None:
        full_rect = QRect(0, 0, self.base_image.width(), self.base_image.height())
        if self.crop_rect is not None:
            cx, cy, cw, ch = self.crop_rect
            full_rect = QRect(cx, cy, cw, ch)
        requested = QRect(x, y, w, h).normalized().intersected(full_rect)
        if requested.width() < 8 or requested.height() < 8:
            raise ValueError("Crop region must be at least 8x8 pixels")
        self.push_snapshot()
        self.crop_rect = (requested.x(), requested.y(), requested.width(), requested.height())

    def active_rect(self) -> QRect:
        if self.crop_rect is None:
            return self.base_image.rect()
        return QRect(*self.crop_rect)

    def output_size(self) -> tuple[int, int]:
        rect = self.active_rect()
        return rect.width(), rect.height()

    def render_full_annotated(self) -> QImage:
        canvas = self.base_image.copy()
        painter = QPainter(canvas)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.TextAntialiasing, True)
        for ann in self.annotations:
            if isinstance(ann, BlurAnnotation):
                render_annotation(painter, ann, canvas)
            else:
                render_annotation(painter, ann)
        painter.end()
        return canvas

    def render_composite(self) -> QImage:
        full = self.render_full_annotated()
        if self.crop_rect is None:
            return full
        return full.copy(QRect(*self.crop_rect))
