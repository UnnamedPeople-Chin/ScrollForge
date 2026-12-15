import type {
  AiSlicesCopyMode,
  AiSlicesResult,
  AppSettings,
  CaptureActionMode,
  CaptureCompletedPayload,
  CaptureProgressPayload,
  ImagePayload,
  OcrExtractResult,
  PdfMode,
  QuickCopyMode,
  QuickExportFormat,
  QuickExportResult,
  QuickToastAction,
  QuickToastPayload,
  RecentCaptureEntry,
  SelectionPayload,
  SelectorBackdropPayload,
  SessionFramesMeta,
  TrayAction,
  TrayMenuStatePayload,
  UpdateInfo,
} from "../types/studio";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export async function listenEvent<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<T>(event, (ev) => handler(ev.payload));
  return unlisten;
}

export async function getSettings(): Promise<AppSettings> {
  if (!isTauriRuntime()) {
    const saved = typeof localStorage !== "undefined" ? localStorage.getItem("scrollforge_theme") : null;
    return {
      theme: saved === "light" ? "light" : "dark",
      default_export_dir: null,
      stitch_min_confidence: 0.78,
      auto_scroll_speed: "normal",
      tray_click_action: "menu",
      launch_on_startup: false,
      capture_hotkey: "F9",
      capture_hotkey_alt: "F8",
      ocr_hotkey: "Ctrl+Alt+O",
      replace_win_shift_s: false,
      replace_print_screen: false,
      snap_after_capture: "studio",
      check_updates_on_startup: true,
      auto_update_mode: "auto_download",
    };
  }
  return tauriInvoke<AppSettings>("get_settings");
}

export async function updateSettings(settings: AppSettings): Promise<AppSettings> {
  clearCachedExportDir();
  if (!isTauriRuntime()) {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("scrollforge_theme", settings.theme);
    }
    return settings;
  }
  return tauriInvoke<AppSettings>("update_settings", { settings });
}

function buildMockSelectorBackdrop(): SelectorBackdropPayload {
  const width = 1920;
  const height = 1080;
  const canvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
  let b64 = "";
  if (canvas) {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const grad = ctx.createLinearGradient(0, 0, width, height);
      grad.addColorStop(0, "#101610");
      grad.addColorStop(1, "#090B08");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);

      // Left background editor window
      ctx.fillStyle = "#181C16";
      ctx.fillRect(60, 70, 920, 890);
      ctx.strokeStyle = "#313A28";
      ctx.lineWidth = 2;
      ctx.strokeRect(60, 70, 920, 890);
      ctx.fillStyle = "#22291D";
      ctx.fillRect(60, 70, 920, 42);
      ctx.fillStyle = "#B9C79E";
      ctx.fillRect(100, 148, 360, 18);
      ctx.fillStyle = "#2A3323";
      ctx.fillRect(100, 186, 820, 140);
      ctx.fillRect(100, 346, 820, 220);

      // Front focused app window
      ctx.fillStyle = "#141812";
      ctx.fillRect(740, 150, 1080, 790);
      ctx.strokeStyle = "#4A5934";
      ctx.lineWidth = 2;
      ctx.strokeRect(740, 150, 1080, 790);
      ctx.fillStyle = "#1E2519";
      ctx.fillRect(740, 150, 1080, 44);
      ctx.fillStyle = "#C9F31D";
      ctx.fillRect(772, 166, 12, 12);
      ctx.fillStyle = "#F6FFD9";
      ctx.fillRect(780, 228, 420, 22);
      ctx.fillStyle = "#252E1E";
      ctx.fillRect(780, 276, 980, 180);
      ctx.fillRect(780, 476, 980, 240);

      // Simulated Windows taskbar
      ctx.fillStyle = "#0F120D";
      ctx.fillRect(0, 1032, width, 48);
      ctx.fillStyle = "#2A3222";
      ctx.fillRect(820, 1044, 280, 24);
      const dataUrl = canvas.toDataURL("image/png");
      b64 = dataUrl.replace(/^data:image\/png;base64,/, "");
    }
  }
  return {
    image_base64: b64,
    bounds: { x: 0, y: 0, width, height },
    windows: [
      {
        hwnd: 2001,
        title: "ScrollForge Docs - Visual Studio Code",
        rect: { x: 740, y: 150, width: 1080, height: 790 },
      },
      {
        hwnd: 2002,
        title: "GitHub - UnnamedPeople-Chin/ScrollForge",
        rect: { x: 60, y: 70, width: 920, height: 890 },
      },
    ],
    monitors: [
      {
        index: 1,
        name: "Display 1",
        is_primary: true,
        rect: { x: 0, y: 0, width, height },
        scale_factor: 1,
      },
    ],
    last_region: { x: 320, y: 180, width: 880, height: 560 },
  };
}

