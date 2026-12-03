from __future__ import annotations

import ctypes
from dataclasses import dataclass
import sys

import mss
import numpy as np
from PySide6.QtCore import QPoint, QRect, Qt, QTimer, Signal
from PySide6.QtGui import QColor, QFont, QGuiApplication, QImage, QKeyEvent, QMouseEvent, QPainter, QPen, QPixmap
from PySide6.QtWidgets import (
    QHBoxLayout,
    QLabel,
    QPushButton,
    QWidget,
)

from scrollforge.stitcher import ScrollStitcher, StitchResult
from scrollforge.theme import ThemePalette


@dataclass(frozen=True)
class CaptureRegion:
    logical_rect: QRect
    physical_rect: tuple[int, int, int, int]  # left, top, width, height


def logical_rect_to_physical(logical_rect: QRect) -> CaptureRegion:
    screen = QGuiApplication.screenAt(logical_rect.center()) or QGuiApplication.primaryScreen()
    dpr = float(screen.devicePixelRatio()) if screen is not None else 1.0
    s_geo = screen.geometry() if screen is not None else QRect(0, 0, 1920, 1080)

    with mss.MSS() as sct:
        monitors = sct.monitors[1:] or [sct.monitors[0]]
        target_mon = monitors[0]
        target_w = int(round(s_geo.width() * dpr))
        target_h = int(round(s_geo.height() * dpr))
        for mon in monitors:
            if abs(mon["width"] - target_w) <= 4 and abs(mon["height"] - target_h) <= 4:
                target_mon = mon
                break

        rel_x = logical_rect.x() - s_geo.x()
        rel_y = logical_rect.y() - s_geo.y()
        phys_left = int(round(target_mon["left"] + rel_x * dpr))
        phys_top = int(round(target_mon["top"] + rel_y * dpr))
        phys_w = max(8, int(round(logical_rect.width() * dpr)))
        phys_h = max(8, int(round(logical_rect.height() * dpr)))

    return CaptureRegion(
        logical_rect=logical_rect,
        physical_rect=(phys_left, phys_top, phys_w, phys_h),
    )


def qimage_to_bgr(img: QImage) -> np.ndarray:
    rgb = img.convertToFormat(QImage.Format.Format_RGB888)
    w, h, bpl = rgb.width(), rgb.height(), rgb.bytesPerLine()
    buf = memoryview(rgb.constBits())
    arr = np.frombuffer(buf, dtype=np.uint8).reshape((h, bpl))
    pixels = arr[:, : w * 3].reshape((h, w, 3))
    return np.ascontiguousarray(pixels[:, :, ::-1])


def grab_region_bgr(region: CaptureRegion, sct: mss.MSS | None = None) -> np.ndarray:
    left, top, width, height = region.physical_rect
    box = {"left": left, "top": top, "width": width, "height": height}
    try:
        if sct is not None:
            shot = sct.grab(box)
        else:
            with mss.MSS() as client:
                shot = client.grab(box)
        arr = np.asarray(shot, dtype=np.uint8)
        return np.ascontiguousarray(arr[:, :, :3])
    except Exception:
        # Fall back to Qt screen capture when Windows BitBlt with CAPTUREBLT denies access.
        lr = region.logical_rect
        screen = QGuiApplication.screenAt(lr.center()) or QGuiApplication.primaryScreen()
        if screen is None:
            raise RuntimeError("No screen available for capture")
        geo = screen.geometry()
        pm = screen.grabWindow(0, lr.x() - geo.x(), lr.y() - geo.y(), lr.width(), lr.height())
        if pm.isNull():
            raise RuntimeError("Screen capture returned an empty frame")
        return qimage_to_bgr(pm.toImage())


