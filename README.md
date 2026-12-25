<div align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="ScrollForge Logo" width="124" />
  <h1>ScrollForge</h1>
  <p><strong>Windows scrolling screenshot capture, Rust auto-stitching, and non-destructive annotation studio.</strong></p>

  <p>
    <img src="https://img.shields.io/badge/version-0.5.15-84cc16?style=flat-square&labelColor=18181b" alt="Version 0.5.15" />
    <img src="https://img.shields.io/badge/platform-Windows%2010%20%2F%2011-0078d4?style=flat-square&labelColor=18181b" alt="Windows 10 and 11" />
    <img src="https://img.shields.io/badge/framework-Tauri%20v2-ffc131?style=flat-square&logo=tauri&logoColor=white&labelColor=18181b" alt="Tauri v2" />
    <img src="https://img.shields.io/badge/backend-Rust%202021-ea580c?style=flat-square&logo=rust&logoColor=white&labelColor=18181b" alt="Rust" />
    <img src="https://img.shields.io/badge/frontend-React%2019%20%2B%20TS-0284c7?style=flat-square&logo=react&logoColor=white&labelColor=18181b" alt="React 19 and TypeScript" />
    <img src="https://img.shields.io/badge/styling-Tailwind%20CSS%20v4-38bdf8?style=flat-square&logo=tailwindcss&logoColor=white&labelColor=18181b" alt="Tailwind CSS v4" />
    <img src="https://img.shields.io/badge/design-Figma-a855f7?style=flat-square&logo=figma&logoColor=white&labelColor=18181b" alt="Figma" />
    <img src="https://img.shields.io/badge/license-MIT-22c55e?style=flat-square&labelColor=18181b" alt="MIT License" />
  </p>

  <p>
    <a href="#executive-summary">Executive Summary</a> ·
    <a href="#visual-previews">Visual Previews</a> ·
    <a href="#key-features">Key Features</a> ·
    <a href="#system-architecture--tech-stack">Architecture &amp; Stack</a> ·
    <a href="#project-structure">Project Structure</a> ·
    <a href="#getting-started">Getting Started</a> ·
    <a href="#keyboard-shortcuts">Shortcuts</a> ·
    <a href="#team--credits">Credits</a>
  </p>

  <p><sub>Earlier Python v0.1 prototype is archived on branch <a href="https://github.com/UnnamedPeople-Chin/ScrollForge/tree/python-v0.1"><code>python-v0.1</code></a> (<code>v0.1.0-python</code>).</sub></p>
</div>

## Executive Summary

Capturing long chats, documentation pages, or multi-screen desktop views on Windows often fails with generic stitchers. Apps with fixed wallpapers, sticky top bars, floating scroll-to-bottom buttons, and animated stickers confuse overlap matching and produce duplicated screens or torn text.

ScrollForge runs quietly in the Windows system tray as a native desktop app built with Tauri v2. It isolates captured windows from its own capture overlay using Win32 display affinity, aligns scrolled frames in Rust by masking out stationary backgrounds and chrome, opens the stitched result in a non-destructive React canvas editor, and exports images or multi-page PDFs locally with zero cloud dependency.

## Visual Previews

<div align="center">
  <a href="https://www.jizdanyr.my.id/scrollforge">
    <img src="docs/film-poster.jpg" alt="ScrollForge film: one long captured chat hanging down seven floors of a stairwell" width="100%" />
  </a>
  <br />
  <em><a href="https://www.jizdanyr.my.id/scrollforge">Watch the film (1:45)</a>: one chat captured from top to bottom, then marked up, covered, and saved.</em>
</div>

<br />

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/capture-picker.png" alt="Capture bar with the Support chat window outlined" width="100%" />
      <br />
      <em>Capture bar: pick a region, a window, or a full screen, then <code>Scroll</code>, <code>Snap</code>, or <code>OCR</code>.</em>
    </td>
    <td width="50%" align="center">
      <img src="docs/studio-dark.png" alt="Studio in the dark theme with a covered card number, an arrow, a note, and a highlight" width="100%" />
      <br />
      <em>Dark Studio on a stitched 1800 x 9800 px chat: solid cover, arrow, text, and highlighter.</em>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/studio-light.png" alt="The same capture in the light Studio theme" width="100%" />
      <br />
      <em>Light Studio with the same capture. The theme choice is saved.</em>
    </td>
    <td width="50%" align="center">
      <img src="docs/extract-text.png" alt="Extracted Text window showing three lines read from the capture" width="100%" />
      <br />
      <em><code>Extract Text (OCR)</code> reads the selected area offline and copies it to the clipboard.</em>
    </td>
  </tr>