export async function beginRegionSelection(mode?: CaptureActionMode): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error("Screen capture requires the ScrollForge desktop window.");
  }
  await tauriInvoke<void>("begin_region_selection", mode ? { mode } : {});
}

export async function delayRegionSelection(delaySecs: number): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>("delay_region_selection", { delaySecs });
}

export async function getSelectorBackdrop(): Promise<SelectorBackdropPayload> {
  if (!isTauriRuntime()) {
    return buildMockSelectorBackdrop();
  }
  return tauriInvoke<SelectorBackdropPayload>("get_selector_backdrop");
}

export async function cancelCapture(): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>("cancel_capture");
}

export async function startScrollCapture(selection: SelectionPayload): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>("start_scroll_capture", { selection });
}

export async function instantCaptureRegion(
  selection: SelectionPayload,
): Promise<CaptureCompletedPayload> {
  if (!isTauriRuntime()) {
    throw new Error("Instant screen capture requires the ScrollForge desktop window.");
  }
  return tauriInvoke<CaptureCompletedPayload>("instant_capture_region", { selection });
}

export async function quickOcrRegion(selection: SelectionPayload): Promise<OcrExtractResult> {
  if (!isTauriRuntime()) {
    throw new Error("Quick OCR requires the ScrollForge desktop window.");
  }
  return tauriInvoke<OcrExtractResult>("quick_ocr_region", { selection });
}

export async function getQuickToastState(): Promise<QuickToastPayload | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  return tauriInvoke<QuickToastPayload | null>("get_quick_toast_state");
}

export async function closeQuickToast(): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>("close_quick_toast");
}

export async function runQuickToastAction(
  action: QuickToastAction,
): Promise<QuickToastPayload | null> {
  if (!isTauriRuntime()) return null;
  return tauriInvoke<QuickToastPayload | null>("run_quick_toast_action", { action });
}

export async function takeLatestCapture(): Promise<CaptureCompletedPayload | null> {
  if (!isTauriRuntime()) return null;
  return tauriInvoke<CaptureCompletedPayload | null>("take_latest_capture");
}

export async function getCaptureStatus(): Promise<CaptureProgressPayload> {
  return tauriInvoke<CaptureProgressPayload>("get_capture_status");
}

export async function setAutoScroll(enabled: boolean): Promise<CaptureProgressPayload> {
  return tauriInvoke<CaptureProgressPayload>("set_auto_scroll", { enabled });
}

export async function setAutoScrollDirection(up: boolean): Promise<CaptureProgressPayload> {
  return tauriInvoke<CaptureProgressPayload>("set_auto_scroll_direction", { up });
}

export async function manualSnap(): Promise<CaptureProgressPayload> {
  return tauriInvoke<CaptureProgressPayload>("manual_snap");
}

export async function finishScrollCapture(): Promise<CaptureCompletedPayload> {
  return tauriInvoke<CaptureCompletedPayload>("finish_scroll_capture");
}

export async function openImageFile(path: string): Promise<ImagePayload> {
  if (!isTauriRuntime()) {
    throw new Error("Opening files by path requires the desktop runtime.");
  }
  return tauriInvoke<ImagePayload>("open_image_file", { path });
}

export async function openImageDialog(): Promise<ImagePayload | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    multiple: false,
    filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "bmp"] }],
  });
  if (!selected || Array.isArray(selected)) return null;
  return openImageFile(selected);
}

export async function pasteClipboardImage(): Promise<ImagePayload> {
  if (!isTauriRuntime()) {
    throw new Error("Clipboard paste requires the desktop runtime or drag-drop an image.");
  }
  return tauriInvoke<ImagePayload>("paste_clipboard_image");
}

let cachedExportDir: string | null | undefined;

export function clearCachedExportDir(): void {
  cachedExportDir = undefined;
}

export async function pickExportDirDialog(defaultPath?: string | null): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    directory: true,
    multiple: false,
    defaultPath: defaultPath ?? undefined,
  });
  if (!selected || Array.isArray(selected)) return null;
  return selected;
}

export async function pinCompositeImage(
  pngBase64: string,
  width: number,
  height: number,
  filename: string,
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error("Pin to screen requires the desktop runtime.");
  }
  return tauriInvoke<string>("pin_composite_image", { pngBase64, width, height, filename });
}

export async function getPinnedImage(id: string): Promise<ImagePayload> {
  if (!isTauriRuntime()) {
    throw new Error("Pinned image requires the desktop runtime.");
  }
  return tauriInvoke<ImagePayload>("get_pinned_image", { id });
}

