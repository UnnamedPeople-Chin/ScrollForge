from __future__ import annotations

from PySide6.QtCore import QPointF, QRectF, Qt
from PySide6.QtGui import QColor, QIcon, QPainter, QPainterPath, QPen, QPixmap


def draw_icon(name: str, color_hex: str, size: int = 18) -> QIcon:
    """Render crisp HiDPI vector icons in one consistent stroke language."""
    scale = 2
    px = QPixmap(size * scale, size * scale)
    px.setDevicePixelRatio(scale)
    px.fill(Qt.GlobalColor.transparent)

    p = QPainter(px)
    p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
    color = QColor(color_hex)
    pen = QPen(color, 1.65, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin)
    p.setPen(pen)
    p.setBrush(Qt.BrushStyle.NoBrush)

    s = float(size)
    u = s / 20.0

    if name == "select":
        path = QPainterPath()
        path.moveTo(5 * u, 3 * u)
        path.lineTo(5 * u, 16 * u)
        path.lineTo(8.8 * u, 12.6 * u)
        path.lineTo(11.4 * u, 17.5 * u)
        path.lineTo(13.2 * u, 16.6 * u)
        path.lineTo(10.6 * u, 11.8 * u)
        path.lineTo(15.2 * u, 11.4 * u)
        path.closeSubpath()
        p.drawPath(path)

    elif name == "pan":
        # Four-way move arrows
        p.drawLine(QPointF(10 * u, 3 * u), QPointF(10 * u, 17 * u))
        p.drawLine(QPointF(3 * u, 10 * u), QPointF(17 * u, 10 * u))
        for tip, a, b in [
            ((10, 3), (7.8, 5.2), (12.2, 5.2)),
            ((10, 17), (7.8, 14.8), (12.2, 14.8)),
            ((3, 10), (5.2, 7.8), (5.2, 12.2)),
            ((17, 10), (14.8, 7.8), (14.8, 12.2)),
        ]:
            p.drawLine(QPointF(a[0] * u, a[1] * u), QPointF(tip[0] * u, tip[1] * u))
            p.drawLine(QPointF(b[0] * u, b[1] * u), QPointF(tip[0] * u, tip[1] * u))

    elif name == "crop":
        p.drawLine(QPointF(6 * u, 2.8 * u), QPointF(6 * u, 14 * u))
        p.drawLine(QPointF(6 * u, 14 * u), QPointF(17.2 * u, 14 * u))
        p.drawLine(QPointF(2.8 * u, 6 * u), QPointF(14 * u, 6 * u))
        p.drawLine(QPointF(14 * u, 6 * u), QPointF(14 * u, 17.2 * u))

    elif name == "blur":
        cell = 3.2 * u
        for r in range(3):
            for c in range(3):
                if (r + c) % 2 == 0:
                    p.fillRect(QRectF((4.5 + c * 3.8) * u, (4.5 + r * 3.8) * u, cell, cell), color)
                else:
                    p.drawRect(QRectF((4.5 + c * 3.8) * u, (4.5 + r * 3.8) * u, cell, cell))

    elif name == "highlight":
        p.drawLine(QPointF(8 * u, 13 * u), QPointF(14.5 * u, 4.5 * u))
        p.drawLine(QPointF(14.5 * u, 4.5 * u), QPointF(16.8 * u, 6.2 * u))
        p.drawLine(QPointF(16.8 * u, 6.2 * u), QPointF(10.3 * u, 14.7 * u))
        p.drawLine(QPointF(8 * u, 13 * u), QPointF(10.3 * u, 14.7 * u))
        p.drawLine(QPointF(6.2 * u, 15.6 * u), QPointF(8 * u, 13 * u))
        p.drawLine(QPointF(3.5 * u, 17 * u), QPointF(16.5 * u, 17 * u))

    elif name == "text":
        p.drawLine(QPointF(4.5 * u, 4.5 * u), QPointF(15.5 * u, 4.5 * u))
        p.drawLine(QPointF(10 * u, 4.5 * u), QPointF(10 * u, 16 * u))
        p.drawLine(QPointF(7.2 * u, 16 * u), QPointF(12.8 * u, 16 * u))
        p.drawLine(QPointF(4.5 * u, 4.5 * u), QPointF(4.5 * u, 6.4 * u))
        p.drawLine(QPointF(15.5 * u, 4.5 * u), QPointF(15.5 * u, 6.4 * u))

    elif name == "pen":
        path = QPainterPath()
        path.moveTo(13.8 * u, 3.5 * u)
        path.lineTo(16.5 * u, 6.2 * u)
        path.lineTo(7 * u, 15.7 * u)
        path.lineTo(3.5 * u, 16.5 * u)
        path.lineTo(4.3 * u, 13 * u)
        path.closeSubpath()
        p.drawPath(path)

    elif name == "eraser":
        path = QPainterPath()
        path.moveTo(7 * u, 15.5 * u)
        path.lineTo(15.5 * u, 7 * u)
        path.lineTo(12.5 * u, 4 * u)
        path.lineTo(4 * u, 12.5 * u)
        path.closeSubpath()
        p.drawPath(path)
        p.drawLine(QPointF(6.5 * u, 16 * u), QPointF(16.5 * u, 16 * u))

    elif name == "shapes":
        p.drawRect(QRectF(3.5 * u, 3.8 * u, 7.5 * u, 7.5 * u))
        p.drawEllipse(QRectF(8.8 * u, 8.8 * u, 7.6 * u, 7.6 * u))

    elif name == "undo":
        p.drawArc(QRectF(4.5 * u, 6.5 * u, 11 * u, 9.5 * u), 0, 180 * 16)
        p.drawLine(QPointF(4.5 * u, 10.5 * u), QPointF(4.5 * u, 6 * u))
        p.drawLine(QPointF(4.5 * u, 10.5 * u), QPointF(8.8 * u, 10.5 * u))

    elif name == "redo":
        p.drawArc(QRectF(4.5 * u, 6.5 * u, 11 * u, 9.5 * u), 0, 180 * 16)
        p.drawLine(QPointF(15.5 * u, 10.5 * u), QPointF(15.5 * u, 6 * u))
        p.drawLine(QPointF(15.5 * u, 10.5 * u), QPointF(11.2 * u, 10.5 * u))

    elif name == "save":
        p.drawRoundedRect(QRectF(3.5 * u, 3.5 * u, 13 * u, 13 * u), 2 * u, 2 * u)
        p.drawRect(QRectF(6.5 * u, 3.5 * u, 7 * u, 4.5 * u))
        p.drawRect(QRectF(6.5 * u, 11 * u, 7 * u, 5.5 * u))

    elif name == "save_all":
        p.drawRoundedRect(QRectF(2.8 * u, 5.2 * u, 11.4 * u, 11.4 * u), 1.8 * u, 1.8 * u)
        p.drawLine(QPointF(6.2 * u, 3.2 * u), QPointF(16.6 * u, 3.2 * u))
        p.drawLine(QPointF(16.6 * u, 3.2 * u), QPointF(16.6 * u, 13.5 * u))

    elif name == "copy":
        p.drawRoundedRect(QRectF(7 * u, 6.5 * u, 9.5 * u, 10.5 * u), 1.6 * u, 1.6 * u)
        p.drawLine(QPointF(4 * u, 13 * u), QPointF(4 * u, 3.8 * u))
        p.drawLine(QPointF(4 * u, 3.8 * u), QPointF(12.5 * u, 3.8 * u))

    elif name == "pdf":
        path = QPainterPath()
        path.moveTo(4.5 * u, 3 * u)
        path.lineTo(12 * u, 3 * u)
        path.lineTo(15.5 * u, 6.5 * u)
        path.lineTo(15.5 * u, 17 * u)
        path.lineTo(4.5 * u, 17 * u)
        path.closeSubpath()
        p.drawPath(path)
        p.drawLine(QPointF(12 * u, 3 * u), QPointF(12 * u, 6.5 * u))
        p.drawLine(QPointF(12 * u, 6.5 * u), QPointF(15.5 * u, 6.5 * u))

    elif name == "review":
        path = QPainterPath()
        path.moveTo(2.5 * u, 10 * u)
        path.quadTo(10 * u, 3.8 * u, 17.5 * u, 10 * u)
        path.quadTo(10 * u, 16.2 * u, 2.5 * u, 10 * u)
        p.drawPath(path)
        p.drawEllipse(QPointF(10 * u, 10 * u), 2.4 * u, 2.4 * u)

    elif name == "capture":
        p.drawRoundedRect(QRectF(3 * u, 4.5 * u, 14 * u, 11 * u), 2 * u, 2 * u)
        p.drawEllipse(QPointF(10 * u, 10 * u), 2.8 * u, 2.8 * u)

    elif name == "sun":
        p.drawEllipse(QPointF(10 * u, 10 * u), 3.3 * u, 3.3 * u)
        for dx, dy in [(0, -1), (0, 1), (-1, 0), (1, 0), (-0.7, -0.7), (0.7, -0.7), (-0.7, 0.7), (0.7, 0.7)]:
            p.drawLine(
                QPointF((10 + dx * 5.2) * u, (10 + dy * 5.2) * u),
                QPointF((10 + dx * 7.2) * u, (10 + dy * 7.2) * u),
            )

    elif name == "moon":
        path = QPainterPath()
        path.moveTo(13.8 * u, 14.5 * u)
        path.arcTo(QRectF(4 * u, 3.8 * u, 11.5 * u, 11.5 * u), 300, -210)
        path.quadTo(10 * u, 10.2 * u, 13.8 * u, 14.5 * u)
        p.drawPath(path)

    elif name == "open":
        path = QPainterPath()
        path.moveTo(3 * u, 5 * u)
        path.lineTo(8 * u, 5 * u)
        path.lineTo(9.8 * u, 7 * u)
        path.lineTo(17 * u, 7 * u)
        path.lineTo(17 * u, 15.5 * u)
        path.lineTo(3 * u, 15.5 * u)
        path.closeSubpath()
        p.drawPath(path)

    elif name == "trash":
        p.drawLine(QPointF(4 * u, 5.5 * u), QPointF(16 * u, 5.5 * u))
        p.drawLine(QPointF(8 * u, 3.5 * u), QPointF(12 * u, 3.5 * u))
        p.drawRect(QRectF(5.5 * u, 5.5 * u, 9 * u, 11 * u))

    p.end()
    return QIcon(px)