</table>

## Key Features

### Capture & System Tray
- **Tray-first single instance & custom animated tray popover:** Launches cleanly into the Windows notification tray via `tauri-plugin-single-instance`, with a custom theme-synced animated tray popover positioned outside the taskbar/icon area and a configurable tray icon left-click action (`Open menu`, `Capture`, or `Open Studio`).
- **Global capture hotkeys & Windows shortcut takeover:** Dedicated rebindable global shortcuts for Scroll Capture (`F9`), Snap Capture (`F8`), and Quick OCR (`Ctrl+Alt+O`), optional opt-in `Win+Shift+S` and `PrintScreen` takeover for Snap mode without breaking `Win+S` Windows Search, plus a Quick Copy floating toast with one-click Edit, Pin, OCR, and Save.
- **Capture-invisible overlay:** Applies `WDA_EXCLUDEFROMCAPTURE` (with `GetWindowDisplayAffinity` verification) plus smart HUD placement (`place_hud`) so borders and controls never leak into frames.
- **Manual and Auto Scroll modes:** Supports self-paced manual scrolling (auto-captures as the viewport settles) and automated Win32 `SendInput` wheel scrolling with configurable speed (`Slow`, `Normal`, `Fast`) and a downward/upward direction toggle.

### Rust Auto-Stitcher
- **Two-stage overlap matching:** Runs coarse-to-fine Normalized Cross-Correlation (`NCC`) followed by foreground RGB MAE verification, while excluding DPI-scaled right-edge scrollbars and static left navigation sidebars.
- **Fixed-wallpaper and animated-widget handling:** Estimates fixed chat wallpapers across deduplicated distinct frames (`estimate_static_background`) so apps like WhatsApp stitch strictly on moving messages while keeping zebra-striped code editors and tables fast via unmasked-first matching.
- **Clean seam merging:** Detects and removes sticky top headers and bottom toolbars, skips idle or backward-scrolled frames, and overwrites bottom overlap margins (`TOP_PILL_GUARD = 48`, `MAX_BOTTOM_OVERWRITE = 120`) to erase repeated floating scroll-to-bottom buttons.
- **Interactive seam review & manual adjustments:** Reverses upward captures, enforces a `30,000 px` height guard, and opens a **Seams** panel where you can jump to seams, nudge overlaps (`-4 px` / `+4 px`), or drop mismatched frames and restitch.

### Non-Destructive Canvas Studio & Offline OCR
- **Annotation tools:** Includes `Select` (move and delete), `Pan`, non-destructive `Crop`, offline `Extract Text (OCR)`, `Blur` (`Pixelate`, `Smooth`, `Frosted`, or `Solid`, as a rectangle or ellipse, editable after placing), `Highlight`, inline `Text` (`Shift+Enter` for multiline), freehand `Pen`, batch-undo `Eraser`, and `Shapes` (`Rectangle`, `Ellipse`, `Arrow`, `Line`).
- **Windows Native OCR:** Extracts text offline via `Windows.Media.Ocr` from either the full composite (`Ctrl+Shift+T`) or a dragged selection marquee (`O`), handling tall captures in overlapping vertical tiles and auto-copying recognized text to your clipboard.
- **History & viewport navigation:** Keeps up to 12 **Recent Captures** with thumbnails across the landing grid and header **Recent** menu, maintains 100 `Undo`/`Redo` steps, pointer capture during active strokes, preset zoom (`Fit`, `100%`, zoom in/out), OS file drag-and-drop, and clipboard paste (`Ctrl+V`).
- **Settings, custom hotkeys & Smart Auto-Updater:** Configures default export folder, auto-scroll speed, stitch sensitivity, Windows startup launch, rebindable global capture hotkeys, dark/light theme (`Ctrl+,`), Keyboard Shortcuts sheet (`?` / `Ctrl+/`), periodic background update checks with silent download staging (`Auto-download` / `Notify only` / `Manual`), and an automatic **What's New** changelog dialog after updates with full offline release history.