def _send_mouse_wheel_at(phys_x: int, phys_y: int, delta: int = -360) -> None:
    if sys.platform != "win32":
        return
    user32 = ctypes.windll.user32
    user32.SetCursorPos(int(phys_x), int(phys_y))
    # MOUSEEVENTF_WHEEL = 0x0800
    user32.mouse_event(0x0800, 0, 0, ctypes.c_int(delta).value, 0)


def _exclude_window_from_capture(widget: QWidget) -> bool:
    if sys.platform != "win32":
        return False
    try:
        hwnd = int(widget.winId())
        # WDA_EXCLUDEFROMCAPTURE = 0x00000011 (Windows 10 2004+ / Windows 11)
        return bool(ctypes.windll.user32.SetWindowDisplayAffinity(hwnd, 0x00000011))
    except Exception:
        return False


class RegionSelectorOverlay(QWidget):
    """Full-screen translucent overlay for selecting the scrolling capture bounds."""

    region_selected = Signal(object)  # CaptureRegion
    cancelled = Signal()

    def __init__(self, theme: ThemePalette) -> None:
        super().__init__(
            None,
            Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
            | Qt.WindowType.Tool,
        )
        self.theme = theme
        self.setAttribute(Qt.WidgetAttribute.WA_DeleteOnClose, True)
        self.setCursor(Qt.CursorShape.CrossCursor)
        self.setMouseTracking(True)

        screen = QGuiApplication.primaryScreen()
        self._virtual_geo = screen.virtualGeometry() if screen is not None else QRect(0, 0, 1920, 1080)
        self._backdrop = self._capture_backdrop()
        self._origin: QPoint | None = None
        self._current: QPoint | None = None
        self.setGeometry(self._virtual_geo)

    def _capture_backdrop(self) -> QPixmap:
        screen = QGuiApplication.primaryScreen()
        if screen is not None:
            return screen.grabWindow(
                0,
                self._virtual_geo.x(),
                self._virtual_geo.y(),
                self._virtual_geo.width(),
                self._virtual_geo.height(),
            )
        return QPixmap()

    def _selection_rect(self) -> QRect:
        if self._origin is None or self._current is None:
            return QRect()
        return QRect(self._origin, self._current).normalized()

    def mousePressEvent(self, event: QMouseEvent) -> None:
        if event.button() == Qt.MouseButton.RightButton:
            self.cancelled.emit()
            self.close()
            return
        if event.button() == Qt.MouseButton.LeftButton:
            self._origin = event.position().toPoint()
            self._current = self._origin
            self.update()

    def mouseMoveEvent(self, event: QMouseEvent) -> None:
        if self._origin is not None:
            self._current = event.position().toPoint()
            self.update()

    def mouseReleaseEvent(self, event: QMouseEvent) -> None:
        if event.button() != Qt.MouseButton.LeftButton or self._origin is None:
            return
        rect = self._selection_rect()
        self._origin = None
        self._current = None
        if rect.width() < 24 or rect.height() < 24:
            self.update()
            return
        global_rect = QRect(
            self._virtual_geo.x() + rect.x(),
            self._virtual_geo.y() + rect.y(),
            rect.width(),
            rect.height(),
        )
        region = logical_rect_to_physical(global_rect)
        self.region_selected.emit(region)
        self.close()

    def keyPressEvent(self, event: QKeyEvent) -> None:
        if event.key() == Qt.Key.Key_Escape:
            self.cancelled.emit()
            self.close()

    def paintEvent(self, event) -> None:
        p = QPainter(self)
        if not self._backdrop.isNull():
            p.drawPixmap(self.rect(), self._backdrop)

        sel = self._selection_rect()
        dim = QColor(11, 11, 11, 140)
        if sel.isEmpty():
            p.fillRect(self.rect(), dim)
        else:
            p.fillRect(QRect(0, 0, self.width(), sel.top()), dim)
            p.fillRect(QRect(0, sel.bottom() + 1, self.width(), self.height() - sel.bottom() - 1), dim)
            p.fillRect(QRect(0, sel.top(), sel.left(), sel.height()), dim)
            p.fillRect(QRect(sel.right() + 1, sel.top(), self.width() - sel.right() - 1, sel.height()), dim)

            p.setPen(QPen(QColor("#C9F31D"), 2))
            p.drawRect(sel.adjusted(0, 0, -1, -1))

            badge_text = f"{sel.width()} x {sel.height()} px"
            p.setFont(QFont("Cascadia Mono", 10, QFont.Weight.Bold))
            metrics = p.fontMetrics()
            tw = metrics.horizontalAdvance(badge_text) + 16
            th = 24
            bx = max(8, min(self.width() - tw - 8, sel.left()))
            by = sel.top() - th - 6 if sel.top() > th + 12 else sel.bottom() + 6
            badge = QRect(bx, by, tw, th)
            p.fillRect(badge, QColor("#0B0B0B"))
            p.setPen(QColor("#C9F31D"))
            p.drawRect(badge)
            p.drawText(badge, Qt.AlignmentFlag.AlignCenter, badge_text)

        # Crisp instruction pill at top center
        hint = "Drag to select region  ·  Esc or Right-Click to cancel"
        p.setFont(QFont("Segoe UI", 11, QFont.Weight.DemiBold))
        hm = p.fontMetrics()
        hw = hm.horizontalAdvance(hint) + 28
        h_rect = QRect((self.width() - hw) // 2, 18, hw, 34)
        p.fillRect(h_rect, QColor("#0B0B0B"))
        p.setPen(QColor("#C9F31D"))
        p.drawRect(h_rect)
        p.setPen(QColor("#F6FFD9"))
        p.drawText(h_rect, Qt.AlignmentFlag.AlignCenter, hint)
        p.end()


class RegionBorderOverlay(QWidget):
    """Click-through frame positioned outside the capture bounds so it never contaminates frames."""

    BORDER = 3

    def __init__(self, logical_rect: QRect) -> None:
        super().__init__(
            None,
            Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
            | Qt.WindowType.Tool
            | Qt.WindowType.WindowTransparentForInput,
        )
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating, True)
        outer = logical_rect.adjusted(-self.BORDER, -self.BORDER, self.BORDER, self.BORDER)
        self.setGeometry(outer)

    def paintEvent(self, event) -> None:
        p = QPainter(self)
        p.setPen(QPen(QColor("#C9F31D"), self.BORDER))
        p.setBrush(Qt.BrushStyle.NoBrush)
        half = self.BORDER // 2
        p.drawRect(self.rect().adjusted(half, half, -half - 1, -half - 1))
        p.end()


