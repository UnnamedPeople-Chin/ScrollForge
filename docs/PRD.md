# PRD: ScrollForge

> Product Requirements Document (MVP - Tauri v2 Rebuild)

## 1. Tujuan & Ringkasan Masalah

Pengguna Windows sering kesulitan menangkap konten layar yang panjang (seperti halaman web, chat panjang, atau log aplikasi) karena keterbatasan tinggi layar serta kebutuhan menyensor dan memberi anotasi sebelum dibagikan. ScrollForge menyediakan aplikasi desktop Windows lokal yang ringan untuk mengambil *scrolling screenshot* multi-monitor, menggabungkan frame secara otomatis dengan deteksi *sticky header/footer* dan *scroll gap*, serta mengedit anotasi secara non-destruktif tanpa bergantung pada layanan cloud.

## 2. Target Pengguna

- **QA Engineer & Developer:** Membutuhkan bukti visual bug report berupa tangkapan halaman penuh atau log konsol yang utuh.
- **Content Creator & Technical Writer:** Perlu menangkap tutorial UI, chat, atau dokumentasi panjang lalu menyensor dan memberi anotasi sebelum dipublikasikan.
- **Power User Windows:** Membutuhkan alternatif cepat dan privat untuk Snipping Tool dengan fitur stitching otomatis.

## 3. Fitur Utama & Alur Pengguna

1. **Capture Engine:** Seleksi area layar multi-monitor (`F9`), mendukung mode **Manual Scroll** (user scroll sendiri, aplikasi otomatis menangkap saat stabil) dan **Auto Scroll** (simulasi input wheel otomatis), dengan eksklusi overlay HUD dari capture (`WDA_EXCLUDEFROMCAPTURE`). Mendukung juga Open Image dan Paste Clipboard.
2. **Auto-Stitching & Seam Review:** Algoritma *template matching* untuk mendeteksi overlap vertikal antar frame (mengecualikan area scrollbar), menghapus duplikasi sticky header/footer, menyatukan frame menjadi satu kanvas kontinu, serta menandai *scroll gap* untuk ditinjau di mode **Seams**.
3. **Annotation Editor & OCR (Non-Destruktif):** Alat `Select` (pindah/hapus), `Pan`, `Crop`, `Extract Text (OCR)` lokal via `Windows.Media.Ocr`, `Blur/Pixelate`, `Highlight`, `Text`, `Pen`, `Eraser`, dan `Shapes` (`Rectangle`, `Ellipse`, `Arrow`, `Line`) lengkap dengan riwayat `Undo`/`Redo`, kontrol zoom, serta toggle tema **Dark / Light**.
4. **Export, AI-Ready Copy, History & Update Service:** Ekspor ke `PNG`/`JPG`/`WebP`, simpan seluruh raw frame (`Save All`), salin gambar (`Ctrl+C`), quick-copy path PNG/PDF (`Ctrl+Shift+C`), salin file lossless via Windows `CF_HDROP`, auto-slice HD PNG (`1600 px`, overlap `60 px`) untuk AI chat, tombol ganda `Copy path` + `Show in folder` di toast ekspor, pin always-on-top, ekspor PDF (*Continuous* dan *Paginated A4*), riwayat tangkapan terakhir (*Recent Captures*), rebinding hotkey global, transisi studio adaptif (`prefers-reduced-motion`), dan pembaruan bertanda tangan dari GitHub Releases (`tauri-plugin-updater`).

```mermaid
graph TD
    A[Start Capture] --> B{Mode?}
    B -->|Manual| C[User Scrolls Screen]
    B -->|Auto| D[System Simulates Scroll]
    C --> E[Capture Frame N]
    D --> E
    E --> F[Template Matching Overlap]
    F --> G[Remove Sticky Header/Footer]
    G --> H[Merge to Canvas]
    H --> I{Done?}
    I -->|No| E
    I -->|Yes| J[Open Annotation Editor]
    J --> K[Apply Tools: Blur/Text/Crop/Shapes]
    K --> L[Export: PNG/Save All/Clipboard/PDF]
```

## 4. Batasan Scope (In-Scope MVP)

- Platform eksklusif Windows Desktop (via Tauri v2: Rust + React + TypeScript + Tailwind CSS).
- Deteksi overlap menggunakan *Template Matching* (bukan AI/ML berat).
- Penghapusan elemen statis (header/footer) berdasarkan perbandingan pixel antar frame.
- Editor mendukung anotasi non-destruktif dalam satu daftar datar dengan z-order (tanpa manajemen layer kompleks seperti grouping/blend modes).
- Ekspor PDF dalam dua mode: *Continuous* (satu halaman panjang) dan *Paginated* (A4 standar), berbasis gambar.
- Pengenalan teks offline lokal pada tangkapan layar maupun area pilihan menggunakan `Windows.Media.Ocr` bawaan Windows (tanpa API cloud eksternal).
- Penyimpanan konfigurasi aplikasi (tema Dark/Light, folder ekspor default, kecepatan auto-scroll, hotkey global custom, dan preferensi cek pembaruan) serta riwayat tangkapan terakhir dalam format JSON lokal.
- Pembaruan aplikasi bertanda tangan kriptografis melalui GitHub Releases (`tauri-plugin-updater`).
- Dukungan multi-monitor untuk seleksi area awal.

## 5. Apa yang Tidak Dibuat (Non-Goals)

- **Cloud Sync & Collaboration:** Tidak ada akun pengguna, sinkronisasi cloud, cloud AI OCR, atau fitur berbagi link.
- **Video/GIF Export:** Fokus hanya pada output gambar statis, ekstraksi teks lokal, dan dokumen PDF.
- **Advanced Image Editing:** Tidak ada filter warna tingkat lanjut, masking kompleks, atau integrasi plugin pihak ketiga.
- **Cross-Platform Support:** macOS dan Linux tidak didukung pada fase ini.
- **Real-time Streaming Capture:** Tidak ada fitur merekam video layar sambil scrolling.

## 6. Model Data Konsep

- **ProjectSession:** Entitas utama yang menyimpan metadata sesi capture (timestamp, konfigurasi monitor, arah scroll).
- **RawFrame:** Buffer gambar mentah hasil tangkapan layar individual beserta dimensi dan offset.
- **StitchedCanvas:** Hasil akhir gabungan gambar setelah stitching beserta posisi seam dan daftar *scroll gap*.
- **AnnotationItem:** Struktur data non-destruktif untuk menyimpan instruksi edit (`blur`, `highlight`, `text`, `pen`, `shape`) dan `cropRect` terpisah dari pixel asli.
- **AppSettings:** Konfigurasi lokal JSON (tema `dark`/`light`, folder ekspor default, sensitivitas stitch).