### Export & Local Workflow
- **Multi-format, AI-ready Copy & Pin to Screen:** Exports stitched composites to `PNG`, `JPG`, `WebP`, or `BMP`, copies directly to the Windows clipboard (`Ctrl+C`), quick-copies saved `PNG` or `Paginated A4 PDF` paths (`Ctrl+Shift+C`), copies lossless files via Windows `CF_HDROP`, auto-splits tall captures into overlapping `1600 px` HD PNG slices (paths or attachable files) for AI chats, or opens a floating always-on-top **Pin to Screen** reference window (`Ctrl+Shift+P`).
- **Batch export (`Save All`):** Saves the final stitched image alongside every numbered raw frame from the capture session in one step.
- **Pure-Rust PDF writer:** Generates **Continuous** PDFs (automatically splitting tall documents past the 14,400 pt PDF page ceiling without downscaling) or **Paginated A4** documents (`Ctrl+E`).
- **Organized default directory & fluent studio motion:** Defaults exports to `Pictures\ScrollForge`, attaches **Copy path** and **Show in folder** actions inside export toasts, and uses reduced-motion-aware sliding indicators, icon cross-fades, and enter/exit transitions across menus, modals, seams, and toasts.

## System Architecture & Tech Stack

```mermaid
flowchart LR
  Tray["System Tray / Hotkeys (F9 Scroll, F8 Snap, Win+Shift+S, Ctrl+Alt+O OCR)"] --> Overlay["Region Selector & HUD (OverlayViews.tsx)"]
  Overlay --> Capture["Win32 Capture (capture.rs)"]
  Capture --> Stitcher["Rust Stitcher (stitcher.rs)"]
  Stitcher --> Studio["Canvas Studio & History (CanvasStage.tsx)"]
  Studio --> Exporter["Exporter & Windows OCR (exporter.rs, ocr.rs)"]
  Exporter --> Outputs["PNG / JPG / PDF / Clipboard Text"]
```

| Layer | Technology | Role in ScrollForge |
|---|---|---|
| **Frontend UI** | `React 19`, `TypeScript 5.8`, `Tailwind CSS v4`, `Vite 7` | Canvas studio, annotation tools, zoom controls, HUD overlay, and toast feedback |
| **App Framework** | `Tauri v2` (`tray-icon`, `dialog`, `updater`, `process`, `single-instance`) | Native tray lifecycle, IPC command bridge (`commands/mod.rs`), signed updates, and OS dialogs |
| **Core Backend** | `Rust 2021`, `image 0.25`, `arboard 3`, `serde` | Overlap stitching, image compositing, local capture history cache, clipboard I/O, and pure-Rust PDF generation |
| **Windows Native APIs** | `windows 0.58` (Win32 GDI, `SendInput`, `RegisterHotKey`, DWM, HiDPI, `Windows.Media.Ocr`) | Multi-monitor frame capture, wheel injection, live hotkey rebinding, `WDA_EXCLUDEFROMCAPTURE`, and offline OCR |
| **Local Persistence** | Local JSON (`settings.rs`, `history.rs`) + `Pictures\ScrollForge` | Stores theme, hotkeys, preferences, recent capture index, and exports locally on disk |
| **Design & Verification** | `Figma`, `Vitest`, `Testing Library`, `ESLint`, `cargo test`, `clippy` | UI specification, frontend specs, and Rust unit/integration suite |
| **Distribution** | `NSIS (.exe)` & `WiX (.msi)` via `tauri build` | Standalone Windows x64 installers |

## Project Structure