export async function getSessionFramesMeta(): Promise<SessionFramesMeta> {
  if (!isTauriRuntime()) {
    return { total_frames: 0, dropped_indices: [], overlap_nudges: {} };
  }
  return tauriInvoke<SessionFramesMeta>("get_session_frames_meta");
}

export async function restitchSession(
  droppedIndices: number[],
  overlapNudges: Record<number, number>,
): Promise<CaptureCompletedPayload> {
  if (!isTauriRuntime()) {
    throw new Error("Re-stitching requires the desktop runtime.");
  }
  return tauriInvoke<CaptureCompletedPayload>("restitch_session", {
    droppedIndices,
    overlapNudges,
  });
}

export async function getDefaultExportDir(): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  if (cachedExportDir !== undefined) {
    return cachedExportDir;
  }
  try {
    const dir = await tauriInvoke<string>("get_default_export_dir");
    cachedExportDir = dir;
    return dir;
  } catch {
    return null;
  }
}

export async function revealInFolder(path: string): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await tauriInvoke<void>("reveal_in_folder", { path });
}

export async function saveCompositeDialog(
  pngBase64: string,
  defaultName: string,
): Promise<string | null> {
  if (!isTauriRuntime()) {
    const link = document.createElement("a");
    link.href = `data:image/png;base64,${pngBase64}`;
    link.download = defaultName;
    link.click();
    return defaultName;
  }
  const dir = await getDefaultExportDir();
  let defaultPath = defaultName;
  if (dir) {
    const { join } = await import("@tauri-apps/api/path");
    defaultPath = await join(dir, defaultName);
  }
  const { save } = await import("@tauri-apps/plugin-dialog");
  const path = await save({
    defaultPath,
    filters: [
      { name: "PNG Image", extensions: ["png"] },
      { name: "JPEG Image", extensions: ["jpg", "jpeg"] },
      { name: "WebP Image", extensions: ["webp"] },
    ],
  });
  if (!path) return null;
  return tauriInvoke<string>("save_composite_image", { pngBase64, path });
}

export async function saveAllFramesDialog(
  pngBase64: string,
  prefix: string,
): Promise<{ count: number; dir: string } | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const defaultPath = await getDefaultExportDir();
  const { open } = await import("@tauri-apps/plugin-dialog");
  const dir = await open({
    directory: true,
    multiple: false,
    defaultPath: defaultPath ?? undefined,
  });
  if (!dir || Array.isArray(dir)) return null;
  const count = await tauriInvoke<number>("save_all_frames", { pngBase64, dir, prefix });
  return { count, dir };
}

export async function copyCompositeImage(pngBase64: string): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error("Clipboard copy requires the desktop runtime.");
  }
  await tauriInvoke<void>("copy_composite_image", { pngBase64 });
}

export async function quickExportAndCopy(
  pngBase64: string,
  filename: string,
  format: QuickExportFormat,
  copyMode: QuickCopyMode,
): Promise<QuickExportResult> {
  if (!isTauriRuntime()) {
    throw new Error("Quick file export requires the ScrollForge desktop app.");
  }
  return tauriInvoke<QuickExportResult>("quick_export_and_copy", {
    pngBase64,
    filename,
    format,
    copyMode,
  });
}

export async function exportAiSlicesAndCopy(
  pngBase64: string,
  filename: string,
  copyMode: AiSlicesCopyMode,
): Promise<AiSlicesResult> {
  if (!isTauriRuntime()) {
    throw new Error("Quick file export requires the ScrollForge desktop app.");
  }
  return tauriInvoke<AiSlicesResult>("export_ai_slices_and_copy", {
    pngBase64,
    filename,
    copyMode,
  });
}

export async function exportCompositePdfDialog(
  pngBase64: string,
  defaultName: string,
  mode: PdfMode,
): Promise<string | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const pdfName = defaultName.replace(/\.[^.]+$/, "") + ".pdf";
  const dir = await getDefaultExportDir();
  let defaultPath = pdfName;
  if (dir) {
    const { join } = await import("@tauri-apps/api/path");
    defaultPath = await join(dir, pdfName);
  }
  const { save } = await import("@tauri-apps/plugin-dialog");
  const path = await save({
    defaultPath,
    filters: [{ name: "PDF Document", extensions: ["pdf"] }],
  });
  if (!path) return null;
  return tauriInvoke<string>("export_composite_pdf", { pngBase64, path, mode });
}

export async function extractImageText(pngBase64: string): Promise<OcrExtractResult> {
  if (!isTauriRuntime()) {
    throw new Error("Windows Native OCR requires the ScrollForge desktop app.");
  }
  return tauriInvoke<OcrExtractResult>("extract_image_text", { pngBase64 });
}