class CaptureHudWindow(QWidget):
    """Floating control bar during self-paced or auto scrolling capture."""

    finished = Signal(object, list)  # StitchResult, raw_frames
    cancelled = Signal()
    failed = Signal(str)

    def __init__(self, region: CaptureRegion, theme: ThemePalette) -> None:
        super().__init__(
            None,
            Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
            | Qt.WindowType.Tool,
        )
        self.region = region
        self.theme = theme
        self.setAttribute(Qt.WidgetAttribute.WA_DeleteOnClose, True)
        self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating, True)

        self.border_overlay = RegionBorderOverlay(region.logical_rect)
        self._sct: mss.MSS | None = mss.MSS()
        self.frames: list[np.ndarray] = []
        self._last_grab: np.ndarray | None = None
        self._last_change_ms: int = 0
        self._pending_dirty: bool = False
        self._auto_scrolling: bool = False
        self._auto_idle_ticks: int = 0
        self._tick_counter: int = 0

        self._build_ui()
        self._position_hud()

        self._poll_timer = QTimer(self)
        self._poll_timer.setInterval(120)
        self._poll_timer.timeout.connect(self._on_poll_tick)

        self._auto_timer = QTimer(self)
        self._auto_timer.setInterval(340)
        self._auto_timer.timeout.connect(self._on_auto_tick)

    def _build_ui(self) -> None:
        layout = QHBoxLayout(self)
        layout.setContentsMargins(10, 8, 10, 8)
        layout.setSpacing(8)

        self.mode_btn = QPushButton("Auto Scroll: OFF")
        self.mode_btn.setCheckable(True)
        self.mode_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.mode_btn.setToolTip("Toggle automated mouse-wheel scrolling")
        self.mode_btn.clicked.connect(self._toggle_auto_scroll)
        layout.addWidget(self.mode_btn)

        self.snap_btn = QPushButton("Snap")
        self.snap_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.snap_btn.setToolTip("Capture current viewport manually (Space)")
        self.snap_btn.clicked.connect(self._manual_snap)
        layout.addWidget(self.snap_btn)

        self.metrics_lbl = QLabel("Frames: 0")
        self.metrics_lbl.setFont(QFont("Cascadia Mono", 10))
        layout.addWidget(self.metrics_lbl)

        self.finish_btn = QPushButton("Finish & Stitch")
        self.finish_btn.setObjectName("FinishHudBtn")
        self.finish_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.finish_btn.clicked.connect(self.finish_capture)
        layout.addWidget(self.finish_btn)

        self.cancel_btn = QPushButton("Cancel")
        self.cancel_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.cancel_btn.clicked.connect(self.cancel_capture)
        layout.addWidget(self.cancel_btn)

        self.setStyleSheet(
            """
            CaptureHudWindow {
                background-color: #141810;
                border: 1px solid #C9F31D;
                border-radius: 8px;
            }
            QLabel {
                color: #F6FFD9;
                padding: 0 6px;
            }
            QPushButton {
                background-color: #1B2114;
                color: #F6FFD9;
                border: 1px solid #2E3820;
                border-radius: 6px;
                padding: 6px 10px;
                font-size: 11px;
                font-weight: 600;
            }
            QPushButton:hover {
                background-color: #26311A;
                border-color: #6E8A16;
            }
            QPushButton:checked {
                background-color: #1C2A06;
                color: #C9F31D;
                border-color: #C9F31D;
            }
            QPushButton#FinishHudBtn {
                background-color: #C9F31D;
                color: #0B0B0B;
                border: 1px solid #4B5B34;
                font-weight: 700;
            }
            QPushButton#FinishHudBtn:hover {
                background-color: #D6FA4A;
            }
            """
        )

    def _position_hud(self) -> None:
        self.adjustSize()
        screen = QGuiApplication.screenAt(self.region.logical_rect.center()) or QGuiApplication.primaryScreen()
        avail = screen.availableGeometry() if screen is not None else QRect(0, 0, 1920, 1080)
        r = self.region.logical_rect
        x_clamped = max(avail.left() + 8, min(avail.right() - self.width() - 8, r.left()))
        y_clamped = max(avail.top() + 8, min(avail.bottom() - self.height() - 8, r.bottom() - self.height()))

        below_y = r.bottom() + 10
        above_y = r.top() - self.height() - 10
        right_x = r.right() + 10
        left_x = r.left() - self.width() - 10

        if below_y + self.height() <= avail.bottom():
            x, y = x_clamped, below_y
        elif above_y >= avail.top():
            x, y = x_clamped, above_y
        elif right_x + self.width() <= avail.right():
            x, y = right_x, y_clamped
        elif left_x >= avail.left():
            x, y = left_x, y_clamped
        else:
            x, y = x_clamped, avail.bottom() - self.height() - 12
        self.move(x, y)

    def start(self) -> None:
        self.border_overlay.show()
        self.show()
        _exclude_window_from_capture(self.border_overlay)
        _exclude_window_from_capture(self)
        # Capture initial frame after overlay settles
        QTimer.singleShot(80, self._capture_initial)

    def _capture_initial(self) -> None:
        try:
            frame = grab_region_bgr(self.region, self._sct)
        except Exception as exc:
            self._cleanup()
            self.close()
            self.failed.emit(f"Capture failed: {exc}")
            return
        self.frames = [frame]
        self._last_grab = frame
        self._update_metrics()
        self._poll_timer.start()

    def _frame_diff(self, a: np.ndarray, b: np.ndarray) -> float:
        if a.shape != b.shape:
            return 999.0
        step = 4
        return float(
            np.mean(
                np.abs(
                    a[::step, ::step].astype(np.int16) - b[::step, ::step].astype(np.int16)
                )
            )
        )

    def _on_poll_tick(self) -> None:
        self._tick_counter += 1
        try:
            curr = grab_region_bgr(self.region, self._sct)
        except Exception:
            return
        if self._last_grab is None:
            self._last_grab = curr
            return

        diff_live = self._frame_diff(curr, self._last_grab)
        if diff_live > 1.8:
            self._pending_dirty = True
            self._last_grab = curr
            self._last_change_ms = self._tick_counter
            return

        # Frame settled after scrolling
        if self._pending_dirty and (self._tick_counter - self._last_change_ms) >= 1:
            self._pending_dirty = False
            if not self.frames or self._frame_diff(curr, self.frames[-1]) > 1.8:
                self.frames.append(curr)
                self._auto_idle_ticks = 0
                self._update_metrics()

    def _toggle_auto_scroll(self, checked: bool) -> None:
        self._auto_scrolling = checked
        self.mode_btn.setText("Auto Scroll: ON" if checked else "Auto Scroll: OFF")
        if checked:
            self._auto_idle_ticks = 0
            self._auto_timer.start()
        else:
            self._auto_timer.stop()

    def _on_auto_tick(self) -> None:
        if not self._auto_scrolling:
            return
        left, top, w, h = self.region.physical_rect
        _send_mouse_wheel_at(left + w // 2, top + h // 2, delta=-360)
        self._auto_idle_ticks += 1
        if self._auto_idle_ticks >= 5:
            # No new frames appended after 5 scroll attempts -> reached end
            self.mode_btn.setChecked(False)
            self._toggle_auto_scroll(False)
            self.metrics_lbl.setText(f"Frames: {len(self.frames)} (bottom)")

    def _manual_snap(self) -> None:
        try:
            curr = grab_region_bgr(self.region, self._sct)
        except Exception:
            return
        if not self.frames or self._frame_diff(curr, self.frames[-1]) > 1.0:
            self.frames.append(curr)
            self._update_metrics()

    def _update_metrics(self) -> None:
        h = self.frames[0].shape[0] if self.frames else 0
        w = self.frames[0].shape[1] if self.frames else 0
        self.metrics_lbl.setText(f"Frames: {len(self.frames)} · {w}x{h}")

    def _cleanup(self) -> None:
        self._poll_timer.stop()
        self._auto_timer.stop()
        self.border_overlay.close()
        if self._sct is not None:
            self._sct.close()
            self._sct = None

    def finish_capture(self) -> None:
        if not self.frames:
            try:
                self.frames.append(grab_region_bgr(self.region, self._sct))
            except Exception as exc:
                self._cleanup()
                self.close()
                self.failed.emit(f"Capture failed: {exc}")
                return
        self._cleanup()
        result: StitchResult = ScrollStitcher().stitch(self.frames)
        raw = list(self.frames)
        self.close()
        self.finished.emit(result, raw)

    def cancel_capture(self) -> None:
        self._cleanup()
        self.close()
        self.cancelled.emit()

    def keyPressEvent(self, event: QKeyEvent) -> None:
        if event.key() in (Qt.Key.Key_Return, Qt.Key.Key_Enter):
            self.finish_capture()
        elif event.key() == Qt.Key.Key_Escape:
            self.cancel_capture()
        elif event.key() == Qt.Key.Key_Space:
            self._manual_snap()
