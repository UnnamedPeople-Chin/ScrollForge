# ScrollForge

Open-source Windows scrolling screenshot capture, stitching, and annotation studio built with Python, PySide6, OpenCV, and `mss`.

![ScrollForge Dark Mode](docs/studio-dark.png)

![ScrollForge Light Mode](docs/studio-light.png)

## Features

- **Scrolling & Single-Frame Capture:** Drag to select any screen region across monitors (`F9`), then capture via **Manual Scroll** (auto-captures as you scroll) or **Auto Scroll** (wheel-driven capture until the end of the page).
- **Overlap Stitching & Gap Detection:** Uses OpenCV template matching (`TM_CCOEFF_NORMED`) with right-edge scrollbar exclusion, sticky header/footer filtering, and seam-gap flagging (`Seams` review overlay).
- **Non-Destructive Annotation Studio:** `Select` (move/delete), `Pan`, `Crop`, `Blur` (mosaic redaction), `Highlight`, `Text`, `Pen`, `Eraser`, and `Shapes` (`Rectangle`, `Ellipse`, `Arrow`, `Line`) backed by full `Undo`/`Redo` history.
- **Flexible Export:** Save composite `PNG`/`JPG`/`WebP`, batch export stitched image + all raw frames (`Save All`), copy directly to clipboard (`Ctrl+C`), or export as a continuous single-page or paginated A4 PDF (`Ctrl+E`).
- **Dual Theme (Dark / Light):** Carbon/Lime dark studio and daylight paper light theme, persisted via `QSettings`.

## Project Structure

```text
src/scrollforge/
├── app.py         # Main window, ribbon groups, shortcuts, dialogs, theme toggle
├── canvas.py      # Interactive zoomed QWidget canvas & inline annotation tools
├── capture.py     # Multi-monitor region selector, click-through frame, scroll HUD
├── document.py    # Non-destructive CanvasDocument model, blur, hit-test, undo/redo
├── exporter.py    # PNG/JPG/WebP, batch raw-frame export, continuous/A4 PDF writer
├── icons.py       # HiDPI vector icon renderer
├── main.py        # CLI / GUI entry point
├── stitcher.py    # OpenCV vertical scroll stitcher with sticky-bar & gap handling
└── theme.py       # Dark and Light QSS palette tokens
```

## Quick Start

Requires Python 3.11+ on Windows (with [`uv`](https://docs.astral.sh/uv/) recommended):

```powershell
git clone https://github.com/UnnamedPeople-Chin/ScrollForge.git
cd ScrollForge
uv sync
uv run scrollforge
```

Or run directly with `.venv`:

```powershell
.\.venv\Scripts\python.exe -m scrollforge.main
```

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `F9` | Start region / scrolling capture |
| `Ctrl+O` / `Ctrl+V` | Open image / Paste clipboard |
| `V` / `H` / `C` / `B` | Select / Pan / Crop / Blur |
| `M` / `T` / `P` / `E` / `R` | Highlight / Text / Pen / Eraser / Shapes |
| `Ctrl+Z` / `Ctrl+Y` | Undo / Redo |
| `Ctrl+S` / `Ctrl+Shift+S` | Save image / Save All (stitched + raw frames) |
| `Ctrl+C` / `Ctrl+E` | Copy image / Export continuous PDF |
| `Ctrl++` / `Ctrl+-` / `Ctrl+0` | Zoom in / Zoom out / Fit to viewport |

## Running Tests

```powershell
.\.venv\Scripts\python.exe -m pytest -v
```