export async function copyTextToClipboard(text: string): Promise<void> {
  if (!isTauriRuntime()) {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    throw new Error("Clipboard text copy requires the desktop runtime or secure browser context.");
  }
  await tauriInvoke<void>("copy_text_to_clipboard", { text });
}

export async function getRecentCaptures(): Promise<RecentCaptureEntry[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return tauriInvoke<RecentCaptureEntry[]>("get_recent_captures");
}

export async function removeRecentCapture(id: string): Promise<RecentCaptureEntry[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return tauriInvoke<RecentCaptureEntry[]>("remove_recent_capture", { id });
}

export async function clearRecentCaptures(): Promise<void> {
  if (!isTauriRuntime()) {
    return;
  }
  await tauriInvoke<void>("clear_recent_captures");
}

export async function getAppVersion(): Promise<string> {
  if (!isTauriRuntime()) {
    return "0.5.12";
  }
  try {
    const { getVersion } = await import("@tauri-apps/api/app");
    return await getVersion();
  } catch {
    return "0.5.12";
  }
}

export async function showStudioWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await tauriInvoke<void>("show_main_studio");
  } catch {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      await win.show();
      await win.setFocus();
    } catch {
      // Ignore if window cannot be focused in background session.
    }
  }
}

export async function getTrayMenuState(): Promise<TrayMenuStatePayload> {
  if (!isTauriRuntime()) {
    const saved =
      typeof localStorage !== "undefined" ? localStorage.getItem("scrollforge_theme") : null;
    return {
      seq: 1,
      direction: "up",
      theme: saved === "light" ? "light" : "dark",
      capture_hotkey: "F9",
      capture_hotkey_alt: "F8",
      ocr_hotkey: "Ctrl+Alt+O",
      replace_win_shift_s: false,
      replace_print_screen: false,
      version: "0.5.12",
      update_version: null,
      update_ready: false,
    };
  }
  return tauriInvoke<TrayMenuStatePayload>("get_tray_menu_state");
}

export async function setTrayUpdateStatus(
  version: string | null,
  ready: boolean,
): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>("set_tray_update_status", { version, ready });
}

export async function closeTrayMenu(): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>("close_tray_menu");
}

export async function runTrayAction(action: TrayAction): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke<void>("run_tray_action", { action });
}

export async function openReleasesPage(): Promise<void> {
  const url = "https://github.com/UnnamedPeople-Chin/ScrollForge/releases";
  if (!isTauriRuntime()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await tauriInvoke<void>("open_releases_page");
}

export interface UpdateCheckHandle {
  info: UpdateInfo;
  download: (onProgress: (percent: number | null) => void) => Promise<void>;
  install: () => Promise<void>;
  downloadAndInstall: (onProgress: (percent: number | null) => void) => Promise<void>;
  close: () => Promise<void>;
}

export async function checkAppUpdate(): Promise<UpdateCheckHandle | null> {
  if (!isTauriRuntime()) {
    throw new Error("Automatic updates require the installed ScrollForge desktop app.");
  }
  const { check } = await import("@tauri-apps/plugin-updater");
  const update = await check({ timeout: 15000 });
  if (!update) return null;

  const trackProgress = (
    onProgress: (percent: number | null) => void,
  ): ((ev: { event: string; data?: { contentLength?: number; chunkLength?: number } }) => void) => {
    let downloaded = 0;
    let total = 0;
    return (ev) => {
      if (ev.event === "Started") {
        total = ev.data?.contentLength ?? 0;
        onProgress(total > 0 ? 0 : null);
      } else if (ev.event === "Progress") {
        downloaded += ev.data?.chunkLength ?? 0;
        onProgress(total > 0 ? Math.min(100, Math.round((downloaded * 100) / total)) : null);
      } else if (ev.event === "Finished") {
        onProgress(100);
      }
    };
  };

  const relaunchAfterInstall = async () => {
    try {
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch {
      // On Windows NSIS installs, the installer restarts/exits automatically.
    }
  };

  return {
    info: {
      version: update.version,
      body: update.body ?? null,
      date: update.date ?? null,
    },
    download: async (onProgress) => {
      await update.download(trackProgress(onProgress));
    },
    install: async () => {
      await update.install({ restartAfterInstall: true });
      await relaunchAfterInstall();
    },
    downloadAndInstall: async (onProgress) => {
      await update.downloadAndInstall(trackProgress(onProgress), {
        restartAfterInstall: true,
      });
      await relaunchAfterInstall();
    },
    close: async () => {
      await update.close().catch(() => {});
    },
  };
}
