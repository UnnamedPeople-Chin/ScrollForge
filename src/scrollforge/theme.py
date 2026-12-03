from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class ThemePalette:
    name: str
    window_bg: str
    ribbon_bg: str
    surface_elevated: str
    canvas_stage: str
    group_bg: str
    border: str
    border_strong: str
    text_primary: str
    text_secondary: str
    text_disabled: str
    accent: str
    accent_hover: str
    accent_pressed: str
    accent_text: str
    active_fill: str
    active_text: str
    active_border: str
    hover_fill: str
    focus_ring: str
    warning_bg: str
    warning_text: str
    error_bg: str
    error_text: str


DARK_THEME = ThemePalette(
    name="dark",
    window_bg="#0B0B0B",
    ribbon_bg="#141810",
    surface_elevated="#1B2114",
    canvas_stage="#0B0B0B",
    group_bg="#171C12",
    border="#2E3820",
    border_strong="#4B5B34",
    text_primary="#F6FFD9",
    text_secondary="#B9C79E",
    text_disabled="#6A7559",
    accent="#C9F31D",
    accent_hover="#D6FA4A",
    accent_pressed="#B3DA14",
    accent_text="#0B0B0B",
    active_fill="#1C2A06",
    active_text="#C9F31D",
    active_border="#6E8A16",
    hover_fill="#222B18",
    focus_ring="#C9F31D",
    warning_bg="#2A2208",
    warning_text="#FCD34D",
    error_bg="#2D1214",
    error_text="#FCA5A5",
)

LIGHT_THEME = ThemePalette(
    name="light",
    window_bg="#F6F9EE",
    ribbon_bg="#FFFFFF",
    surface_elevated="#FAFDF2",
    canvas_stage="#EEF3E2",
    group_bg="#F6F9EE",
    border="#C5D0B0",
    border_strong="#7E9A1E",
    text_primary="#0B0B0B",
    text_secondary="#3E4A26",
    text_disabled="#8B9678",
    accent="#C9F31D",
    accent_hover="#BCE812",
    accent_pressed="#A9D10F",
    accent_text="#0B0B0B",
    active_fill="#E8F5B3",
    active_text="#1C2A06",
    active_border="#6E8A16",
    hover_fill="#EDF3DC",
    focus_ring="#1C2A06",
    warning_bg="#FEF3C7",
    warning_text="#78350F",
    error_bg="#FEE2E2",
    error_text="#7F1D1D",
)

THEMES: dict[str, ThemePalette] = {
    "dark": DARK_THEME,
    "light": LIGHT_THEME,
}


