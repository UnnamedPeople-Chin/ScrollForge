from __future__ import annotations

from datetime import datetime
from pathlib import Path
import sys

from PySide6.QtCore import QSettings, QSize, Qt, QTimer
from PySide6.QtGui import QAction, QActionGroup, QColor, QGuiApplication, QImage, QKeySequence, QShortcut
from PySide6.QtWidgets import (
    QApplication,
    QButtonGroup,
    QFileDialog,
    QFrame,
    QHBoxLayout,
    QLabel,
    QMainWindow,
    QMenu,
    QPushButton,
    QScrollArea,
    QSpinBox,
    QStackedLayout,
    QToolButton,
    QVBoxLayout,
    QWidget,
)

from scrollforge.canvas import WorkspaceCanvas
from scrollforge.capture import CaptureHudWindow, CaptureRegion, RegionSelectorOverlay
from scrollforge.document import CanvasDocument
from scrollforge.exporter import export_all, export_image, export_pdf
from scrollforge.icons import draw_icon
from scrollforge.stitcher import StitchResult
from scrollforge.theme import THEMES, ThemePalette, build_stylesheet


SWATCH_COLORS = [
    ("Red", "#EF4444"),
    ("Lime", "#C9F31D"),
    ("Cobalt", "#3B82F6"),
    ("Amber", "#FACC15"),
    ("Ink", "#111111"),
    ("White", "#FFFFFF"),
]


