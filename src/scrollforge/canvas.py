from __future__ import annotations

from PySide6.QtCore import QPoint, QPointF, QRectF, QSize, Qt, Signal
from PySide6.QtGui import (
    QColor,
    QFont,
    QImage,
    QKeyEvent,
    QMouseEvent,
    QPainter,
    QPen,
    QWheelEvent,
)
from PySide6.QtWidgets import QLineEdit, QScrollArea, QWidget

from scrollforge.document import (
    Annotation,
    BlurAnnotation,
    CanvasDocument,
    ShapeAnnotation,
    StrokeAnnotation,
    TextAnnotation,
    annotation_bounds,
    new_annotation_id,
    render_annotation,
)
from scrollforge.theme import ThemePalette


class WorkspaceCanvas(QWidget):
    """Interactive zoomed screenshot canvas supporting non-destructive edits and annotations."""

    document_changed = Signal()
    zoom_changed = Signal(float)
    crop_pending_changed = Signal(bool)
    selection_changed = Signal(bool)
    status_message = Signal(str)

    STAGE_PADDING = 28

    def __init__(self, theme: ThemePalette, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.theme = theme
        self.document: CanvasDocument | None = None
        self._cached_full: QImage | None = None
        self.zoom: float = 1.0
        self.tool: str = "select"
        self.shape_kind: str = "rect"
        self.stroke_color: str = "#EF4444"
        self.highlight_color: str = "#FACC15"
        self.stroke_width: float = 4.0
        self.font_size: int = 16
        self.show_seams: bool = False

        self.selected_id: str | None = None
        self._pending_crop: QRectF | None = None
        self._draft_ann: Annotation | None = None
        self._drag_origin_doc: QPointF | None = None
        self._drag_last_doc: QPointF | None = None
        self._drag_before_snap = None
        self._panning: bool = False
        self._pan_last_global: QPoint | None = None
        self._erased_in_drag: bool = False

        self._text_editor = QLineEdit(self)
        self._text_editor.hide()
        self._text_editor.setPlaceholderText("Type note and press Enter")
        self._text_editor.returnPressed.connect(self._commit_text_editor)
        self._text_doc_pos = QPointF()

        self.setFocusPolicy(Qt.FocusPolicy.StrongFocus)
        self.setMouseTracking(True)

    def set_theme(self, theme: ThemePalette) -> None:
        self.theme = theme
        self._style_text_editor()
        self.update()

    def _style_text_editor(self) -> None:
        self._text_editor.setStyleSheet(
            f"QLineEdit {{"
            f"background-color: {self.theme.surface_elevated};"
            f"color: {self.stroke_color};"
            f"border: 2px solid {self.theme.accent};"
            f"border-radius: 4px;"
            f"padding: 4px 8px;"
            f"font-family: 'Segoe UI';"
            f"font-weight: 600;"
            f"font-size: {self.font_size}px;"
            f"}}"
        )

    def set_document(self, doc: CanvasDocument | None) -> None:
        self._cancel_text_editor()
        self.document = doc
        self.selected_id = None
        self._pending_crop = None
        self._draft_ann = None
        self.crop_pending_changed.emit(False)
        self.selection_changed.emit(False)
        self.refresh_cache()
        self._update_canvas_size()

    def refresh_cache(self) -> None:
        if self.document is None:
            self._cached_full = None
        else:
            self._cached_full = self.document.render_full_annotated()
        self.update()

    def set_tool(self, tool: str) -> None:
        if self.tool == tool:
            return
        self._cancel_text_editor()
        if tool != "crop" and self._pending_crop is not None:
            self._pending_crop = None
            self.crop_pending_changed.emit(False)
        self.tool = tool
        if tool != "select":
            self.selected_id = None
            self.selection_changed.emit(False)
        self._update_cursor()
        self.update()

    def set_zoom(self, zoom: float) -> None:
        clamped = max(0.15, min(4.0, round(zoom, 3)))
        if abs(clamped - self.zoom) < 1e-4:
            return
        self.zoom = clamped
        self._update_canvas_size()
        self.zoom_changed.emit(self.zoom)
        self.update()

    def fit_to_viewport(self, viewport_size: QSize) -> None:
        if self.document is None:
            return
        doc_w, doc_h = self.document.output_size()
        avail_w = max(80, viewport_size.width() - self.STAGE_PADDING * 2)
        avail_h = max(80, viewport_size.height() - self.STAGE_PADDING * 2)
        scale_w = avail_w / max(1, doc_w)
        scale_h = avail_h / max(1, doc_h)
        # Prefer fitting full width for long vertical captures unless short image fits both axes
        target = min(1.0, scale_w) if doc_h > doc_w * 1.6 else min(1.0, scale_w, scale_h)
        self.set_zoom(max(0.15, target))

    def delete_selected(self) -> bool:
        if self.document is None or self.selected_id is None:
            return False
        removed = self.document.remove_annotations([self.selected_id])
        if removed:
            self.selected_id = None
            self.selection_changed.emit(False)
            self.refresh_cache()
            self.document_changed.emit()
        return removed

    def commit_pending_crop(self) -> bool:
        if self.document is None or self._pending_crop is None:
            return False
        rect = self._pending_crop.normalized().toAlignedRect()
        if rect.width() < 8 or rect.height() < 8:
            self.status_message.emit("Crop area too small (minimum 8x8 px).")
            return False
        try:
            self.document.apply_crop(rect.x(), rect.y(), rect.width(), rect.height())
        except ValueError as exc:
            self.status_message.emit(str(exc))
            return False
        self._pending_crop = None
        self.crop_pending_changed.emit(False)
        self.refresh_cache()
        self._update_canvas_size()
        self.document_changed.emit()
        return True

    def cancel_pending_crop(self) -> None:
        if self._pending_crop is not None:
            self._pending_crop = None
            self.crop_pending_changed.emit(False)
            self.update()

    def _update_canvas_size(self) -> None:
        if self.document is None:
            self.setMinimumSize(100, 100)
            self.resize(100, 100)
            return
        w, h = self.document.output_size()
        total_w = int(round(w * self.zoom)) + self.STAGE_PADDING * 2
        total_h = int(round(h * self.zoom)) + self.STAGE_PADDING * 2
        self.setFixedSize(total_w, total_h)

    def _update_cursor(self) -> None:
        if self._panning:
            self.setCursor(Qt.CursorShape.ClosedHandCursor)
        elif self.tool == "pan":
            self.setCursor(Qt.CursorShape.OpenHandCursor)
        elif self.tool == "select":
            self.setCursor(Qt.CursorShape.ArrowCursor)
        elif self.tool == "text":
            self.setCursor(Qt.CursorShape.IBeamCursor)
        else:
            self.setCursor(Qt.CursorShape.CrossCursor)

    def _widget_to_doc(self, pos: QPointF) -> QPointF:
        if self.document is None:
            return pos
        active = self.document.active_rect()
        x = (pos.x() - self.STAGE_PADDING) / self.zoom + active.x()
        y = (pos.y() - self.STAGE_PADDING) / self.zoom + active.y()
        return QPointF(x, y)

    def _scroll_area(self) -> QScrollArea | None:
        p = self.parentWidget()
        while p is not None:
            if isinstance(p, QScrollArea):
                return p
            p = p.parentWidget()
        return None

    def _open_text_editor(self, widget_pos: QPointF, doc_pos: QPointF) -> None:
        self._text_doc_pos = doc_pos
        self._style_text_editor()
        self._text_editor.clear()
        self._text_editor.setFixedWidth(220)
        x = max(8, min(self.width() - 228, int(widget_pos.x())))
        y = max(8, min(self.height() - 40, int(widget_pos.y())))
        self._text_editor.move(x, y)
        self._text_editor.show()
        self._text_editor.setFocus()

    def _commit_text_editor(self) -> None:
        if not self._text_editor.isVisible() or self.document is None:
            return
        txt = self._text_editor.text().strip()
        self._text_editor.hide()
        if txt:
            self.document.add_annotation(
                TextAnnotation(
                    id=new_annotation_id(),
                    x=self._text_doc_pos.x(),
                    y=self._text_doc_pos.y(),
                    text=txt,
                    color=self.stroke_color,
                    font_size=self.font_size,
                )
            )
            self.refresh_cache()
            self.document_changed.emit()

    def _cancel_text_editor(self) -> None:
        if self._text_editor.isVisible():
            self._text_editor.hide()
            self._text_editor.clear()

    def mousePressEvent(self, event: QMouseEvent) -> None:
        self.setFocus()
        if self.document is None:
            return

        if event.button() == Qt.MouseButton.MiddleButton or (
            event.button() == Qt.MouseButton.LeftButton and self.tool == "pan"
        ):
            self._panning = True
            self._pan_last_global = event.globalPosition().toPoint()
            self._update_cursor()
            return

        if event.button() != Qt.MouseButton.LeftButton:
            return

        if self._text_editor.isVisible():
            self._commit_text_editor()

        doc_pos = self._widget_to_doc(event.position())
        self._drag_origin_doc = doc_pos
        self._drag_last_doc = doc_pos

        if self.tool == "text":
            self._open_text_editor(event.position(), doc_pos)
            return

        if self.tool == "select":
            hit = self.document.hit_test(doc_pos.x(), doc_pos.y())
            self.selected_id = hit.id if hit is not None else None
            self.selection_changed.emit(self.selected_id is not None)
            if hit is not None:
                self._drag_before_snap = self.document.snapshot()
            self.update()
            return

        if self.tool == "eraser":
            self._erased_in_drag = False
            self._erase_at(doc_pos)
            return

        if self.tool == "crop":
            self._pending_crop = QRectF(doc_pos, doc_pos)
            self.crop_pending_changed.emit(True)
            self.update()
            return

        if self.tool in ("pen", "highlight"):
            width = max(16.0, self.stroke_width * 4.5) if self.tool == "highlight" else self.stroke_width
            color = self.highlight_color if self.tool == "highlight" else self.stroke_color
            self._draft_ann = StrokeAnnotation(
                id=new_annotation_id(),
                kind=self.tool,
                points=[(doc_pos.x(), doc_pos.y())],
                color=color,
                width=width,
            )
            self.update()
            return

        if self.tool == "blur":
            self._draft_ann = BlurAnnotation(
                id=new_annotation_id(),
                x=doc_pos.x(),
                y=doc_pos.y(),
                w=1.0,
                h=1.0,
            )
            self.update()
            return

        if self.tool == "shapes":
            self._draft_ann = ShapeAnnotation(
                id=new_annotation_id(),
                kind=self.shape_kind,
                x1=doc_pos.x(),
                y1=doc_pos.y(),
                x2=doc_pos.x(),
                y2=doc_pos.y(),
                color=self.stroke_color,
                width=self.stroke_width,
            )
            self.update()

    def mouseMoveEvent(self, event: QMouseEvent) -> None:
        if self._panning and self._pan_last_global is not None:
            area = self._scroll_area()
            if area is not None:
                now = event.globalPosition().toPoint()
                delta = now - self._pan_last_global
                self._pan_last_global = now
                hbar = area.horizontalScrollBar()
                vbar = area.verticalScrollBar()
                hbar.setValue(hbar.value() - delta.x())
                vbar.setValue(vbar.value() - delta.y())
            return

        if self.document is None or self._drag_origin_doc is None:
            return

        doc_pos = self._widget_to_doc(event.position())

        if self.tool == "select" and self.selected_id is not None and self._drag_last_doc is not None:
            dx = doc_pos.x() - self._drag_last_doc.x()
            dy = doc_pos.y() - self._drag_last_doc.y()
            self._drag_last_doc = doc_pos
            self.document.translate_annotation(self.selected_id, dx, dy)
            self.refresh_cache()
            return

        if self.tool == "eraser":
            self._erase_at(doc_pos)
            return

        if self.tool == "crop" and self._pending_crop is not None:
            self._pending_crop = QRectF(self._drag_origin_doc, doc_pos).normalized()
            self.update()
            return

        if isinstance(self._draft_ann, StrokeAnnotation):
            if self.tool == "highlight" and (event.modifiers() & Qt.KeyboardModifier.ShiftModifier):
                self._draft_ann.points = [
                    (self._drag_origin_doc.x(), self._drag_origin_doc.y()),
                    (doc_pos.x(), self._drag_origin_doc.y()),
                ]
            else:
                self._draft_ann.points.append((doc_pos.x(), doc_pos.y()))
            self.update()
            return

        if isinstance(self._draft_ann, BlurAnnotation):
            rect = QRectF(self._drag_origin_doc, doc_pos).normalized()
            self._draft_ann.x = rect.x()
            self._draft_ann.y = rect.y()
            self._draft_ann.w = rect.width()
            self._draft_ann.h = rect.height()
            self.update()
            return

        if isinstance(self._draft_ann, ShapeAnnotation):
            self._draft_ann.x2 = doc_pos.x()
            self._draft_ann.y2 = doc_pos.y()
            self.update()

    def mouseReleaseEvent(self, event: QMouseEvent) -> None:
        if self._panning:
            self._panning = False
            self._pan_last_global = None
            self._update_cursor()
            return

        if self.document is None:
            return

        if self.tool == "select" and self._drag_before_snap is not None and self._drag_origin_doc is not None:
            end_pos = self._widget_to_doc(event.position())
            moved = (end_pos - self._drag_origin_doc).manhattanLength() > 1.5
            if moved:
                self.document.push_snapshot(self._drag_before_snap)
                self.document_changed.emit()
            self._drag_before_snap = None

        if self.tool == "eraser" and self._erased_in_drag:
            self._erased_in_drag = False
            self.document_changed.emit()

        if self._draft_ann is not None:
            ann = self._draft_ann
            self._draft_ann = None
            valid = True
            if isinstance(ann, BlurAnnotation):
                valid = ann.w >= 6.0 and ann.h >= 6.0
            elif isinstance(ann, ShapeAnnotation):
                valid = abs(ann.x2 - ann.x1) >= 4.0 or abs(ann.y2 - ann.y1) >= 4.0
            if valid:
                self.document.add_annotation(ann)
                self.refresh_cache()
                self.document_changed.emit()
            else:
                self.update()

        self._drag_origin_doc = None
        self._drag_last_doc = None

    def mouseDoubleClickEvent(self, event: QMouseEvent) -> None:
        if self.tool == "crop" and self._pending_crop is not None:
            self.commit_pending_crop()

    def wheelEvent(self, event: QWheelEvent) -> None:
        if event.modifiers() & Qt.KeyboardModifier.ControlModifier:
            step = 0.1 if event.angleDelta().y() > 0 else -0.1
            self.set_zoom(self.zoom + step)
            event.accept()
            return
        super().wheelEvent(event)

    def keyPressEvent(self, event: QKeyEvent) -> None:
        if event.key() in (Qt.Key.Key_Return, Qt.Key.Key_Enter) and self.tool == "crop" and self._pending_crop is not None:
            self.commit_pending_crop()
            return
        if event.key() == Qt.Key.Key_Escape:
            if self._text_editor.isVisible():
                self._cancel_text_editor()
                return
            if self._pending_crop is not None:
                self.cancel_pending_crop()
                return
            if self.selected_id is not None:
                self.selected_id = None
                self.selection_changed.emit(False)
                self.update()
                return
        if event.key() in (Qt.Key.Key_Delete, Qt.Key.Key_Backspace) and self.selected_id is not None:
            self.delete_selected()
            return
        super().keyPressEvent(event)

    def _erase_at(self, doc_pos: QPointF) -> None:
        if self.document is None:
            return
        hit = self.document.hit_test(doc_pos.x(), doc_pos.y())
        if hit is not None:
            self.document.remove_annotations([hit.id])
            self._erased_in_drag = True
            self.refresh_cache()

    def paintEvent(self, event) -> None:
        painter = QPainter(self)
        painter.fillRect(self.rect(), QColor(self.theme.canvas_stage))
        painter.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)

        if self.document is None or self._cached_full is None:
            painter.end()
            return

        active = self.document.active_rect()
        dest_rect = QRectF(
            self.STAGE_PADDING,
            self.STAGE_PADDING,
            active.width() * self.zoom,
            active.height() * self.zoom,
        )

        # Crisp architectural sheet border around the captured canvas
        frame_pen = QPen(QColor(self.theme.border_strong), 1.0)
        painter.setPen(frame_pen)
        painter.drawRect(dest_rect.adjusted(-1, -1, 1, 1))

        painter.drawImage(dest_rect, self._cached_full, QRectF(active))

        # Transform into document coordinates clipped to the active crop area
        painter.save()
        painter.setClipRect(dest_rect)
        painter.translate(self.STAGE_PADDING, self.STAGE_PADDING)
        painter.scale(self.zoom, self.zoom)
        painter.translate(-active.x(), -active.y())

        if self._draft_ann is not None:
            if isinstance(self._draft_ann, BlurAnnotation):
                preview_pen = QPen(QColor(self.theme.accent), 2.0 / self.zoom, Qt.PenStyle.DashLine)
                painter.setPen(preview_pen)
                painter.setBrush(QColor(201, 243, 29, 36))
                painter.drawRect(QRectF(self._draft_ann.x, self._draft_ann.y, self._draft_ann.w, self._draft_ann.h))
            else:
                render_annotation(painter, self._draft_ann)

        if self.selected_id is not None:
            for ann in self.document.annotations:
                if ann.id == self.selected_id:
                    box = annotation_bounds(ann)
                    sel_pen = QPen(QColor(self.theme.accent), 2.0 / self.zoom, Qt.PenStyle.DashLine)
                    painter.setPen(sel_pen)
                    painter.setBrush(Qt.BrushStyle.NoBrush)
                    painter.drawRect(box)
                    break

        if self.show_seams and self.document.seam_ys:
            gap_ys = {g.y_position: g for g in self.document.gaps}
            for sy in self.document.seam_ys:
                is_gap = sy in gap_ys
                line_color = QColor("#EF4444" if is_gap else self.theme.accent)
                seam_pen = QPen(line_color, 1.5 / self.zoom, Qt.PenStyle.DashLine)
                painter.setPen(seam_pen)
                painter.drawLine(QPointF(active.left(), sy), QPointF(active.right(), sy))
                if is_gap:
                    tag_rect = QRectF(active.left() + 8, sy - 22 / self.zoom, 170 / self.zoom, 18 / self.zoom)
                    painter.fillRect(tag_rect, QColor("#DC2626"))
                    painter.setPen(QColor("#FFFFFF"))
                    painter.setFont(QFont("Cascadia Mono", max(8, int(10 / self.zoom))))
                    painter.drawText(tag_rect.adjusted(6 / self.zoom, 0, 0, 0), Qt.AlignmentFlag.AlignVCenter, "SCROLL GAP")

        if self.tool == "crop" and self._pending_crop is not None:
            crop = self._pending_crop.normalized().intersected(QRectF(active))
            dim_color = QColor(0, 0, 0, 145)
            # Four dim rectangles around crop selection
            painter.fillRect(QRectF(active.left(), active.top(), active.width(), crop.top() - active.top()), dim_color)
            painter.fillRect(QRectF(active.left(), crop.bottom(), active.width(), active.bottom() - crop.bottom() + 1), dim_color)
            painter.fillRect(QRectF(active.left(), crop.top(), crop.left() - active.left(), crop.height()), dim_color)
            painter.fillRect(QRectF(crop.right(), crop.top(), active.right() - crop.right() + 1, crop.height()), dim_color)
            painter.setPen(QPen(QColor(self.theme.accent), 2.0 / self.zoom))
            painter.setBrush(Qt.BrushStyle.NoBrush)
            painter.drawRect(crop)

        painter.restore()
        painter.end()