def build_stylesheet(t: ThemePalette) -> str:
    return f"""
    QMainWindow, QWidget#RootWindow {{
        background-color: {t.window_bg};
        color: {t.text_primary};
        font-family: "Segoe UI", sans-serif;
        font-size: 12px;
    }}

    QLabel {{
        color: {t.text_primary};
        background-color: transparent;
    }}

    QWidget#HeaderBar {{
        background-color: {t.window_bg};
        border-bottom: 1px solid {t.border};
    }}

    QWidget#FolderTab {{
        background-color: {t.ribbon_bg};
        border-top: 1px solid {t.border};
        border-left: 1px solid {t.border};
        border-right: 1px solid {t.border};
        border-top-left-radius: 8px;
        border-top-right-radius: 8px;
    }}

    QLabel#BrandWordmark {{
        color: {t.text_primary};
        font-size: 12px;
        font-weight: 700;
        letter-spacing: 0.4px;
    }}

    QLabel#SessionDocName {{
        color: {t.text_secondary};
        font-family: "Cascadia Mono", "Consolas", monospace;
        font-size: 11px;
    }}

    QWidget#TopRibbon {{
        background-color: {t.ribbon_bg};
        border-bottom: 1px solid {t.border};
    }}

    QFrame#RibbonGroup {{
        background-color: {t.group_bg};
        border: 1px solid {t.border};
        border-radius: 8px;
    }}

    QLabel#GroupCaption {{
        color: {t.text_secondary};
        font-size: 10px;
        font-weight: 600;
    }}

    QToolButton, QPushButton {{
        background-color: transparent;
        color: {t.text_primary};
        border: 1px solid transparent;
        border-radius: 6px;
        padding: 4px 8px;
        font-size: 11px;
        font-weight: 500;
    }}

    QToolButton:hover, QPushButton:hover {{
        background-color: {t.hover_fill};
        border-color: {t.border};
    }}

    QToolButton:pressed, QPushButton:pressed {{
        background-color: {t.active_fill};
    }}

    QToolButton:checked {{
        background-color: {t.active_fill};
        color: {t.active_text};
        border: 1px solid {t.active_border};
        font-weight: 600;
    }}

    QToolButton:disabled, QPushButton:disabled {{
        color: {t.text_disabled};
        background-color: transparent;
        border-color: transparent;
    }}

    QToolButton[popupMode="1"] {{
        padding-right: 16px;
    }}

    QToolButton::menu-button {{
        border-left: 1px solid {t.border};
        border-top-right-radius: 6px;
        border-bottom-right-radius: 6px;
        width: 14px;
        background-color: transparent;
    }}

    QToolButton::menu-button:hover {{
        background-color: {t.hover_fill};
    }}

    QToolButton:focus, QPushButton:focus, QComboBox:focus, QSpinBox:focus {{
        outline: none;
        border: 2px solid {t.focus_ring};
    }}

    QPushButton#PrimaryCaptureBtn {{
        background-color: {t.accent};
        color: {t.accent_text};
        border: 1px solid {t.border_strong};
        border-radius: 8px;
        padding: 8px 14px;
        font-size: 12px;
        font-weight: 700;
    }}

    QPushButton#PrimaryCaptureBtn:hover {{
        background-color: {t.accent_hover};
    }}

    QPushButton#PrimaryCaptureBtn:pressed {{
        background-color: {t.accent_pressed};
    }}

    QPushButton#SecondaryActionBtn {{
        background-color: {t.surface_elevated};
        color: {t.text_primary};
        border: 1px solid {t.border};
        border-radius: 6px;
        padding: 6px 12px;
        font-weight: 600;
    }}

    QPushButton#SecondaryActionBtn:hover {{
        background-color: {t.hover_fill};
        border-color: {t.border_strong};
    }}

    QPushButton#ColorSwatchBtn {{
        border-radius: 10px;
        border: 2px solid {t.border};
        padding: 0px;
    }}

    QPushButton#ColorSwatchBtn:checked {{
        border: 2px solid {t.focus_ring};
    }}

    QWidget#ToolOptionsBar {{
        background-color: {t.surface_elevated};
        border-bottom: 1px solid {t.border};
    }}

    QScrollArea#WorkspaceScroll, QWidget#WorkspaceViewport {{
        background-color: {t.canvas_stage};
        border: none;
    }}

    QWidget#EmptyCard {{
        background-color: {t.ribbon_bg};
        border: 1px solid {t.border};
        border-radius: 12px;
    }}

    QLabel#EmptyTitle {{
        color: {t.text_primary};
        font-size: 18px;
        font-weight: 700;
    }}

    QLabel#EmptyBody {{
        color: {t.text_secondary};
        font-size: 12px;
    }}

    QLabel#MonoReadout {{
        color: {t.text_secondary};
        font-family: "Cascadia Mono", "Consolas", monospace;
        font-size: 11px;
    }}

    QFrame#StatusBanner[severity="warning"] {{
        background-color: {t.warning_bg};
        color: {t.warning_text};
        border-bottom: 1px solid {t.border};
    }}

    QFrame#StatusBanner[severity="error"] {{
        background-color: {t.error_bg};
        color: {t.error_text};
        border-bottom: 1px solid {t.border};
    }}

    QLabel#BannerText[severity="warning"] {{
        color: {t.warning_text};
        font-weight: 600;
    }}

    QLabel#BannerText[severity="error"] {{
        color: {t.error_text};
        font-weight: 600;
    }}

    QWidget#BottomBar {{
        background-color: {t.ribbon_bg};
        border-top: 1px solid {t.border};
    }}

    QComboBox, QSpinBox {{
        background-color: {t.group_bg};
        color: {t.text_primary};
        border: 1px solid {t.border};
        border-radius: 5px;
        padding: 3px 8px;
        min-height: 22px;
    }}

    QMenu {{
        background-color: {t.surface_elevated};
        color: {t.text_primary};
        border: 1px solid {t.border};
        border-radius: 8px;
        padding: 4px;
    }}

    QMenu::item {{
        padding: 6px 14px;
        border-radius: 4px;
    }}

    QMenu::item:selected {{
        background-color: {t.active_fill};
        color: {t.active_text};
    }}
    """