class ScrollForgeWindow(QMainWindow):
    """Main studio window for scrolling screenshot capture, stitching, and annotation."""

    def __init__(self, initial_theme: str | None = None) -> None:
        super().__init__()
        self.settings = QSettings("ScrollForge", "ScrollForge")
        saved_theme = initial_theme or str(self.settings.value("theme", "dark"))
        self.theme_name = saved_theme if saved_theme in THEMES else "dark"
        self.theme: ThemePalette = THEMES[self.theme_name]

        self.document: CanvasDocument | None = None
        self.doc_title: str = "No active capture"
        self._selector: RegionSelectorOverlay | None = None
        self._capture_hud: CaptureHudWindow | None = None
        self._last_save_dir = Path.home() / "Pictures"

        self.setWindowTitle("ScrollForge")
        self.resize(1220, 820)
        self.setMinimumSize(920, 620)

        self._build_ui()
        self._wire_shortcuts()
        self._apply_theme()
        self._sync_ui_state()

    def _build_ui(self) -> None:
        root = QWidget()
        root.setObjectName("RootWindow")
        self.setCentralWidget(root)

        outer = QVBoxLayout(root)
        outer.setContentsMargins(0, 0, 0, 0)
        outer.setSpacing(0)

        # 1. Folder-Tab Header Bar (identity motif)
        header = QWidget()
        header.setObjectName("HeaderBar")
        header.setFixedHeight(38)
        h_layout = QHBoxLayout(header)
        h_layout.setContentsMargins(12, 6, 12, 0)
        h_layout.setSpacing(10)

        self.folder_tab = QWidget()
        self.folder_tab.setObjectName("FolderTab")
        tab_layout = QHBoxLayout(self.folder_tab)
        tab_layout.setContentsMargins(12, 4, 14, 4)
        tab_layout.setSpacing(10)

        self.brand_lbl = QLabel("ScrollForge")
        self.brand_lbl.setObjectName("BrandWordmark")
        tab_layout.addWidget(self.brand_lbl)

        self.doc_name_lbl = QLabel(self.doc_title)
        self.doc_name_lbl.setObjectName("SessionDocName")
        tab_layout.addWidget(self.doc_name_lbl)
        h_layout.addWidget(self.folder_tab)

        h_layout.addStretch(1)

        self.open_btn = QPushButton("Open")
        self.open_btn.setObjectName("SecondaryActionBtn")
        self.open_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.open_btn.setToolTip("Open an existing image (Ctrl+O)")
        self.open_btn.setAccessibleName("Open image")
        self.open_btn.clicked.connect(self.open_image_dialog)
        h_layout.addWidget(self.open_btn)

        self.paste_btn = QPushButton("Paste")
        self.paste_btn.setObjectName("SecondaryActionBtn")
        self.paste_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.paste_btn.setToolTip("Paste image from clipboard (Ctrl+V)")
        self.paste_btn.setAccessibleName("Paste image from clipboard")
        self.paste_btn.clicked.connect(self.paste_from_clipboard)
        h_layout.addWidget(self.paste_btn)

        self.theme_btn = QPushButton("Light")
        self.theme_btn.setObjectName("SecondaryActionBtn")
        self.theme_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.theme_btn.setToolTip("Switch between Dark and Light mode")
        self.theme_btn.setAccessibleName("Toggle light and dark theme")
        self.theme_btn.clicked.connect(self.toggle_theme)
        h_layout.addWidget(self.theme_btn)

        outer.addWidget(header)

        # 2. Top Ribbon Toolbar
        ribbon = QWidget()
        ribbon.setObjectName("TopRibbon")
        r_layout = QHBoxLayout(ribbon)
        r_layout.setContentsMargins(12, 8, 12, 8)
        r_layout.setSpacing(8)

        self.tool_group = QButtonGroup(self)
        self.tool_group.setExclusive(True)
        self.tool_buttons: dict[str, QToolButton] = {}
        self.action_buttons: list[tuple[QToolButton, str]] = []

        # Edit group
        edit_box, edit_row = self._make_ribbon_group("Edit")
        for tid, label, tip in [
            ("select", "Select", "Select & move annotations (V)"),
            ("pan", "Pan", "Drag canvas (H)"),
            ("crop", "Crop", "Crop canvas area (C)"),
            ("blur", "Blur", "Pixelate sensitive area (B)"),
        ]:
            btn = self._make_tool_button(tid, label, tip, checkable=True)
            self.tool_group.addButton(btn)
            self.tool_buttons[tid] = btn
            edit_row.addWidget(btn)
        r_layout.addWidget(edit_box)

        # Annotate group
        ann_box, ann_row = self._make_ribbon_group("Annotate")
        for tid, label, tip in [
            ("highlight", "Highlight", "Highlighter marker (M)"),
            ("text", "Text", "Place text note (T)"),
            ("pen", "Pen", "Freehand pen (P)"),
            ("eraser", "Eraser", "Erase annotations (E)"),
        ]:
            btn = self._make_tool_button(tid, label, tip, checkable=True)
            self.tool_group.addButton(btn)
            self.tool_buttons[tid] = btn
            ann_row.addWidget(btn)

        self.shapes_btn = self._make_tool_button("shapes", "Shapes", "Draw Rectangle / Ellipse / Arrow / Line (R)", checkable=True)
        self.shapes_menu = QMenu(self)
        self.shape_action_group = QActionGroup(self)
        self.shape_action_group.setExclusive(True)
        for skind, sname in [("rect", "Rectangle"), ("ellipse", "Ellipse"), ("arrow", "Arrow"), ("line", "Line")]:
            act = QAction(sname, self)
            act.setCheckable(True)
            act.setChecked(skind == "rect")
            act.triggered.connect(lambda _checked=False, k=skind: self._select_shape_kind(k))
            self.shape_action_group.addAction(act)
            self.shapes_menu.addAction(act)
        self.shapes_btn.setMenu(self.shapes_menu)
        self.shapes_btn.setPopupMode(QToolButton.ToolButtonPopupMode.MenuButtonPopup)
        self.tool_group.addButton(self.shapes_btn)
        self.tool_buttons["shapes"] = self.shapes_btn
        ann_row.addWidget(self.shapes_btn)
        r_layout.addWidget(ann_box)

        # History group
        hist_box, hist_row = self._make_ribbon_group("History")
        self.undo_btn = self._make_tool_button("undo", "Undo", "Undo last edit (Ctrl+Z)", checkable=False)
        self.undo_btn.clicked.connect(self.undo_edit)
        self.redo_btn = self._make_tool_button("redo", "Redo", "Redo edit (Ctrl+Y)", checkable=False)
        self.redo_btn.clicked.connect(self.redo_edit)
        hist_row.addWidget(self.undo_btn)
        hist_row.addWidget(self.redo_btn)
        r_layout.addWidget(hist_box)

        # Export group
        exp_box, exp_row = self._make_ribbon_group("Export")
        self.save_btn = self._make_tool_button("save", "Save", "Save edited image (Ctrl+S)", checkable=False)
        self.save_btn.clicked.connect(self.save_image_dialog)
        self.save_all_btn = self._make_tool_button("save_all", "Save All", "Save stitched image + raw capture frames", checkable=False)
        self.save_all_btn.clicked.connect(self.save_all_dialog)
        self.copy_btn = self._make_tool_button("copy", "Copy", "Copy image to clipboard (Ctrl+C)", checkable=False)
        self.copy_btn.clicked.connect(self.copy_to_clipboard)
        self.pdf_btn = self._make_tool_button("pdf", "Export PDF", "Export continuous or paginated PDF (Ctrl+E)", checkable=False)
        self.pdf_menu = QMenu(self)
        act_cont = QAction("Continuous Single Page PDF", self)
        act_cont.triggered.connect(lambda: self.export_pdf_dialog("continuous"))
        act_page = QAction("Paginated A4 PDF", self)
        act_page.triggered.connect(lambda: self.export_pdf_dialog("paginated"))
        self.pdf_menu.addAction(act_cont)
        self.pdf_menu.addAction(act_page)
        self.pdf_btn.setMenu(self.pdf_menu)
        self.pdf_btn.setPopupMode(QToolButton.ToolButtonPopupMode.MenuButtonPopup)
        self.pdf_btn.clicked.connect(lambda: self.export_pdf_dialog("continuous"))

        exp_row.addWidget(self.save_btn)
        exp_row.addWidget(self.save_all_btn)
        exp_row.addWidget(self.copy_btn)
        exp_row.addWidget(self.pdf_btn)
        r_layout.addWidget(exp_box)

        # Review group
        rev_box, rev_row = self._make_ribbon_group("Review")
        self.review_btn = self._make_tool_button("review", "Seams", "Overlay stitch seam lines & scroll gaps", checkable=True)
        self.review_btn.toggled.connect(self._toggle_seams)
        rev_row.addWidget(self.review_btn)
        r_layout.addWidget(rev_box)

        r_layout.addStretch(1)

        # Primary CTA
        self.capture_btn = QPushButton("Capture")
        self.capture_btn.setObjectName("PrimaryCaptureBtn")
        self.capture_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.capture_btn.setToolTip("Select screen region for scrolling capture (F9)")
        self.capture_btn.setAccessibleName("Start scrolling capture")
        self.capture_btn.clicked.connect(self.start_capture_flow)
        r_layout.addWidget(self.capture_btn)

        outer.addWidget(ribbon)

        # 3. Contextual Tool Options Bar
        opts_bar = QWidget()
        opts_bar.setObjectName("ToolOptionsBar")
        opts_bar.setFixedHeight(40)
        o_layout = QHBoxLayout(opts_bar)
        o_layout.setContentsMargins(14, 4, 14, 4)
        o_layout.setSpacing(10)

        o_layout.addWidget(QLabel("Ink:"))
        self.swatch_group = QButtonGroup(self)
        self.swatch_group.setExclusive(True)
        for name, hex_c in SWATCH_COLORS:
            sw = QPushButton()
            sw.setObjectName("ColorSwatchBtn")
            sw.setCheckable(True)
            sw.setFixedSize(20, 20)
            sw.setCursor(Qt.CursorShape.PointingHandCursor)
            sw.setToolTip(f"{name} ({hex_c})")
            sw.setAccessibleName(f"Color {name}")
            sw.setStyleSheet(f"QPushButton#ColorSwatchBtn {{ background-color: {hex_c}; }}")
            sw.clicked.connect(lambda _c=False, h=hex_c: self._set_active_color(h))
            self.swatch_group.addButton(sw)
            if hex_c == "#EF4444":
                sw.setChecked(True)
            o_layout.addWidget(sw)

        o_layout.addWidget(QLabel("Size:"))
        self.size_spin = QSpinBox()
        self.size_spin.setRange(1, 32)
        self.size_spin.setValue(4)
        self.size_spin.setSuffix(" px")
        self.size_spin.valueChanged.connect(self._set_stroke_size)
        o_layout.addWidget(self.size_spin)

        self.shape_kind_lbl = QLabel("Shape: Rectangle")
        self.shape_kind_lbl.setObjectName("MonoReadout")
        o_layout.addWidget(self.shape_kind_lbl)

        o_layout.addStretch(1)

        self.apply_crop_btn = QPushButton("Apply Crop")
        self.apply_crop_btn.setObjectName("SecondaryActionBtn")
        self.apply_crop_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.apply_crop_btn.hide()
        self.apply_crop_btn.clicked.connect(self._apply_crop)

        self.cancel_crop_btn = QPushButton("Cancel Crop")
        self.cancel_crop_btn.setObjectName("SecondaryActionBtn")
        self.cancel_crop_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.cancel_crop_btn.hide()
        self.cancel_crop_btn.clicked.connect(self._cancel_crop)

        self.delete_sel_btn = QPushButton("Delete Selected")
        self.delete_sel_btn.setObjectName("SecondaryActionBtn")
        self.delete_sel_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.delete_sel_btn.hide()
        self.delete_sel_btn.clicked.connect(self._delete_selected)

        o_layout.addWidget(self.apply_crop_btn)
        o_layout.addWidget(self.cancel_crop_btn)
        o_layout.addWidget(self.delete_sel_btn)
        outer.addWidget(opts_bar)

        # 4. Dismissible Warning / Error Banner (hidden by default)
        self.banner = QFrame()
        self.banner.setObjectName("StatusBanner")
        self.banner.setProperty("severity", "warning")
        b_layout = QHBoxLayout(self.banner)
        b_layout.setContentsMargins(14, 6, 14, 6)
        self.banner_lbl = QLabel("")
        self.banner_lbl.setObjectName("BannerText")
        self.banner_lbl.setProperty("severity", "warning")
        b_layout.addWidget(self.banner_lbl)
        b_layout.addStretch(1)
        self.banner_close_btn = QPushButton("Dismiss")
        self.banner_close_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.banner_close_btn.clicked.connect(self.banner.hide)
        b_layout.addWidget(self.banner_close_btn)
        self.banner.hide()
        outer.addWidget(self.banner)

        # 5. Center Stage: Stacked Empty State + Scrollable Workspace Canvas
        stage_host = QWidget()
        self.stage_stack = QStackedLayout(stage_host)

        self.empty_view = self._build_empty_state()
        self.stage_stack.addWidget(self.empty_view)

        self.scroll_area = QScrollArea()
        self.scroll_area.setObjectName("WorkspaceScroll")
        self.scroll_area.viewport().setObjectName("WorkspaceViewport")
        self.scroll_area.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.scroll_area.setWidgetResizable(False)

        self.canvas = WorkspaceCanvas(self.theme)
        self.canvas.document_changed.connect(self._on_document_mutated)
        self.canvas.zoom_changed.connect(self._update_zoom_label)
        self.canvas.crop_pending_changed.connect(self._on_crop_pending_changed)
        self.canvas.selection_changed.connect(self._on_selection_changed)
        self.canvas.status_message.connect(lambda msg: self._show_banner(msg, "warning"))
        self.scroll_area.setWidget(self.canvas)
        self.stage_stack.addWidget(self.scroll_area)

        outer.addWidget(stage_host, 1)

        # 6. Bottom Precision Bar
        bottom = QWidget()
        bottom.setObjectName("BottomBar")
        bottom.setFixedHeight(36)
        bot_layout = QHBoxLayout(bottom)
        bot_layout.setContentsMargins(14, 4, 14, 4)
        bot_layout.setSpacing(6)

        self.status_msg_lbl = QLabel("Ready")
        self.status_msg_lbl.setObjectName("MonoReadout")
        bot_layout.addWidget(self.status_msg_lbl)

        bot_layout.addStretch(1)

        self.zoom_out_btn = QPushButton("-")
        self.zoom_out_btn.setFixedWidth(28)
        self.zoom_out_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.zoom_out_btn.setToolTip("Zoom out (Ctrl+-)")
        self.zoom_out_btn.setAccessibleName("Zoom out")
        self.zoom_out_btn.clicked.connect(lambda: self.canvas.set_zoom(self.canvas.zoom - 0.15))

        self.zoom_pct_lbl = QLabel("100%")
        self.zoom_pct_lbl.setObjectName("MonoReadout")
        self.zoom_pct_lbl.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.zoom_pct_lbl.setFixedWidth(48)

        self.zoom_in_btn = QPushButton("+")
        self.zoom_in_btn.setFixedWidth(28)
        self.zoom_in_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.zoom_in_btn.setToolTip("Zoom in (Ctrl++)")
        self.zoom_in_btn.setAccessibleName("Zoom in")
        self.zoom_in_btn.clicked.connect(lambda: self.canvas.set_zoom(self.canvas.zoom + 0.15))

        self.fit_btn = QPushButton("Fit")
        self.fit_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.fit_btn.setToolTip("Fit canvas inside viewport (Ctrl+0)")
        self.fit_btn.clicked.connect(lambda: self.canvas.fit_to_viewport(self.scroll_area.viewport().size()))

        self.actual_btn = QPushButton("100%")
        self.actual_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.actual_btn.setToolTip("Reset zoom to 100%")
        self.actual_btn.clicked.connect(lambda: self.canvas.set_zoom(1.0))

        bot_layout.addWidget(self.zoom_out_btn)
        bot_layout.addWidget(self.zoom_pct_lbl)
        bot_layout.addWidget(self.zoom_in_btn)
        bot_layout.addWidget(self.fit_btn)
        bot_layout.addWidget(self.actual_btn)

        bot_layout.addStretch(1)

        self.meta_lbl = QLabel("0 x 0 px")
        self.meta_lbl.setObjectName("MonoReadout")
        bot_layout.addWidget(self.meta_lbl)

        outer.addWidget(bottom)

        self.tool_buttons["select"].setChecked(True)
        for tid, btn in self.tool_buttons.items():
            btn.clicked.connect(lambda _c=False, t=tid: self._on_tool_button_clicked(t))

    def _build_empty_state(self) -> QWidget:
        wrapper = QWidget()
        v = QVBoxLayout(wrapper)
        v.setAlignment(Qt.AlignmentFlag.AlignCenter)

        card = QWidget()
        card.setObjectName("EmptyCard")
        card.setFixedWidth(520)
        c_layout = QVBoxLayout(card)
        c_layout.setContentsMargins(28, 26, 28, 26)
        c_layout.setSpacing(14)

        title = QLabel("No capture loaded yet")
        title.setObjectName("EmptyTitle")
        c_layout.addWidget(title)

        desc = QLabel(
            "Select a window or region to capture as you scroll, or open an existing PNG/JPG "
            "to blur, annotate, crop, and export to image or PDF."
        )
        desc.setObjectName("EmptyBody")
        desc.setWordWrap(True)
        c_layout.addWidget(desc)

        btn_row = QHBoxLayout()
        btn_row.setSpacing(10)

        self.empty_capture_btn = QPushButton("Start Capture (F9)")
        self.empty_capture_btn.setObjectName("PrimaryCaptureBtn")
        self.empty_capture_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.empty_capture_btn.clicked.connect(self.start_capture_flow)
        btn_row.addWidget(self.empty_capture_btn)

        self.empty_open_btn = QPushButton("Open Image")
        self.empty_open_btn.setObjectName("SecondaryActionBtn")
        self.empty_open_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.empty_open_btn.clicked.connect(self.open_image_dialog)
        btn_row.addWidget(self.empty_open_btn)

        self.empty_paste_btn = QPushButton("Paste Clipboard")
        self.empty_paste_btn.setObjectName("SecondaryActionBtn")
        self.empty_paste_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.empty_paste_btn.clicked.connect(self.paste_from_clipboard)
        btn_row.addWidget(self.empty_paste_btn)

        btn_row.addStretch(1)
        c_layout.addLayout(btn_row)

        hints = QLabel(
            "Shortcuts:  F9 Capture   ·   V Select   B Blur   M Highlight   P Pen   T Text   R Shape   "
            "·   Ctrl+S Save   Ctrl+E PDF"
        )
        hints.setObjectName("MonoReadout")
        hints.setWordWrap(True)
        c_layout.addWidget(hints)

        v.addWidget(card)
        return wrapper

    def _make_ribbon_group(self, title: str) -> tuple[QFrame, QHBoxLayout]:
        frame = QFrame()
        frame.setObjectName("RibbonGroup")
        v = QVBoxLayout(frame)
        v.setContentsMargins(6, 4, 6, 4)
        v.setSpacing(2)

        row = QHBoxLayout()
        row.setSpacing(2)
        v.addLayout(row)

        cap = QLabel(title)
        cap.setObjectName("GroupCaption")
        cap.setAlignment(Qt.AlignmentFlag.AlignCenter)
        v.addWidget(cap)
        return frame, row

    def _make_tool_button(self, icon_name: str, label: str, tooltip: str, checkable: bool) -> QToolButton:
        btn = QToolButton()
        btn.setText(label)
        btn.setToolTip(tooltip)
        btn.setAccessibleName(label)
        btn.setCheckable(checkable)
        btn.setToolButtonStyle(Qt.ToolButtonStyle.ToolButtonTextUnderIcon)
        btn.setIconSize(QSize(18, 18))
        btn.setMinimumSize(52, 46)
        btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self.action_buttons.append((btn, icon_name))
        return btn

    def _wire_shortcuts(self) -> None:
        QShortcut(QKeySequence("F9"), self, self.start_capture_flow)
        QShortcut(QKeySequence("Ctrl+O"), self, self.open_image_dialog)
        QShortcut(QKeySequence("Ctrl+V"), self, self.paste_from_clipboard)
        QShortcut(QKeySequence("Ctrl+S"), self, self.save_image_dialog)
        QShortcut(QKeySequence("Ctrl+Shift+S"), self, self.save_all_dialog)
        QShortcut(QKeySequence("Ctrl+E"), self, lambda: self.export_pdf_dialog("continuous"))
        QShortcut(QKeySequence("Ctrl+Z"), self, self.undo_edit)
        QShortcut(QKeySequence("Ctrl+Y"), self, self.redo_edit)
        QShortcut(QKeySequence("Ctrl+="), self, lambda: self.canvas.set_zoom(self.canvas.zoom + 0.15))
        QShortcut(QKeySequence("Ctrl+-"), self, lambda: self.canvas.set_zoom(self.canvas.zoom - 0.15))
        QShortcut(QKeySequence("Ctrl+0"), self, lambda: self.canvas.fit_to_viewport(self.scroll_area.viewport().size()))

        copy_sc = QShortcut(QKeySequence("Ctrl+C"), self)
        copy_sc.activated.connect(self._shortcut_copy)

        del_sc = QShortcut(QKeySequence(Qt.Key.Key_Delete), self)
        del_sc.activated.connect(self._shortcut_delete)

        for key, tool_id in [
            ("V", "select"),
            ("H", "pan"),
            ("C", "crop"),
            ("B", "blur"),
            ("M", "highlight"),
            ("T", "text"),
            ("P", "pen"),
            ("E", "eraser"),
            ("R", "shapes"),
        ]:
            sc = QShortcut(QKeySequence(key), self)
            sc.activated.connect(lambda t=tool_id: self._activate_tool(t))

    def _shortcut_copy(self) -> None:
        if not self.canvas._text_editor.isVisible():
            self.copy_to_clipboard()

    def _shortcut_delete(self) -> None:
        if not self.canvas._text_editor.isVisible():
            self._delete_selected()

    def _on_tool_button_clicked(self, tool_id: str) -> None:
        self.canvas.set_tool(tool_id)
        self._refresh_button_icons()
        if self.document is not None:
            self.canvas.setFocus()

    def _activate_tool(self, tool_id: str) -> None:
        if self.canvas._text_editor.isVisible():
            return
        if tool_id in self.tool_buttons and self.tool_buttons[tool_id].isEnabled():
            self.tool_buttons[tool_id].setChecked(True)
            self._on_tool_button_clicked(tool_id)

    def _select_shape_kind(self, kind: str) -> None:
        self.canvas.shape_kind = kind
        names = {"rect": "Rectangle", "ellipse": "Ellipse", "arrow": "Arrow", "line": "Line"}
        self.shape_kind_lbl.setText(f"Shape: {names.get(kind, kind.title())}")
        self._activate_tool("shapes")

    def _set_active_color(self, hex_color: str) -> None:
        self.canvas.stroke_color = hex_color
        self.canvas.highlight_color = hex_color
        self.canvas._style_text_editor()

    def _set_stroke_size(self, value: int) -> None:
        self.canvas.stroke_width = float(value)
        self.canvas.font_size = max(12, value + 10)
        self.canvas._style_text_editor()

    def toggle_theme(self) -> None:
        self.theme_name = "light" if self.theme_name == "dark" else "dark"
        self.theme = THEMES[self.theme_name]
        self.settings.setValue("theme", self.theme_name)
        self._apply_theme()

    def _apply_theme(self) -> None:
        self.setStyleSheet(build_stylesheet(self.theme))
        self.canvas.set_theme(self.theme)
        self.theme_btn.setText("Dark" if self.theme_name == "light" else "Light")
        self.theme_btn.setIcon(draw_icon("moon" if self.theme_name == "light" else "sun", self.theme.text_primary, 16))
        self.open_btn.setIcon(draw_icon("open", self.theme.text_primary, 16))
        self.paste_btn.setIcon(draw_icon("copy", self.theme.text_primary, 16))
        self.capture_btn.setIcon(draw_icon("capture", self.theme.accent_text, 16))
        self.empty_capture_btn.setIcon(draw_icon("capture", self.theme.accent_text, 16))
        self.empty_open_btn.setIcon(draw_icon("open", self.theme.text_primary, 16))
        self.empty_paste_btn.setIcon(draw_icon("copy", self.theme.text_primary, 16))

        for btn, icon_name in self.action_buttons:
            icon_color = self.theme.active_text if btn.isChecked() else self.theme.text_primary
            btn.setIcon(draw_icon(icon_name, icon_color, 18))

    def load_document(self, doc: CanvasDocument, title: str) -> None:
        self.banner.hide()
        self.document = doc
        self.doc_title = title
        self.doc_name_lbl.setText(title)
        self.doc_name_lbl.adjustSize()
        self.folder_tab.updateGeometry()
        self.canvas.set_document(doc)
        self.stage_stack.setCurrentWidget(self.scroll_area)
        self.capture_btn.setText("Recapture")
        self._sync_ui_state()
        QTimer.singleShot(0, lambda: self.canvas.fit_to_viewport(self.scroll_area.viewport().size()))

    def start_capture_flow(self) -> None:
        self.banner.hide()
        self.hide()
        QTimer.singleShot(180, self._open_region_selector)

    def _open_region_selector(self) -> None:
        self._selector = RegionSelectorOverlay(self.theme)
        self._selector.region_selected.connect(self._on_region_selected)
        self._selector.cancelled.connect(self._on_capture_cancelled)
        self._selector.show()
        self._selector.activateWindow()

    def _on_region_selected(self, region: CaptureRegion) -> None:
        self._selector = None
        self._capture_hud = CaptureHudWindow(region, self.theme)
        self._capture_hud.finished.connect(self._on_capture_finished)
        self._capture_hud.cancelled.connect(self._on_capture_cancelled)
        self._capture_hud.failed.connect(self._on_capture_failed)
        self._capture_hud.start()

    def _on_capture_finished(self, result: StitchResult, raw_frames: list) -> None:
        self._capture_hud = None
        doc = CanvasDocument.from_bgr(
            result.image,
            raw_frames=raw_frames,
            gaps=result.gaps,
            seam_ys=result.seam_ys,
        )
        stamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
        self.load_document(doc, f"ScrollForge_capture_{stamp}.png")
        self.showNormal()
        self.activateWindow()
        if result.gaps:
            self.review_btn.setChecked(True)
            self._show_banner(
                f"Detected {len(result.gaps)} scroll gap(s) where frames had low overlap. Toggle Seams or Save All to inspect raw frames.",
                "warning",
            )
        else:
            self.status_msg_lbl.setText(f"Stitched {result.used_frames} frame(s) cleanly")

    def _on_capture_cancelled(self) -> None:
        self._selector = None
        self._capture_hud = None
        self.showNormal()
        self.activateWindow()
        self.status_msg_lbl.setText("Capture cancelled")

    def _on_capture_failed(self, msg: str) -> None:
        self._selector = None
        self._capture_hud = None
        self.showNormal()
        self.activateWindow()
        self._show_banner(msg, "error")
        self.status_msg_lbl.setText("Capture error")

    def open_image_dialog(self) -> None:
        path, _ = QFileDialog.getOpenFileName(
            self,
            "Open Screenshot",
            str(self._last_save_dir),
            "Images (*.png *.jpg *.jpeg *.webp *.bmp)",
        )
        if not path:
            return
        img = QImage(path)
        if img.isNull():
            self._show_banner(f"Could not read image file: {Path(path).name}", "error")
            return
        self._last_save_dir = Path(path).parent
        doc = CanvasDocument(img)
        self.load_document(doc, Path(path).name)
        self.status_msg_lbl.setText(f"Opened {Path(path).name}")

    def paste_from_clipboard(self) -> None:
        clipboard = QGuiApplication.clipboard()
        img = clipboard.image()
        if img.isNull():
            self._show_banner("Clipboard does not contain an image. Copy a screenshot first or click Capture.", "warning")
            return
        stamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
        self.load_document(CanvasDocument(img), f"Clipboard_{stamp}.png")
        self.status_msg_lbl.setText("Loaded image from clipboard")

    def save_image_dialog(self) -> None:
        if self.document is None:
            return
        default_path = str(self._last_save_dir / self.doc_title)
        path, _ = QFileDialog.getSaveFileName(
            self,
            "Save Image",
            default_path,
            "PNG Image (*.png);;JPEG Image (*.jpg *.jpeg);;WebP Image (*.webp)",
        )
        if not path:
            return
        try:
            saved = export_image(self.document, path)
        except OSError as exc:
            self._show_banner(f"Save failed: {exc}", "error")
            return
        self._last_save_dir = saved.parent
        self.status_msg_lbl.setText(f"Saved {saved.name}")

    def save_all_dialog(self) -> None:
        if self.document is None:
            return
        directory = QFileDialog.getExistingDirectory(
            self,
            "Choose Folder for Stitched Image + Raw Frames",
            str(self._last_save_dir),
        )
        if not directory:
            return
        prefix = Path(self.doc_title).stem or "scrollforge"
        try:
            saved = export_all(self.document, directory, prefix=prefix)
        except OSError as exc:
            self._show_banner(f"Save All failed: {exc}", "error")
            return
        self._last_save_dir = Path(directory)
        self.status_msg_lbl.setText(f"Saved {len(saved)} file(s) to {Path(directory).name}")

    def copy_to_clipboard(self) -> None:
        if self.document is None:
            return
        img = self.document.render_composite()
        QGuiApplication.clipboard().setImage(img)
        self.status_msg_lbl.setText("Copied composite image to clipboard")

    def export_pdf_dialog(self, mode: str = "continuous") -> None:
        if self.document is None:
            return
        stem = Path(self.doc_title).stem or "scrollforge"
        default_path = str(self._last_save_dir / f"{stem}.pdf")
        path, _ = QFileDialog.getSaveFileName(self, "Export PDF", default_path, "PDF Document (*.pdf)")
        if not path:
            return
        try:
            saved = export_pdf(self.document, path, mode=mode)
        except (OSError, ValueError) as exc:
            self._show_banner(f"PDF export failed: {exc}", "error")
            return
        self._last_save_dir = saved.parent
        self.status_msg_lbl.setText(f"Exported {mode} PDF: {saved.name}")

    def undo_edit(self) -> None:
        if self.document and self.document.undo():
            self.canvas.selected_id = None
            self.canvas.refresh_cache()
            self.canvas._update_canvas_size()
            self._sync_ui_state()

    def redo_edit(self) -> None:
        if self.document and self.document.redo():
            self.canvas.selected_id = None
            self.canvas.refresh_cache()
            self.canvas._update_canvas_size()
            self._sync_ui_state()

    def _apply_crop(self) -> None:
        if self.canvas.commit_pending_crop():
            self.status_msg_lbl.setText("Crop applied")

    def _cancel_crop(self) -> None:
        self.canvas.cancel_pending_crop()
        self.status_msg_lbl.setText("Crop cancelled")

    def _delete_selected(self) -> None:
        if self.canvas.delete_selected():
            self.status_msg_lbl.setText("Annotation removed")

    def _toggle_seams(self, checked: bool) -> None:
        self.canvas.show_seams = checked
        self.canvas.update()
        self._refresh_button_icons()

    def _on_document_mutated(self) -> None:
        self._sync_ui_state()

    def _on_crop_pending_changed(self, pending: bool) -> None:
        self.apply_crop_btn.setVisible(pending)
        self.cancel_crop_btn.setVisible(pending)

    def _on_selection_changed(self, has_sel: bool) -> None:
        self.delete_sel_btn.setVisible(has_sel)

    def _update_zoom_label(self, zoom: float) -> None:
        self.zoom_pct_lbl.setText(f"{int(round(zoom * 100))}%")

    def _show_banner(self, text: str, severity: str = "warning") -> None:
        self.banner.setProperty("severity", severity)
        self.banner_lbl.setProperty("severity", severity)
        self.banner_lbl.setText(text)
        self.banner.style().unpolish(self.banner)
        self.banner.style().polish(self.banner)
        self.banner_lbl.style().unpolish(self.banner_lbl)
        self.banner_lbl.style().polish(self.banner_lbl)
        self.banner.show()

    def _refresh_button_icons(self) -> None:
        for btn, icon_name in self.action_buttons:
            icon_color = self.theme.active_text if btn.isChecked() else self.theme.text_primary
            btn.setIcon(draw_icon(icon_name, icon_color, 18))

    def _sync_ui_state(self) -> None:
        has_doc = self.document is not None
        for btn in self.tool_buttons.values():
            btn.setEnabled(has_doc)
        self.save_btn.setEnabled(has_doc)
        self.save_all_btn.setEnabled(has_doc)
        self.copy_btn.setEnabled(has_doc)
        self.pdf_btn.setEnabled(has_doc)
        self.review_btn.setEnabled(has_doc and len(self.document.seam_ys) > 0)
        self.zoom_in_btn.setEnabled(has_doc)
        self.zoom_out_btn.setEnabled(has_doc)
        self.fit_btn.setEnabled(has_doc)
        self.actual_btn.setEnabled(has_doc)

        self.undo_btn.setEnabled(has_doc and self.document.can_undo)
        self.redo_btn.setEnabled(has_doc and self.document.can_redo)

        if has_doc:
            w, h = self.document.output_size()
            frames_n = len(self.document.raw_frames) or 1
            gaps_n = len(self.document.gaps)
            self.meta_lbl.setText(f"{w} x {h} px  ·  {frames_n} frame(s)  ·  {gaps_n} gap(s)")
        else:
            self.meta_lbl.setText("0 x 0 px")
        self._refresh_button_icons()


def run_app() -> int:
    app = QApplication.instance() or QApplication(sys.argv)
    app.setApplicationName("ScrollForge")
    win = ScrollForgeWindow()
    win.show()
    return app.exec()
