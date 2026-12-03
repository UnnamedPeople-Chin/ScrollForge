# ScrollForge

Open-source Windows scrolling screenshot capture, stitching, and annotation studio built with **Tauri v2 (Rust + React + TypeScript + Tailwind CSS)**.

> Python v0.1 prototype is archived on branch [`python-v0.1`](https://github.com/UnnamedPeople-Chin/ScrollForge/tree/python-v0.1) (`v0.1.0-python`).

![ScrollForge Dark Mode](docs/studio-dark.png)

![ScrollForge Light Mode](docs/studio-light.png)

## Features

- **Scrolling & Single-Frame Capture (`src-tauri/src/capture.rs`):** Multi-monitor region selector (`F9`), self-paced **Manual Scroll** (auto-captures as viewport settles), **Auto Scroll** (`SendInput` wheel scroll + bottom detection), and `WDA_EXCLUDEFROMCAPTURE` so the border frame and HUD never appear inside captured screenshots.
- **Rust Auto-Stitcher & Seam Review (`src-tauri/src/stitcher.rs`):** Two-stage normalized cross-correlation (NCC) overlap matching with right-edge scrollbar exclusion, sticky header/footer removal, duplicate frame filtering, repeating-pattern tie-breaking, and **Seams** overlay review.
- **Non-Destructive Canvas Studio (`src/lib/documentModel.ts`, `src/components/CanvasStage.tsx`):** `Select` (move/delete), `Pan`, `Crop`, `Blur` (mosaic pixelation), `Highlight`, `Text` (inline editor), `Pen`, `Eraser`, and `Shapes` (`Rectangle`, `Ellipse`, `Arrow`, `Line`) backed by `Undo`/`Redo` history.
- **Export Service (`src-tauri/src/exporter.rs`):** Save composite `PNG`/`JPG`/`WebP`/`BMP`, batch export stitched image + all raw frames (`Save All`), copy to system clipboard (`Ctrl+C`), and export PDF in **Continuous** (single long page) or **Paginated A4** mode (`Ctrl+E`).
- **Dual Theme (Dark / Light):** Carbon/Lime dark studio and daylight paper light theme persisted locally via JSON settings (`src-tauri/src/settings.rs`).

## Project Structure

```text
ScrollForge/
├── src/                  # React + TypeScript + Tailwind v4 UI
│   ├── components/       # HeaderBar, ToolDock, OptionsBar, CanvasStage, OverlayViews
│   ├── lib/              # documentModel, icons, tauriApi bridge
│   └── __tests__/        # Vitest + Testing Library suite
├── src-tauri/            # Rust Tauri v2 backend
│   └── src/
│       ├── commands/     # #[tauri::command] IPC handlers
│       ├── capture.rs    # Win32 GDI BitBlt, SendInput, WDA_EXCLUDEFROMCAPTURE
│       ├── stitcher.rs   # NCC overlap matcher & sticky chrome detector
│       ├── exporter.rs   # Image, clipboard, batch frames & pure-Rust PDF writer
│       └── settings.rs   # Local JSON settings store
└── docs/                 # PRD, prototype reference & UI screenshots
```

## Quick Start

Prerequisites: **Node.js 20+**, **Rust (MSVC toolchain)**, and **WebView2** (pre-installed on Windows 11).

```powershell
git clone https://github.com/UnnamedPeople-Chin/ScrollForge.git
cd ScrollForge
npm install
npm run tauri dev
```

Build Windows installers (`.msi` / `.exe` NSIS):

```powershell
npm run tauri build
```

## Verification Commands

```powershell
# Frontend typecheck, lint, unit/UI tests, and Vite bundle
npx tsc --noEmit && npm run lint && npm test && npm run build

# Rust tests and strict Clippy check
cd src-tauri
cargo test && cargo clippy -- -D warnings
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