```text
ScrollForge/
├── src/                        # React + TypeScript + Tailwind v4 studio UI
│   ├── __tests__/              # Vitest + Testing Library unit and UI specs
│   ├── components/             # HeaderBar, ToolDock, OptionsBar, CanvasStage, OverlayViews, SettingsModal, ShortcutsModal, WhatsNewModal, OcrModal, SeamsPanel, EmptyState, Toast, StatusFooter
│   ├── data/                   # Single-source-of-truth changelog.json release notes
│   ├── lib/                    # Non-destructive documentModel, hotkey parser, changelog helpers, SVG icons, typed Tauri IPC wrapper
│   ├── types/                  # Shared studio, stitcher, OCR, history, and annotation TypeScript definitions
│   ├── App.tsx                 # Studio state machine, shortcuts, export, OCR & update wiring
│   └── index.css               # Theme tokens, light/dark variables, motion transitions
├── src-tauri/                  # Tauri v2 Rust core and Windows integration
│   ├── icons/                  # App tray and installer icon assets
│   ├── tauri.conf.json         # Window, bundle (NSIS/MSI), updater public key, and app metadata
│   └── src/
│       ├── commands/mod.rs     # #[tauri::command] IPC endpoints and capture orchestration
│       ├── capture.rs          # Multi-monitor GDI capture, live hotkey rebind, SendInput auto-scroll
│       ├── ocr.rs              # Tiled offline Windows.Media.Ocr engine integration
│       ├── history.rs          # Recent captures thumbnail cache and JSON index
│       ├── stitcher.rs         # NCC matcher, wallpaper masking, idle/button handling
│       ├── exporter.rs         # PNG/JPG/WebP/BMP, Save All batching, image/text clipboard, PDF writer
│       ├── settings.rs         # Local JSON theme, hotkey parser/validator & preferences persistence
│       └── state.rs            # Thread-safe capture phase and session state management
├── docs/                       # PRD, prototype HTML, and verified UI screenshots
├── package.json                # Frontend dependencies and Vite / Vitest scripts
└── LICENSE                     # MIT License
```

## Getting Started

### Prerequisites
- **OS:** Windows 10 or Windows 11 (x64) with Microsoft Edge WebView2 Runtime
- **Node.js:** `v20+` and `npm`
- **Rust:** Stable MSVC toolchain (`rustup` + Visual Studio C++ Build Tools)

### Clone, Run, and Build

```powershell
# 1. Clone the repository
git clone https://github.com/UnnamedPeople-Chin/ScrollForge.git
cd ScrollForge

# 2. Install frontend dependencies
npm install

# 3. Run in development mode (opens in system tray)
npm run tauri dev

# 4. Build release executable and Windows installers (.exe / .msi)
npm run tauri build
```

Built installers are output under:
- `src-tauri/target/release/scrollforge.exe`
- `src-tauri/target/release/bundle/nsis/ScrollForge_0.5.15_x64-setup.exe`
- `src-tauri/target/release/bundle/msi/ScrollForge_0.5.15_x64_en-US.msi`

### Verification Commands

```powershell
# Frontend typecheck, lint, tests, and bundle
npx tsc --noEmit && npm run lint && npm test && npm run build

# Rust tests and strict Clippy check
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `F9` / `F8` / `Ctrl+Alt+O` (rebindable) | Start Scroll Capture / Snap Capture / Quick OCR |
| `Win+Shift+S` / `PrintScreen` (opt-in) | Take over Windows Snipping Tool for Snap Capture |
| `Esc` (x2) or `Right-Click` | Cancel active capture |
| `Ctrl+,` / `Ctrl+Shift+P` | Open Settings / Pin image to screen |
| `Ctrl+O` / `Ctrl+V` | Open image file / Paste clipboard image |
| `V` / `H` / `C` / `O` / `B` | Select / Pan / Crop / Extract Text (OCR) / Blur |
| `M` / `T` / `P` / `E` / `R` | Highlight / Text / Pen / Eraser / Shapes |
| `Ctrl+Shift+T` | Extract all text (Windows OCR) |
| `Ctrl+Z` / `Ctrl+Y` | Undo / Redo |
| `Ctrl+S` / `Ctrl+Shift+S` | Save composite image / Save All (stitched + raw frames) |
| `Ctrl+C` / `Ctrl+Shift+C` / `Ctrl+E` | Copy image / Quick-save & copy PNG path / Export continuous PDF |
| `Ctrl++` / `Ctrl+-` / `Ctrl+0` | Zoom in / Zoom out / Fit to viewport |

## Contributing

Bug reports, ideas and pull requests are welcome, in English or Indonesian. [CONTRIBUTING.md](CONTRIBUTING.md) explains the branches, commits and checks. Report security problems privately, as [SECURITY.md](SECURITY.md) describes.

## Team & Credits

<table>
  <tr>
    <td align="center">
      <a href="https://github.com/UnnamedPeople-Chin">
        <img src="https://github.com/UnnamedPeople-Chin.png?size=96" width="76" alt="Jizdan Yuflikh Rachmat" />
        <br />
        <sub><b>Jizdan Yuflikh Rachmat</b></sub>
      </a>
      <br />
      <sub>Creator &amp; Maintainer (<code>@UnnamedPeople-Chin</code>)</sub>
    </td>
  </tr>
</table>

Licensed under the [MIT License](LICENSE).
