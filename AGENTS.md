# AGENTS.md: ScrollForge

> Project Idea: Aplikasi desktop Windows bernama ScrollForge untuk mengambil scrolling screenshot panjang, menggabungkan frame secara otomatis (auto-stitching), dan mengedit anotasi secara lokal. Fitur utamanya meliputi seleksi area layar multi-monitor, mode manual scroll dan auto scroll, penggabungan gambar dengan deteksi scroll gap serta penghapusan sticky header/footer, editor non-destruktif (Select, Pan, Crop, Blur/pixelate, Highlight, Text, Pen, Eraser, Shapes, Undo/Redo), toggle tema Dark dan Light, serta ekspor ke PNG/JPG, batch raw frames, clipboard, dan PDF (continuous maupun paginated A4).

> Tech Stack: Tauri v2 (Rust + React + TypeScript + Tailwind CSS), Local Filesystem + JSON Settings, GitHub Releases (Windows MSI / NSIS Installer via GitHub Actions).

> Note: `CLAUDE.md` can import this file (`@AGENTS.md`) as the single source of truth.

## 1. Build, Test & Run Commands

- **Frontend / Node Install:** `npm install` (atau `pnpm install` jika memakai `pnpm-lock.yaml`)
- **Dev Server / Tauri App:** `npm run tauri dev` (atau `npm run dev` untuk frontend saja)
- **Build & Typecheck:** `npx tsc --noEmit && npm run build`
- **Frontend Test & Lint:** `npm test && npm run lint`
- **Rust Build & Check:** `cargo check && cargo build` (di `src-tauri/`)
- **Rust Test & Lint:** `cargo test && cargo clippy -- -D warnings` (di `src-tauri/`)

## 2. Code Conventions & Architecture

- Pisahkan tanggung jawab antar layer: React Canvas/UI (`src/`), Tauri IPC Command boundary (`src-tauri/src/commands/`), dan Rust Core Services (`capture`, `stitcher`, `exporter`, `settings`) agar mudah diuji secara terpisah.
- Validasi semua input/payload di batas Tauri Command (`#[tauri::command]`) dan kembalikan pesan error terstruktur yang jelas ke UI tanpa membocorkan panic internal.
- Gunakan penamaan file, tipe, dan variabel yang konsisten dengan struktur folder repository.
- Tulis kode ringkas, modular, dan hindari duplikasi logika (ekstrak helper jika pola berulang).
- Di Rust, hindari `.unwrap()` dan `.expect()` pada jalur produksi; propagasikan error secara eksplisit dengan `Result<T, E>` dan operator `?`.

## 3. Aturan Guardrails (Jangan Lakukan X)

- **Jangan kerjakan fitur di luar scope:** Selalu cek bagian *Batasan Scope* dan *Non-Goals* di `docs/PRD.md` sebelum menambah modul baru.
- **Jangan ubah tech stack atau arsitektur** yang sudah ditetapkan tanpa persetujuan eksplisit.
- **Jangan hardcode secret, API key, atau credential** di source code.
- **Jangan lewati validasi atau hapus test** hanya agar build terlihat hijau.
- **Jangan baca semua dokumen sekaligus:** Muat file di `docs/` secara *on-demand* hanya saat dibutuhkan task aktif.

## 4. Project Knowledge Index (Load On-Demand)

- **Product Requirements, Scope & Non-Goals:** Read `docs/PRD.md` when planning features, checking user flows, or verifying what is in-scope vs non-goals.
- **Design System & Color Tokens:** Read `DESIGN.md` when styling UI components, themes, or canvas states.
