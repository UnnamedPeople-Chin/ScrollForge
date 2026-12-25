import { useCallback, useEffect, useRef, useState } from "react";
import { CanvasStage } from "./components/CanvasStage";
import { EmptyState } from "./components/EmptyState";
import { HeaderBar } from "./components/HeaderBar";
import { INK_COLORS, OptionsBar } from "./components/OptionsBar";
import {
  CaptureCountdownView,
  CaptureHudView,
  PinnedWindowView,
  RegionBorderView,
  RegionSelectorView,
} from "./components/OverlayViews";
import { OcrModal, type OcrModalState } from "./components/OcrModal";
import { QuickToastView } from "./components/QuickToastView";
import { SeamsPanel } from "./components/SeamsPanel";
import { SettingsModal } from "./components/SettingsModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { StatusFooter } from "./components/StatusFooter";
import { ToastStack, type ToastItem } from "./components/Toast";
import { ToolDock } from "./components/ToolDock";
import { TrayMenuView } from "./components/TrayMenuView";
import { WhatsNewModal } from "./components/WhatsNewModal";
import {
  clearPendingUpdateMarker,
  detectPostUpdate,
  markPendingUpdateFrom,
  markVersionSeen,
  readPriorInstallMarker,
} from "./lib/changelog";
import {
  addAnnotation,
  applyCrop,
  clampZoom,
  carryEdits,
  createDocument,
  exportCompositePngBase64,
  exportRegionPngBase64,
  getActiveRect,
  getOutputSize,
  MAX_CANVAS_AREA,
  MAX_CANVAS_SIDE,
  pushSnapshot,
  redoDocument,
  removeAnnotations,
  removeAnnotationsBatch,
  translateAnnotation,
  updateBlur,
  undoDocument,
  zoomStep,
} from "./lib/documentModel";
import { isFullRect } from "./lib/cropHandles";
import { matchesHotkeyEvent } from "./lib/hotkeys";
import { useAnimatedMount } from "./lib/motion";
import {
  beginRegionSelection,
  checkAppUpdate,
  clearRecentCaptures,
  copyCompositeImage,
  copyTextToClipboard,
  exportAiSlicesAndCopy,
  exportCompositePdfDialog,
  extractImageText,
  getAppVersion,
  getDefaultExportDir,
  getRecentCaptures,
  getSessionFramesMeta,
  getSettings,
  isTauriRuntime,
  listenEvent,
  openImageDialog,
  openImageFile,
  openReleasesPage,
  pasteClipboardImage,
  pinCompositeImage,
  quickExportAndCopy,
  removeRecentCapture,
  restitchSession,
  revealInFolder,
  saveAllFramesDialog,
  saveCompositeDialog,
  setTrayUpdateStatus,
  showStudioWindow,
  takeLatestCapture,
  updateSettings,
  type UpdateCheckHandle,
} from "./lib/tauriApi";
import type {
  AiSlicesCopyMode,
  AnnotationItem,
  BlurLook,
  AppSettings,
  CaptureActionMode,
  CaptureCompletedPayload,
  CropRect,
  DocumentSnapshot,
  DocumentState,
  PdfMode,
  QuickCopyMode,
  QuickExportFormat,
  RecentCaptureEntry,
  SessionFramesMeta,
  ShapeKind,
  ThemeMode,
  ToolId,
  UpdateInfo,
  UpdateStatus,
} from "./types/studio";

const SHORTCUT_TOOLS: Record<string, ToolId> = {
  v: "select",
  h: "pan",
  c: "crop",
  o: "ocr",
  b: "blur",
  m: "highlight",
  t: "text",
  p: "pen",
  e: "eraser",
  r: "shapes",
};

const DEFAULT_TOOL_SIZES: Record<ToolId, number> = {
  select: 4,
  pan: 4,
  crop: 4,
  ocr: 4,
  blur: 14,
  highlight: 18,
  text: 16,
  pen: 4,
  eraser: 4,
  shapes: 4,
};

const DEFAULT_SETTINGS: AppSettings = {
  theme: "dark",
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

const AUTO_UPDATE_INTERVAL_MS = 30 * 60 * 1000;
const AUTO_UPDATE_COOLDOWN_MS = 10 * 60 * 1000;

const EMPTY_OCR_MODAL: OcrModalState = {
  open: false,
  loading: false,
  sourceLabel: "Full image",
  result: null,
  error: null,
  autoCopied: false,
};

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

const EMPTY_SESSION_META: SessionFramesMeta = {
  total_frames: 0,
  dropped_indices: [],
  overlap_nudges: {},
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function pathBasename(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

const TOOL_FOOTER_HINTS: Record<ToolId, string> = {
  select: "Ready · click an annotation to select",
  pan: "Ready · drag or hold Space to pan",
  crop: "Crop · drag corners or edges to adjust, or drag to draw, Enter to apply",
  ocr: "OCR · drag an area or click Extract full image",
  blur: "Blur · drag over sensitive areas",
  highlight: "Highlight · hold Shift for straight line",
  text: "Text · click to place note",
  pen: "Pen · drag to draw freehand",
  eraser: "Eraser · drag across items to remove",
  shapes: "Shapes · drag to draw",
};

function StudioApp() {
  const [theme, setTheme] = useState<ThemeMode>("dark");
  const [doc, setDoc] = useState<DocumentState | null>(null);
  const [baseImage, setBaseImage] = useState<HTMLImageElement | null>(null);
  const [tool, setTool] = useState<ToolId>("select");
  const [shape, setShape] = useState<ShapeKind>("Rectangle");
  const [blur, setBlur] = useState<BlurLook>({ style: "Pixelate", round: false, color: "#0B0B0B" });
  const [color, setColor] = useState<string>(INK_COLORS[0]);
  const [toolSizes, setToolSizes] = useState<Record<ToolId, number>>(DEFAULT_TOOL_SIZES);
  const [zoom, setZoom] = useState<number>(1.0);
  const [showSeams, setShowSeams] = useState<boolean>(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pendingCrop, setPendingCrop] = useState<CropRect | null>(null);
  const [capturing, setCapturing] = useState<boolean>(false);
  const [exporting, setExporting] = useState<boolean>(false);
  const [justCopied, setJustCopied] = useState<boolean>(false);
  const [docKey, setDocKey] = useState<number>(0);
  const [spacePanning, setSpacePanning] = useState<boolean>(false);
  const [dragActive, setDragActive] = useState<boolean>(false);
  const [gapCount, setGapCount] = useState<number>(0);
  const [lastGapCount, setLastGapCount] = useState<number>(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [settingsSection, setSettingsSection] = useState<"general" | "updates">("general");
  const [settingsState, setSettingsState] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [savingSettings, setSavingSettings] = useState<boolean>(false);
  const [settingsSaveError, setSettingsSaveError] = useState<string | null>(null);
  const [resolvedExportDir, setResolvedExportDir] = useState<string | null>(null);
  const [sessionMeta, setSessionMeta] = useState<SessionFramesMeta>(EMPTY_SESSION_META);
  const [restitching, setRestitching] = useState<boolean>(false);
  const [ocrModal, setOcrModal] = useState<OcrModalState>(EMPTY_OCR_MODAL);
  const [recentCaptures, setRecentCaptures] = useState<RecentCaptureEntry[]>([]);
  const [appVersion, setAppVersion] = useState<string>("0.5.15");
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>("idle");
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [updateProgress, setUpdateProgress] = useState<number | null>(null);
  const [lastUpdateCheckAt, setLastUpdateCheckAt] = useState<number | null>(null);
  const [confirmRestartUpdate, setConfirmRestartUpdate] = useState<boolean>(false);
  const [shortcutsOpen, setShortcutsOpen] = useState<boolean>(false);
  const [hasUnsavedEdits, setHasUnsavedEdits] = useState<boolean>(false);
  const [whatsNewOpen, setWhatsNewOpen] = useState<boolean>(false);
  const [whatsNewMode, setWhatsNewMode] = useState<"post-update" | "history">("post-update");
  const [whatsNewFromVersion, setWhatsNewFromVersion] = useState<string | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastLoadedRef = useRef<string | null>(null);
  const hadPriorInstallRef = useRef<boolean>(readPriorInstallMarker());
  const whatsNewCheckedRef = useRef<boolean>(false);
  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS);
  const docRef = useRef<DocumentState | null>(null);
  const baseImageRef = useRef<HTMLImageElement | null>(null);
  const updateHandleRef = useRef<UpdateCheckHandle | null>(null);
  const previousDocRef = useRef<{ doc: DocumentState; baseImage: HTMLImageElement } | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const capturingRef = useRef<boolean>(false);
  const hasUnsavedEditsRef = useRef<boolean>(false);
  const updateStatusRef = useRef<UpdateStatus>("idle");
  const updateCheckInFlightRef = useRef<boolean>(false);
  const lastAutoCheckMsRef = useRef<number>(0);
  const readyToastShownForRef = useRef<string | null>(null);
  const requestInstallUpdateRef = useRef<(force?: boolean) => Promise<void>>(async () => {});
  const pendingClearTimerRef = useRef<number | null>(null);
  const clearedBackupRef = useRef<RecentCaptureEntry[] | null>(null);

  const gapBannerMount = useAnimatedMount(gapCount > 0, 160);

  docRef.current = doc;
  baseImageRef.current = baseImage;
  capturingRef.current = capturing;
  hasUnsavedEditsRef.current = hasUnsavedEdits;
  updateStatusRef.current = updateStatus;

  const pushToast = useCallback((toast: Omit<ToastItem, "id">) => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-2), { ...toast, id }]);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const triggerCopiedFeedback = useCallback(() => {
    setJustCopied(true);
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = window.setTimeout(() => {
      setJustCopied(false);
      copiedTimerRef.current = null;
    }, 1600);
  }, []);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      if (pendingClearTimerRef.current !== null) {
        window.clearTimeout(pendingClearTimerRef.current);
        pendingClearTimerRef.current = null;
        if (clearedBackupRef.current !== null) {
          clearedBackupRef.current = null;
          void clearRecentCaptures().catch(() => {});
        }
      }
    };
  }, []);

  const size = toolSizes[tool] ?? 4;
  const setSize = useCallback(
    (nextSize: number) => {
      setToolSizes((prev) => ({ ...prev, [tool]: nextSize }));
    },
    [tool],
  );

  const applyTheme = useCallback((nextTheme: ThemeMode, persist = true) => {
    document.documentElement.classList.add("theme-switching");
    setTheme(nextTheme);
    document.documentElement.dataset.theme = nextTheme;
    void document.body.offsetHeight;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        document.documentElement.classList.remove("theme-switching");
      });
    });
    try {
      localStorage.setItem("scrollforge_theme", nextTheme);
    } catch {
      // ignore storage errors
    }
    if (persist) {
      const nextSettings: AppSettings = { ...settingsRef.current, theme: nextTheme };
      settingsRef.current = nextSettings;
      setSettingsState(nextSettings);
      void updateSettings(nextSettings);
    }
  }, []);

  const downloadStagedUpdate = useCallback(
    async (handle: UpdateCheckHandle) => {
      setUpdateStatus("downloading");
      setUpdateError(null);
      setUpdateProgress(0);
      try {
        await handle.download((pct) => {
          if (updateHandleRef.current === handle) {
            setUpdateProgress(pct);
          }
        });
        if (updateHandleRef.current !== handle) return;
        setUpdateProgress(100);
        setUpdateStatus("ready");
        void setTrayUpdateStatus(handle.info.version, true).catch(() => {});

        if (readyToastShownForRef.current !== handle.info.version) {
          readyToastShownForRef.current = handle.info.version;
          pushToast({
            kind: "success",
            sticky: true,
            message: `ScrollForge v${handle.info.version} ready to install`,
            subtitle: "Downloaded in background · Click Restart now when ready",
            actions: [
              {
                label: "Restart now",
                primary: true,
                onClick: () => {
                  void requestInstallUpdateRef.current(false);
                },
              },
              {
                label: "Details",
                onClick: () => {
                  setSettingsSection("updates");
                  setSettingsSaveError(null);
                  setSettingsOpen(true);
                },
              },
            ],
          });
        }
      } catch (err) {
        if (updateHandleRef.current === handle) {
          setUpdateStatus("available");
          setUpdateError(err instanceof Error ? err.message : String(err));
          void setTrayUpdateStatus(handle.info.version, false).catch(() => {});
        }
      }
    },
    [pushToast],
  );

  const runUpdateCheck = useCallback(
    async (options?: {
      manual?: boolean;
      modeOverride?: AppSettings["auto_update_mode"];
    }) => {
      const manual = Boolean(options?.manual);
      const mode = options?.modeOverride ?? settingsRef.current.auto_update_mode;

      if (!manual) {
        if (!isTauriRuntime() || mode === "manual" || capturingRef.current) {
          return;
        }
        if (
          updateStatusRef.current === "checking" ||
          updateStatusRef.current === "downloading" ||
          updateStatusRef.current === "ready" ||
          updateStatusRef.current === "installing"
        ) {
          return;
        }
        if (Date.now() - lastAutoCheckMsRef.current < AUTO_UPDATE_COOLDOWN_MS) {
          return;
        }
      }

      if (updateCheckInFlightRef.current) return;
      updateCheckInFlightRef.current = true;

      if (manual) {
        setUpdateStatus("checking");
        setUpdateError(null);
        setUpdateProgress(null);
      }

      try {
        await updateHandleRef.current?.close();
        updateHandleRef.current = null;
        const handle = await checkAppUpdate();
        const checkedAt = Date.now();
        lastAutoCheckMsRef.current = checkedAt;
        setLastUpdateCheckAt(checkedAt);

        if (handle) {
          updateHandleRef.current = handle;
          setUpdateInfo(handle.info);
          setUpdateStatus("available");
          void setTrayUpdateStatus(handle.info.version, false).catch(() => {});
          if (mode === "auto_download") {
            void downloadStagedUpdate(handle);
          }
        } else {
          setUpdateInfo(null);
          setUpdateStatus(manual ? "up-to-date" : "idle");
          void setTrayUpdateStatus(null, false).catch(() => {});
        }
      } catch (err) {
        lastAutoCheckMsRef.current = Date.now();
        if (manual) {
          setUpdateStatus("error");
          setUpdateError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        updateCheckInFlightRef.current = false;
      }
    },
    [downloadStagedUpdate],
  );

  useEffect(() => {
    let disposed = false;
    let startupTimer: number | null = null;
    let periodicTimer: number | null = null;
    let unlistenHistory: (() => void) | null = null;
    let unlistenOpenSettings: (() => void) | null = null;
    let unlistenSettingsUpdated: (() => void) | null = null;
    let unlistenStudioShown: (() => void) | null = null;
    let unlistenTrayUpdate: (() => void) | null = null;

    const onOnline = () => {
      if (!disposed) {
        void runUpdateCheck({ manual: false });
      }
    };

    void getSettings().then((s) => {
      if (disposed) return;
      settingsRef.current = s;
      setSettingsState(s);
      const t: ThemeMode = s.theme === "light" ? "light" : "dark";
      setTheme(t);
      document.documentElement.dataset.theme = t;
      try {
        localStorage.setItem("scrollforge_theme", t);
      } catch {
        // ignore
      }

      if (s.auto_update_mode !== "manual" && isTauriRuntime()) {
        startupTimer = window.setTimeout(() => {
          if (!disposed) {
            void runUpdateCheck({ manual: false, modeOverride: s.auto_update_mode });
          }
        }, 3500);
      }
    });

    void getAppVersion().then((v) => {
      if (disposed) return;
      setAppVersion(v);
      if (whatsNewCheckedRef.current) return;
      whatsNewCheckedRef.current = true;
      const decision = detectPostUpdate({
        currentVersion: v,
        hadPriorInstall: hadPriorInstallRef.current,
      });
      if (decision.shouldRecordSilently) {
        markVersionSeen(v);
      } else if (decision.shouldShow) {
        setWhatsNewMode("post-update");
        setWhatsNewFromVersion(decision.fromVersion);
        setWhatsNewOpen(true);
        markVersionSeen(v);
        if (isTauriRuntime()) {
          void showStudioWindow();
        }
      }
    });

    if (isTauriRuntime()) {
      periodicTimer = window.setInterval(() => {
        if (!disposed) {
          void runUpdateCheck({ manual: false });
        }
      }, AUTO_UPDATE_INTERVAL_MS);
      window.addEventListener("online", onOnline);

      void getDefaultExportDir().then((dir) => {
        if (!disposed) setResolvedExportDir(dir);
      });
      void getRecentCaptures().then((list) => {
        if (!disposed) setRecentCaptures(list);
      });
      void listenEvent<void>("recent-captures-updated", () => {
        if (pendingClearTimerRef.current !== null) return;
        void getRecentCaptures().then((list) => {
          if (!disposed) setRecentCaptures(list);
        });
      }).then((fn) => {
        if (disposed) fn();
        else unlistenHistory = fn;
      });
      void listenEvent<void>("open-settings", () => {
        if (disposed) return;
        void getDefaultExportDir().then(setResolvedExportDir).catch(() => {});
        setSettingsSection("general");
        setSettingsSaveError(null);
        setSettingsOpen(true);
      }).then((fn) => {
        if (disposed) fn();
        else unlistenOpenSettings = fn;
      });
      void listenEvent<void>("studio-shown", () => {
        if (!disposed) {
          void runUpdateCheck({ manual: false });
        }
      }).then((fn) => {
        if (disposed) fn();
        else unlistenStudioShown = fn;
      });
      void listenEvent<void>("tray-trigger-update", () => {
        if (disposed) return;
        if (updateStatusRef.current === "ready" && !hasUnsavedEditsRef.current) {
          void requestInstallUpdateRef.current(false);
          return;
        }
        if (hasUnsavedEditsRef.current && updateStatusRef.current === "ready") {
          setConfirmRestartUpdate(true);
        }
        setSettingsSection("updates");
        setSettingsSaveError(null);
        setSettingsOpen(true);
      }).then((fn) => {
        if (disposed) fn();
        else unlistenTrayUpdate = fn;
      });
      void listenEvent<AppSettings>("settings-updated", (next) => {
        if (disposed) return;
        settingsRef.current = next;
        setSettingsState(next);
        const nextTheme: ThemeMode = next.theme === "light" ? "light" : "dark";
        if (document.documentElement.dataset.theme !== nextTheme) {
          applyTheme(nextTheme, false);
        }
      }).then((fn) => {
        if (disposed) fn();
        else unlistenSettingsUpdated = fn;
      });
    }

    return () => {
      disposed = true;
      if (startupTimer !== null) window.clearTimeout(startupTimer);
      if (periodicTimer !== null) window.clearInterval(periodicTimer);
      window.removeEventListener("online", onOnline);
      if (unlistenHistory) unlistenHistory();
      if (unlistenOpenSettings) unlistenOpenSettings();
      if (unlistenSettingsUpdated) unlistenSettingsUpdated();
      if (unlistenStudioShown) unlistenStudioShown();
      if (unlistenTrayUpdate) unlistenTrayUpdate();
      void updateHandleRef.current?.close();
      updateHandleRef.current = null;
    };
  }, [applyTheme, runUpdateCheck]);

  const fitToViewport = useCallback((docWidth: number, docHeight: number) => {
    const el = stageRef.current;
    const vw = el ? Math.max(160, el.clientWidth - 64) : 960;
    const vh = el ? Math.max(160, el.clientHeight - 64) : 560;
    const scaleW = vw / Math.max(1, docWidth);
    const scaleH = vh / Math.max(1, docHeight);
    const next = docHeight > docWidth * 1.6 ? Math.min(1, scaleW) : Math.min(1, scaleW, scaleH);
    const floored = Math.floor(next * 100) / 100;
    setZoom(clampZoom(Math.max(0.1, floored), docWidth, docHeight));
  }, []);

  const restorePreviousDoc = useCallback(() => {
    const prev = previousDocRef.current;
    if (!prev) return;
    previousDocRef.current = null;
    setBaseImage(prev.baseImage);
    setDoc(prev.doc);
    setHasUnsavedEdits(prev.doc.annotations.length > 0 || prev.doc.cropRect !== null);
    setSelectedId(null);
    setPendingCrop(null);
    setGapCount(prev.doc.gaps.length);
    pushToast({ kind: "success", message: `Restored ${prev.doc.filename}` });
  }, [pushToast]);

  const loadImagePayload = useCallback(
    (params: {
      imageBase64: string;
      width: number;
      height: number;
      filename: string;
      usedFrames?: number;
      seamYs?: number[];
      seamFrames?: number[];
      gaps?: CaptureCompletedPayload["gaps"];
      reachedLimit?: boolean;
      preserveViewport?: boolean;
      keepSeamsOpen?: boolean;
    }) => {
      if (
        params.width > MAX_CANVAS_SIDE ||
        params.height > MAX_CANVAS_SIDE ||
        params.width * params.height > MAX_CANVAS_AREA
      ) {
        pushToast({
          kind: "error",
          message: "Image exceeds supported size",
          subtitle: `${params.width}x${params.height} px (max ${MAX_CANVAS_SIDE} px side)`,
        });
        return;
      }

      if (!params.keepSeamsOpen) {
        setSessionMeta(EMPTY_SESSION_META);
      }

      const created = createDocument(params);
      const nextDoc =
        params.keepSeamsOpen && docRef.current ? carryEdits(created, docRef.current) : created;
      const img = new Image();
      img.onload = () => {
        const prevDoc = docRef.current;
        const prevImg = baseImageRef.current;
        const hadEdits =
          !params.keepSeamsOpen && Boolean(prevDoc && prevImg && prevDoc.undoStack.length > 0);
        if (hadEdits && prevDoc && prevImg) {
          previousDocRef.current = { doc: prevDoc, baseImage: prevImg };
        } else if (!params.keepSeamsOpen) {
          previousDocRef.current = null;
        }

        setBaseImage(img);
        setDoc(nextDoc);
        if (!params.keepSeamsOpen) {
          setHasUnsavedEdits(false);
        }
        if (!params.preserveViewport) {
          setDocKey((k) => k + 1);
        }
        setSelectedId(null);
        setPendingCrop(null);

        const gaps = params.gaps?.length ?? 0;
        setGapCount(gaps);
        if (gaps > 0) setLastGapCount(gaps);
        setShowSeams(Boolean(params.keepSeamsOpen) || gaps > 0);

        if (params.reachedLimit) {
          pushToast({
            kind: "warning",
            message: "Capture reached 30,000 px height limit",
            subtitle: "Output was trimmed cleanly at the maximum length",
          });
        } else if (hadEdits) {
          pushToast({
            kind: "warning",
            message: "Replaced previous image",
            actionLabel: "Undo",
            onAction: restorePreviousDoc,
          });
        } else if (!params.keepSeamsOpen && params.usedFrames && params.usedFrames > 1) {
          pushToast({
            kind: "success",
            message: `Stitched ${params.usedFrames} frames`,
            subtitle: params.filename,
          });
        }

        if (!params.preserveViewport) {
          requestAnimationFrame(() => {
            fitToViewport(params.width, params.height);
            if (stageRef.current) {
              stageRef.current.scrollTop = 0;
              stageRef.current.scrollLeft = 0;
            }
          });
        }
      };
      img.onerror = () => {
        pushToast({
          kind: "error",
          message: "Could not decode image",
          subtitle: params.filename,
        });
      };
      img.src = `data:image/png;base64,${params.imageBase64}`;
    },
    [fitToViewport, pushToast, restorePreviousDoc],
  );

  useEffect(() => {
    let disposed = false;
    let unlistenDone: (() => void) | null = null;
    let unlistenCancel: (() => void) | null = null;
    let unlistenFail: (() => void) | null = null;

    const applyCaptured = (payload: CaptureCompletedPayload) => {
      const key = payload.id ?? payload.filename;
      if (lastLoadedRef.current === key) return;
      lastLoadedRef.current = key;
      setCapturing(false);
      loadImagePayload({
        imageBase64: payload.image_base64,
        width: payload.width,
        height: payload.height,
        filename: payload.filename,
        usedFrames: payload.used_frames,
        seamYs: payload.seam_ys,
        seamFrames: payload.seam_frames,
        gaps: payload.gaps,
        reachedLimit: payload.reached_limit,
      });
      void getSessionFramesMeta().then(setSessionMeta).catch(() => {});
    };

    const syncLatest = () => {
      setCapturing(false);
      if (!isTauriRuntime()) return;
      void takeLatestCapture()
        .then((payload) => {
          if (!disposed && payload) applyCaptured(payload);
        })
        .catch(() => {});
    };

    syncLatest();
    window.addEventListener("focus", syncLatest);

    void listenEvent<CaptureCompletedPayload>("capture-completed", applyCaptured).then((fn) => {
      if (disposed) fn();
      else unlistenDone = fn;
    });

    void listenEvent<void>("capture-cancelled", () => {
      setCapturing(false);
    }).then((fn) => {
      if (disposed) fn();
      else unlistenCancel = fn;
    });

    void listenEvent<{ message: string }>("capture-failed", (payload) => {
      setCapturing(false);
      pushToast({
        kind: "error",
        message: "Capture failed",
        subtitle: payload?.message || undefined,
      });
    }).then((fn) => {
      if (disposed) fn();
      else unlistenFail = fn;
    });

    return () => {
      disposed = true;
      window.removeEventListener("focus", syncLatest);
      if (unlistenDone) unlistenDone();
      if (unlistenCancel) unlistenCancel();
      if (unlistenFail) unlistenFail();
    };
  }, [loadImagePayload, pushToast]);

  // Tauri native OS drag-and-drop listener
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;

    void import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((ev) => {
          if (ev.payload.type === "over" || ev.payload.type === "enter") {
            setDragActive(true);
          } else if (ev.payload.type === "leave") {
            setDragActive(false);
          } else if (ev.payload.type === "drop") {
            setDragActive(false);
            const first = ev.payload.paths?.[0];
            if (!first) return;
            void openImageFile(first)
              .then((payload) => {
                loadImagePayload({
                  imageBase64: payload.image_base64,
                  width: payload.width,
                  height: payload.height,
                  filename: payload.filename,
                });
              })
              .catch((err) => {
                pushToast({
                  kind: "error",
                  message: "Couldn't open dropped image",
                  subtitle: err instanceof Error ? err.message : String(err),
                });
              });
          }
        }),
      )
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [loadImagePayload, pushToast]);

  const loadBrowserFile = useCallback(
    (file: File) => {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        const img = new Image();
        img.onload = () => {
          const b64 = dataUrl.replace(/^data:image\/[^;]+;base64,/, "");
          loadImagePayload({
            imageBase64: b64,
            width: img.naturalWidth,
            height: img.naturalHeight,
            filename: file.name,
          });
        };
        img.onerror = () => {
          pushToast({
            kind: "error",
            message: "Could not read image",
            subtitle: file.name,
          });
        };
        img.src = dataUrl;
      };
      reader.readAsDataURL(file);
    },
    [loadImagePayload, pushToast],
  );

  const handleCapture = useCallback(
    async (mode?: CaptureActionMode) => {
      setCapturing(true);
      try {
        await beginRegionSelection(mode);
      } catch (err) {
        setCapturing(false);
        pushToast({
          kind: "error",
          message: "Couldn't start capture",
          subtitle: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [pushToast],
  );

  const handleOpen = useCallback(async () => {
    if (!isTauriRuntime()) {
      fileInputRef.current?.click();
      return;
    }
    try {
      const payload = await openImageDialog();
      if (!payload) return;
      loadImagePayload({
        imageBase64: payload.image_base64,
        width: payload.width,
        height: payload.height,
        filename: payload.filename,
      });
    } catch (err) {
      pushToast({
        kind: "error",
        message: "Couldn't open image",
        subtitle: err instanceof Error ? err.message : String(err),
      });
    }
  }, [loadImagePayload, pushToast]);

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    loadBrowserFile(file);
    e.target.value = "";
  };

  const handlePaste = useCallback(async () => {
    try {
      const payload = await pasteClipboardImage();
      loadImagePayload({
        imageBase64: payload.image_base64,
        width: payload.width,
        height: payload.height,
        filename: payload.filename,
      });
    } catch (err) {
      pushToast({
        kind: "warning",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [loadImagePayload, pushToast]);

  const buildFileToastActions = useCallback(
    (targetPath: string) => {
      if (!isTauriRuntime()) return undefined;
      return [
        {
          label: "Copy path",
          onClick: () => {
            void copyTextToClipboard(targetPath)
              .then(() => {
                triggerCopiedFeedback();
                pushToast({
                  kind: "success",
                  message: "Path copied",
                  subtitle: pathBasename(targetPath),
                });
              })
              .catch((err) =>
                pushToast({
                  kind: "error",
                  message: "Couldn't copy path",
                  subtitle: err instanceof Error ? err.message : String(err),
                }),
              );
          },
        },
        {
          label: "Show in folder",
          onClick: () => {
            void revealInFolder(targetPath).catch((err) =>
              pushToast({
                kind: "error",
                message: "Couldn't open folder",
                subtitle: err instanceof Error ? err.message : String(err),
              }),
            );
          },
        },
      ];
    },
    [pushToast, triggerCopiedFeedback],
  );

  const handleSave = useCallback(async () => {
    if (!doc || !baseImage || exporting) return;
    setExporting(true);
    try {
      const b64 = exportCompositePngBase64(baseImage, doc);
      const saved = await saveCompositeDialog(b64, doc.filename);
      if (saved) {
        setHasUnsavedEdits(false);
        pushToast({
          kind: "success",
          message: "Saved",
          subtitle: pathBasename(saved),
          actions: buildFileToastActions(saved),
        });
      }
    } catch (err) {
      pushToast({
        kind: "error",
        message: `Couldn't save: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setExporting(false);
    }
  }, [baseImage, buildFileToastActions, doc, exporting, pushToast]);

  const handleSaveAll = useCallback(async () => {
    if (!doc || !baseImage || exporting) return;
    setExporting(true);
    try {
      const b64 = exportCompositePngBase64(baseImage, doc);
      const prefix = doc.filename.replace(/\.[^.]+$/, "") || "scrollforge";
      const res = await saveAllFramesDialog(b64, prefix);
      if (res) {
        setHasUnsavedEdits(false);
        pushToast({
          kind: "success",
          message: `Saved ${res.count} files`,
          subtitle: pathBasename(res.dir),
          actions: buildFileToastActions(res.dir),
        });
      }
    } catch (err) {
      pushToast({
        kind: "error",
        message: `Couldn't save: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setExporting(false);
    }
  }, [baseImage, buildFileToastActions, doc, exporting, pushToast]);

  const handleCopy = useCallback(async () => {
    if (!doc || !baseImage || exporting) return;
    setExporting(true);
    try {
      const b64 = exportCompositePngBase64(baseImage, doc);
      await copyCompositeImage(b64);
      setHasUnsavedEdits(false);
      triggerCopiedFeedback();
      pushToast({ kind: "success", message: "Copied image to clipboard" });
    } catch (err) {
      pushToast({
        kind: "error",
        message: `Couldn't copy: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setExporting(false);
    }
  }, [baseImage, doc, exporting, pushToast, triggerCopiedFeedback]);

  const handleQuickCopy = useCallback(
    async (format: QuickExportFormat, copyMode: QuickCopyMode) => {
      if (!doc || !baseImage || exporting) return;
      setExporting(true);
      try {
        const b64 = exportCompositePngBase64(baseImage, doc);
        const res = await quickExportAndCopy(b64, doc.filename, format, copyMode);
        setHasUnsavedEdits(false);
        triggerCopiedFeedback();
        const message =
          format === "png"
            ? copyMode === "file"
              ? "Copied PNG file"
              : "Copied PNG path"
            : "Copied PDF path";
        const subtitle =
          copyMode === "file" ? "Ctrl+V to attach in chat or Explorer" : res.filename;
        pushToast({
          kind: "success",
          message,
          subtitle,
          actions: [
            {
              label: "Show in folder",
              onClick: () => {
                void revealInFolder(res.path).catch((err) =>
                  pushToast({
                    kind: "error",
                    message: "Couldn't open folder",
                    subtitle: err instanceof Error ? err.message : String(err),
                  }),
                );
              },
            },
          ],
        });
      } catch (err) {
        pushToast({
          kind: "error",
          message: "Couldn't copy export",
          subtitle: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setExporting(false);
      }
    },
    [baseImage, doc, exporting, pushToast, triggerCopiedFeedback],
  );

  const handleCopyAiSlices = useCallback(
    async (copyMode: AiSlicesCopyMode) => {
      if (!doc || !baseImage || exporting) return;
      setExporting(true);
      try {
        const b64 = exportCompositePngBase64(baseImage, doc);
        const res = await exportAiSlicesAndCopy(b64, doc.filename, copyMode);
        setHasUnsavedEdits(false);
        triggerCopiedFeedback();
        const message =
          copyMode === "files"
            ? res.count === 1
              ? "Copied 1 HD slice file"
              : `Copied ${res.count} HD slice files`
            : res.count === 1
              ? "Copied 1 HD slice path"
              : `Copied ${res.count} HD slice paths`;
        const subtitle =
          copyMode === "files" ? "Ctrl+V to attach in chat" : pathBasename(res.dir);
        pushToast({
          kind: "success",
          message,
          subtitle,
          actions: [
            {
              label: "Show in folder",
              onClick: () => {
                void revealInFolder(res.dir).catch((err) =>
                  pushToast({
                    kind: "error",
                    message: "Couldn't open folder",
                    subtitle: err instanceof Error ? err.message : String(err),
                  }),
                );
              },
            },
          ],
        });
      } catch (err) {
        pushToast({
          kind: "error",
          message: "Couldn't create HD slices",
          subtitle: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setExporting(false);
      }
    },
    [baseImage, doc, exporting, pushToast, triggerCopiedFeedback],
  );

  const handlePin = useCallback(async () => {
    if (!doc || !baseImage || exporting) return;
    setExporting(true);
    try {
      const out = getOutputSize(doc);
      const b64 = exportCompositePngBase64(baseImage, doc);
      await pinCompositeImage(b64, out.width, out.height, doc.filename);
      pushToast({
        kind: "success",
        message: "Pinned to screen",
        subtitle: "Drag anywhere · Esc to close",
      });
    } catch (err) {
      pushToast({
        kind: "error",
        message: "Couldn't pin image",
        subtitle: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setExporting(false);
    }
  }, [baseImage, doc, exporting, pushToast]);

  const handleSaveSettings = useCallback(
    async (next: AppSettings) => {
      setSavingSettings(true);
      setSettingsSaveError(null);
      try {
        if (next.theme !== theme) {
          applyTheme(next.theme, false);
        }
        const prevMode = settingsRef.current.auto_update_mode;
        const saved = await updateSettings(next);
        settingsRef.current = saved;
        setSettingsState(saved);
        if (isTauriRuntime()) {
          void getDefaultExportDir().then(setResolvedExportDir).catch(() => {});
          if (saved.auto_update_mode !== "manual" && prevMode === "manual") {
            lastAutoCheckMsRef.current = 0;
            void runUpdateCheck({ manual: false, modeOverride: saved.auto_update_mode });
          }
        }
        setSettingsOpen(false);
        setConfirmRestartUpdate(false);
        pushToast({ kind: "success", message: "Settings saved" });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setSettingsSaveError(msg);
        pushToast({
          kind: "error",
          message: "Couldn't save settings",
          subtitle: msg,
        });
      } finally {
        setSavingSettings(false);
      }
    },
    [applyTheme, pushToast, runUpdateCheck, theme],
  );

  const runOcrExtraction = useCallback(
    async (region?: CropRect) => {
      const curDoc = docRef.current;
      const curImg = baseImageRef.current;
      if (!curDoc || !curImg || ocrModal.loading) return;

      const label = region
        ? `Area (${Math.round(Math.abs(region.w))}x${Math.round(Math.abs(region.h))})`
        : "Full image";
      setOcrModal({
        open: true,
        loading: true,
        sourceLabel: label,
        result: null,
        error: null,
        autoCopied: false,
      });

      try {
        const b64 = region
          ? exportRegionPngBase64(curImg, curDoc, region)
          : exportCompositePngBase64(curImg, curDoc);
        const result = await extractImageText(b64);
        let autoCopied = false;
        if (result.text.trim().length > 0) {
          try {
            await copyTextToClipboard(result.text);
            autoCopied = true;
          } catch {
            autoCopied = false;
          }
        }
        setOcrModal({
          open: true,
          loading: false,
          sourceLabel: label,
          result,
          error: null,
          autoCopied,
        });
      } catch (err) {
        setOcrModal({
          open: true,
          loading: false,
          sourceLabel: label,
          result: null,
          error: err instanceof Error ? err.message : String(err),
          autoCopied: false,
        });
      }
    },
    [ocrModal.loading],
  );

  const handleOpenRecent = useCallback(
    async (entry: RecentCaptureEntry) => {
      if (!isTauriRuntime()) return;
      try {
        const payload = await openImageFile(entry.path);
        loadImagePayload({
          imageBase64: payload.image_base64,
          width: payload.width,
          height: payload.height,
          filename: payload.filename,
        });
      } catch (err) {
        pushToast({
          kind: "error",
          message: "Couldn't open recent file",
          subtitle: err instanceof Error ? err.message : String(err),
        });
        void getRecentCaptures().then(setRecentCaptures).catch(() => {});
      }
    },
    [loadImagePayload, pushToast],
  );

  const handleRemoveRecent = useCallback(async (id: string) => {
    try {
      const next = await removeRecentCapture(id);
      setRecentCaptures(next);
    } catch {
      // ignore
    }
  }, []);

  const handleClearRecent = useCallback(() => {
    const snapshot = [...recentCaptures];
    if (snapshot.length === 0) return;
    if (pendingClearTimerRef.current !== null) {
      window.clearTimeout(pendingClearTimerRef.current);
      pendingClearTimerRef.current = null;
    }
    clearedBackupRef.current = snapshot;
    setRecentCaptures([]);

    pendingClearTimerRef.current = window.setTimeout(() => {
      pendingClearTimerRef.current = null;
      clearedBackupRef.current = null;
      void clearRecentCaptures().catch((err) => {
        setRecentCaptures(snapshot);
        pushToast({
          kind: "error",
          message: "Couldn't clear history",
          subtitle: err instanceof Error ? err.message : String(err),
        });
      });
    }, 5200);

    pushToast({
      kind: "success",
      message: "Cleared recent history",
      actionLabel: "Undo",
      onAction: () => {
        if (pendingClearTimerRef.current !== null) {
          window.clearTimeout(pendingClearTimerRef.current);
          pendingClearTimerRef.current = null;
        }
        if (clearedBackupRef.current !== null) {
          setRecentCaptures(clearedBackupRef.current);
          clearedBackupRef.current = null;
        }
      },
    });
  }, [pushToast, recentCaptures]);

  const handleCheckUpdates = useCallback(async () => {
    await runUpdateCheck({ manual: true });
  }, [runUpdateCheck]);

  const handleInstallUpdate = useCallback(
    async (force = false) => {
      const handle = updateHandleRef.current;
      if (!handle) {
        await handleCheckUpdates();
        return;
      }
      if (!force && hasUnsavedEditsRef.current) {
        setConfirmRestartUpdate(true);
        setSettingsSection("updates");
        setSettingsSaveError(null);
        setSettingsOpen(true);
        return;
      }
      setConfirmRestartUpdate(false);
      const wasReady = updateStatusRef.current === "ready";
      setUpdateError(null);
      markPendingUpdateFrom(appVersion);
      try {
        if (wasReady) {
          setUpdateStatus("installing");
          await handle.install();
        } else {
          setUpdateStatus("downloading");
          setUpdateProgress(0);
          await handle.downloadAndInstall((pct) => {
            setUpdateProgress(pct);
            if (pct === 100) {
              setUpdateStatus("installing");
            }
          });
        }
      } catch (err) {
        clearPendingUpdateMarker();
        setUpdateStatus(wasReady ? "ready" : "error");
        setUpdateError(err instanceof Error ? err.message : String(err));
      }
    },
    [appVersion, handleCheckUpdates],
  );

  requestInstallUpdateRef.current = handleInstallUpdate;

  const applyRestitch = useCallback(
    async (nextDropped: number[], nextNudges: Record<number, number>) => {
      if (restitching) return;
      setRestitching(true);
      try {
        const res = await restitchSession(nextDropped, nextNudges);
        setSessionMeta((prev) => ({
          ...prev,
          dropped_indices: nextDropped,
          overlap_nudges: nextNudges,
        }));
        loadImagePayload({
          imageBase64: res.image_base64,
          width: res.width,
          height: res.height,
          filename: res.filename,
          usedFrames: res.used_frames,
          seamYs: res.seam_ys,
          seamFrames: res.seam_frames,
          gaps: res.gaps,
          reachedLimit: res.reached_limit,
          preserveViewport: true,
          keepSeamsOpen: true,
        });
        pushToast({
          kind: "success",
          message: `Updated stitch (${res.width}x${res.height})`,
        });
      } catch (err) {
        pushToast({
          kind: "error",
          message: "Couldn't restitch session",
          subtitle: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setRestitching(false);
      }
    },
    [loadImagePayload, pushToast, restitching],
  );

  const handleNudgeSeam = useCallback(
    (frameKey: number, delta: number) => {
      const nextVal = (sessionMeta.overlap_nudges[frameKey] ?? 0) + delta;
      const nextNudges: Record<number, number> = {
        ...sessionMeta.overlap_nudges,
        [frameKey]: nextVal,
      };
      if (nextVal === 0) {
        delete nextNudges[frameKey];
      }
      void applyRestitch(sessionMeta.dropped_indices, nextNudges);
    },
    [applyRestitch, sessionMeta],
  );

  const handleDropFrameAtSeam = useCallback(
    (frameIdx: number) => {
      if (sessionMeta.dropped_indices.includes(frameIdx)) return;
      const nextDropped = [...sessionMeta.dropped_indices, frameIdx];
      void applyRestitch(nextDropped, sessionMeta.overlap_nudges);
    },
    [applyRestitch, sessionMeta],
  );

  const handleJumpToSeam = useCallback(
    (y: number) => {
      if (!stageRef.current) return;
      const top = Math.max(0, y * zoom - 120);
      stageRef.current.scrollTo({ top, behavior: "smooth" });
    },
    [zoom],
  );

  const handleExportPdf = useCallback(
    async (mode: PdfMode) => {
      if (!doc || !baseImage || exporting) return;
      setExporting(true);
      try {
        const b64 = exportCompositePngBase64(baseImage, doc);
        const saved = await exportCompositePdfDialog(b64, doc.filename, mode);
        if (saved) {
          setHasUnsavedEdits(false);
          pushToast({
            kind: "success",
            message: "PDF exported",
            subtitle: pathBasename(saved),
            actions: buildFileToastActions(saved),
          });
        }
      } catch (err) {
        pushToast({
          kind: "error",
          message: `Couldn't export PDF: ${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        setExporting(false);
      }
    },
    [baseImage, buildFileToastActions, doc, exporting, pushToast],
  );

  const handleApplyCrop = useCallback(
    (crop: CropRect) => {
      const curDoc = docRef.current;
      if (curDoc && isFullRect(crop, getActiveRect(curDoc))) {
        setPendingCrop(null);
        setTool("select");
        return;
      }
      let cropErr: string | null = null;
      setDoc((prev) => {
        if (!prev) return prev;
        try {
          return applyCrop(prev, crop);
        } catch (err) {
          cropErr = err instanceof Error ? err.message : String(err);
          return prev;
        }
      });
      if (cropErr) {
        pushToast({ kind: "warning", message: cropErr });
      } else {
        setPendingCrop(null);
        setTool("select");
        setHasUnsavedEdits(true);
        pushToast({ kind: "success", message: "Crop applied" });
      }
    },
    [pushToast],
  );

  const handleUndo = useCallback(() => {
    setSelectedId(null);
    const cur = docRef.current;
    if (!cur) return;
    const next = undoDocument(cur);
    if (next !== cur) {
      setDoc(next);
      setHasUnsavedEdits(next.undoStack.length > 0);
    }
  }, []);

  const handleRedo = useCallback(() => {
    setSelectedId(null);
    const cur = docRef.current;
    if (!cur) return;
    const next = redoDocument(cur);
    if (next !== cur) {
      setDoc(next);
      setHasUnsavedEdits(true);
    }
  }, []);

  const handleDeleteSelected = useCallback(() => {
    if (!selectedId) return;
    const idToRemove = selectedId;
    setDoc((prev) => (prev ? removeAnnotations(prev, [idToRemove]) : prev));
    setHasUnsavedEdits(true);
    setSelectedId(null);
  }, [selectedId]);

  const selectedBlur =
    tool === "select" ? doc?.annotations.find((a) => a.id === selectedId && a.type === "blur") : undefined;
  const pickedBlur = selectedBlur?.type === "blur" ? selectedBlur : null;
  const blurLook = pickedBlur ?? blur;
  const editingBlur = tool === "blur" || pickedBlur !== null;

  const handleBlurChange = (patch: Partial<BlurLook>) => {
    if (!pickedBlur) {
      setBlur((prev) => ({ ...prev, ...patch }));
      return;
    }
    setDoc((prev) => (prev ? updateBlur(prev, pickedBlur.id, patch) : prev));
    setHasUnsavedEdits(true);
  };

  const handleSizeChange = (next: number) => {
    if (!pickedBlur) {
      setSize(next);
      return;
    }
    setDoc((prev) => (prev ? updateBlur(prev, pickedBlur.id, { blockSize: next }) : prev));
    setHasUnsavedEdits(true);
  };

  const selectToolSafe = useCallback((nextTool: ToolId) => {
    setTool(nextTool);
    if (nextTool === "crop") {
      const curDoc = docRef.current;
      setPendingCrop(curDoc ? getActiveRect(curDoc) : null);
    } else {
      setPendingCrop(null);
    }
    if (nextTool !== "select") setSelectedId(null);
  }, []);

  const stepZoom = useCallback((dir: 1 | -1) => {
    const curDoc = docRef.current;
    const out = curDoc ? getOutputSize(curDoc) : { width: 1, height: 1 };
    setZoom((z) => zoomStep(z, dir, out.width, out.height));
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (settingsOpen || ocrModal.open || whatsNewOpen || shortcutsOpen) return;
      if (isEditableTarget(e.target)) return;

      if (
        (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === "?" || (e.key === "/" && e.shiftKey))) ||
        ((e.ctrlKey || e.metaKey) && e.key === "/")
      ) {
        e.preventDefault();
        setShortcutsOpen(true);
        return;
      }

      if (e.key === " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (docRef.current) {
          e.preventDefault();
          setSpacePanning(true);
        }
        return;
      }

      const activeSettings = settingsRef.current;
      if (matchesHotkeyEvent(e, activeSettings.capture_hotkey)) {
        e.preventDefault();
        void handleCapture("scroll");
        return;
      }
      if (
        activeSettings.capture_hotkey_alt &&
        matchesHotkeyEvent(e, activeSettings.capture_hotkey_alt)
      ) {
        e.preventDefault();
        void handleCapture("snap");
        return;
      }
      if (activeSettings.ocr_hotkey && matchesHotkeyEvent(e, activeSettings.ocr_hotkey)) {
        e.preventDefault();
        void handleCapture("ocr");
        return;
      }

      if (e.altKey) return;

      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (e.key === ",") {
          e.preventDefault();
          setSettingsSection("general");
          setSettingsSaveError(null);
          setSettingsOpen(true);
        } else if (k === "p" && e.shiftKey && docRef.current) {
          e.preventDefault();
          void handlePin();
        } else if (k === "t" && e.shiftKey && docRef.current) {
          e.preventDefault();
          void runOcrExtraction();
        } else if (k === "o") {
          e.preventDefault();
          void handleOpen();
        } else if (k === "v") {
          e.preventDefault();
          void handlePaste();
        } else if (k === "s" && e.shiftKey) {
          e.preventDefault();
          void handleSaveAll();
        } else if (k === "s") {
          e.preventDefault();
          void handleSave();
        } else if (k === "c" && e.shiftKey && docRef.current) {
          e.preventDefault();
          void handleQuickCopy("png", "path");
        } else if (k === "c" && docRef.current) {
          e.preventDefault();
          void handleCopy();
        } else if (k === "e") {
          e.preventDefault();
          void handleExportPdf("continuous");
        } else if (k === "z" && e.shiftKey) {
          e.preventDefault();
          handleRedo();
        } else if (k === "z") {
          e.preventDefault();
          handleUndo();
        } else if (k === "y") {
          e.preventDefault();
          handleRedo();
        } else if (e.key === "=" || e.key === "+") {
          e.preventDefault();
          stepZoom(1);
        } else if (e.key === "-") {
          e.preventDefault();
          stepZoom(-1);
        } else if (e.key === "0" && docRef.current) {
          e.preventDefault();
          const out = getOutputSize(docRef.current);
          fitToViewport(out.width, out.height);
        }
        return;
      }

      if (!docRef.current) return;
      const toolKey = SHORTCUT_TOOLS[e.key.toLowerCase()];
      if (toolKey) {
        e.preventDefault();
        selectToolSafe(toolKey);
      } else if ((e.key === "Delete" || e.key === "Backspace") && selectedId) {
        e.preventDefault();
        handleDeleteSelected();
      } else if (e.key === "Enter" && tool === "crop" && pendingCrop) {
        e.preventDefault();
        handleApplyCrop(pendingCrop);
      } else if (e.key === "Escape") {
        if (tool === "crop" || pendingCrop) {
          setPendingCrop(null);
          setTool("select");
        }
        if (selectedId) setSelectedId(null);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === " ") {
        setSpacePanning(false);
      }
    };

    const onBlur = () => setSpacePanning(false);

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [
    fitToViewport,
    handleApplyCrop,
    handleCapture,
    handleCopy,
    handleDeleteSelected,
    handleExportPdf,
    handleOpen,
    handlePaste,
    handlePin,
    handleQuickCopy,
    handleRedo,
    handleSave,
    handleSaveAll,
    handleUndo,
    pendingCrop,
    runOcrExtraction,
    selectToolSafe,
    selectedId,
    settingsOpen,
    ocrModal.open,
    whatsNewOpen,
    shortcutsOpen,
    stepZoom,
    tool,
  ]);

  const activeRect = doc ? getActiveRect(doc) : null;
  const hasTrimmedCrop = Boolean(
    tool === "crop" && pendingCrop && activeRect && !isFullRect(pendingCrop, activeRect),
  );
  const outSize = doc ? getOutputSize(doc) : null;
  const telemetryText =
    doc && outSize
      ? `${outSize.width} x ${outSize.height} px · ${plural(doc.usedFrames, "frame")} · ${plural(doc.gaps.length, "gap")}`
      : "No image";

  return (
    <div
      className="studio-shell"
      onDragOver={(e) => {
        if (isTauriRuntime()) return;
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (isTauriRuntime()) return;
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setDragActive(false);
      }}
      onDrop={(e) => {
        if (isTauriRuntime()) return;
        e.preventDefault();
        setDragActive(false);
        const file = e.dataTransfer.files?.[0];
        if (file && file.type.startsWith("image/")) {
          loadBrowserFile(file);
        }
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/bmp"
        className="hidden"
        onChange={handleFileInput}
      />

      <HeaderBar
        filename={doc?.filename ?? null}
        theme={theme}
        capturing={capturing}
        captureHotkey={settingsState.capture_hotkey}
        recentCaptures={recentCaptures}
        updateStatus={updateStatus}
        updateVersion={updateInfo?.version ?? null}
        updateProgress={updateProgress}
        hasUnsavedEdits={hasUnsavedEdits}
        onOpen={() => void handleOpen()}
        onOpenRecent={(entry) => void handleOpenRecent(entry)}
        onClearRecent={() => void handleClearRecent()}
        onPaste={() => void handlePaste()}
        onThemeChange={(t) => applyTheme(t)}
        onOpenSettings={(focusUpdates) => {
          if (isTauriRuntime()) {
            void getDefaultExportDir().then(setResolvedExportDir).catch(() => {});
          }
          setSettingsSection(focusUpdates ? "updates" : "general");
          setSettingsSaveError(null);
          setSettingsOpen(true);
        }}
        onCapture={() => void handleCapture()}
      />

      <ToolDock
        hasDoc={Boolean(doc)}
        exporting={exporting}
        justCopied={justCopied}
        activeTool={tool}
        activeShape={shape}
        canUndo={Boolean(doc && doc.undoStack.length > 0)}
        canRedo={Boolean(doc && doc.redoStack.length > 0)}
        showSeams={showSeams}
        hasSeams={Boolean(doc && doc.seamYs.length > 0)}
        onSelectTool={selectToolSafe}
        onSelectShape={setShape}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onToggleSeams={() => setShowSeams((s) => !s)}
        onSave={() => void handleSave()}
        onSaveAll={() => void handleSaveAll()}
        onCopy={() => void handleCopy()}
        onQuickCopy={(fmt, mode) => void handleQuickCopy(fmt, mode)}
        onCopyAiSlices={(mode) => void handleCopyAiSlices(mode)}
        onPin={() => void handlePin()}
        onExportPdf={(m) => void handleExportPdf(m)}
      />

      {doc && (
        <OptionsBar
          tool={tool}
          color={editingBlur ? blurLook.color : color}
          size={pickedBlur ? pickedBlur.blockSize : size}
          shape={shape}
          blur={blurLook}
          blurSelected={pickedBlur !== null}
          hasSelection={Boolean(selectedId)}
          hasPendingCrop={hasTrimmedCrop}
          canResetCrop={hasTrimmedCrop}
          ocrBusy={ocrModal.loading}
          onColorChange={(next) => (editingBlur ? handleBlurChange({ color: next }) : setColor(next))}
          onSizeChange={handleSizeChange}
          onShapeChange={setShape}
          onBlurChange={handleBlurChange}
          onDeleteSelected={handleDeleteSelected}
          onResetCrop={() => {
            if (doc) setPendingCrop(getActiveRect(doc));
          }}
          onCancelCrop={() => {
            setPendingCrop(null);
            setTool("select");
          }}
          onApplyCrop={() => {
            if (pendingCrop && hasTrimmedCrop) handleApplyCrop(pendingCrop);
          }}
          onExtractFullText={() => void runOcrExtraction()}
        />
      )}

      {gapBannerMount.mounted && (
        <div className="gap-banner-wrap" data-state={gapBannerMount.state}>
          <div className="gap-banner-inner">
            <div role="status" className="gap-banner">
              <div className="flex min-w-0 items-center gap-2">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 9v4" />
                  <path d="M12 17h.01" />
                  <path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
                </svg>
                <span className="truncate">
                  {plural(gapCount > 0 ? gapCount : lastGapCount, "gap")} found: frames don't overlap there, so
                  content may be missing. Scroll slower to avoid it.
                </span>
              </div>
              <div className="flex flex-none items-center gap-2">
                <button
                  type="button"
                  className="opt-btn sm"
                  onClick={() => setShowSeams((s) => !s)}
                >
                  {showSeams ? "Hide seams" : "Show seams"}
                </button>
                <button
                  type="button"
                  className="opt-btn sm"
                  onClick={() => setGapCount(0)}
                >
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {doc && baseImage ? (
        <div className="stage-wrap">
          <CanvasStage
            doc={doc}
            docKey={docKey}
            baseImage={baseImage}
            tool={tool}
            color={color}
            size={size}
            shape={shape}
            blur={blur}
            zoom={zoom}
            showSeams={showSeams}
            selectedId={selectedId}
            pendingCrop={pendingCrop}
            spacePanning={spacePanning}
            onSelectId={setSelectedId}
            onPendingCropChange={setPendingCrop}
            onApplyCrop={handleApplyCrop}
            onOcrRegion={(region) => void runOcrExtraction(region)}
            onAddAnnotation={(ann: AnnotationItem) => {
              setDoc((prev) => (prev ? addAnnotation(prev, ann) : prev));
              setHasUnsavedEdits(true);
            }}
            onRemoveAnnotationsBatch={(ids: string[], before: DocumentSnapshot) => {
              setDoc((prev) => (prev ? removeAnnotationsBatch(prev, ids, before) : prev));
              setHasUnsavedEdits(true);
              if (selectedId && ids.includes(selectedId)) setSelectedId(null);
            }}
            onCommitTranslate={(id: string, dx: number, dy: number, before: DocumentSnapshot) => {
              setDoc((prev) => {
                if (!prev) return prev;
                const moved = translateAnnotation(prev, id, dx, dy);
                return pushSnapshot(moved, before);
              });
              setHasUnsavedEdits(true);
            }}
            onZoomChange={(next) => {
              const out = doc ? getOutputSize(doc) : { width: 1, height: 1 };
              setZoom(clampZoom(next, out.width, out.height));
            }}
            stageRef={stageRef}
          />
          <SeamsPanel
            open={showSeams && doc.seamYs.length > 0}
            seamYs={doc.seamYs}
            seamFrames={doc.seamFrames}
            gaps={doc.gaps}
            meta={sessionMeta}
            busy={restitching}
            onJumpToSeam={handleJumpToSeam}
            onNudgeSeam={handleNudgeSeam}
            onDropFrame={handleDropFrameAtSeam}
            onResetAll={() => void applyRestitch([], {})}
            onClose={() => setShowSeams(false)}
          />
        </div>
      ) : (
        <main className="stage-area">
          <EmptyState
            dragActive={dragActive}
            captureHotkey={settingsState.capture_hotkey}
            recentCaptures={recentCaptures}
            onCapture={() => void handleCapture()}
            onOpen={() => void handleOpen()}
            onPaste={() => void handlePaste()}
            onOpenRecent={(entry) => void handleOpenRecent(entry)}
            onRevealRecent={(path) => {
              void revealInFolder(path).catch((err) =>
                pushToast({
                  kind: "error",
                  message: "Couldn't open folder",
                  subtitle: err instanceof Error ? err.message : String(err),
                }),
              );
            }}
            onRemoveRecent={(id) => void handleRemoveRecent(id)}
            onClearRecent={() => void handleClearRecent()}
          />
        </main>
      )}

      <StatusFooter
        statusMessage={doc ? TOOL_FOOTER_HINTS[tool] : "Ready"}
        hasDoc={Boolean(doc)}
        zoom={zoom}
        telemetryText={telemetryText}
        onZoomIn={() => stepZoom(1)}
        onZoomOut={() => stepZoom(-1)}
        onFit={() => {
          if (outSize) fitToViewport(outSize.width, outSize.height);
        }}
        onActualSize={() => setZoom(1.0)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />

      <OcrModal
        state={ocrModal}
        onClose={() => setOcrModal((prev) => ({ ...prev, open: false }))}
        onCopyText={async (text) => {
          await copyTextToClipboard(text);
          pushToast({ kind: "success", message: "Copied text to clipboard" });
        }}
      />

      <SettingsModal
        open={settingsOpen}
        settings={settingsState}
        resolvedDefaultDir={resolvedExportDir}
        appVersion={appVersion}
        updateStatus={updateStatus}
        updateInfo={updateInfo}
        updateError={updateError}
        updateProgress={updateProgress}
        lastUpdateCheckAt={lastUpdateCheckAt}
        hasUnsavedEdits={hasUnsavedEdits}
        confirmRestartUpdate={confirmRestartUpdate}
        saving={savingSettings}
        saveError={settingsSaveError}
        initialSection={settingsSection}
        onClose={() => {
          setSettingsSaveError(null);
          setConfirmRestartUpdate(false);
          setSettingsOpen(false);
        }}
        onSave={handleSaveSettings}
        onOpenFolder={(dir) => {
          void revealInFolder(dir).catch((err) =>
            pushToast({
              kind: "error",
              message: "Couldn't open folder",
              subtitle: err instanceof Error ? err.message : String(err),
            }),
          );
        }}
        onCheckUpdates={() => void handleCheckUpdates()}
        onInstallUpdate={() => void handleInstallUpdate(false)}
        onCancelRestartConfirm={() => setConfirmRestartUpdate(false)}
        onConfirmRestartUpdate={() => void handleInstallUpdate(true)}
        onOpenReleases={() => {
          void openReleasesPage().catch((err) =>
            pushToast({
              kind: "error",
              message: "Couldn't open Releases page",
              subtitle: err instanceof Error ? err.message : String(err),
            }),
          );
        }}
        onOpenChangelog={() => {
          setSettingsSaveError(null);
          setConfirmRestartUpdate(false);
          setSettingsOpen(false);
          setWhatsNewMode("history");
          setWhatsNewFromVersion(null);
          setWhatsNewOpen(true);
        }}
      />

      <ShortcutsModal
        open={shortcutsOpen}
        captureHotkey={settingsState.capture_hotkey}
        captureHotkeyAlt={settingsState.capture_hotkey_alt}
        ocrHotkey={settingsState.ocr_hotkey}
        replaceWinShiftS={settingsState.replace_win_shift_s}
        replacePrintScreen={settingsState.replace_print_screen}
        onClose={() => setShortcutsOpen(false)}
      />

      <WhatsNewModal
        open={whatsNewOpen}
        mode={whatsNewMode}
        currentVersion={appVersion}
        fromVersion={whatsNewFromVersion}
        onClose={() => setWhatsNewOpen(false)}
        onOpenReleases={() => {
          void openReleasesPage().catch((err) =>
            pushToast({
              kind: "error",
              message: "Couldn't open Releases page",
              subtitle: err instanceof Error ? err.message : String(err),
            }),
          );
        }}
      />
    </div>
  );
}

export function App() {
  const hash = typeof window !== "undefined" ? window.location.hash : "";
  if (hash === "#/region-selector") return <RegionSelectorView />;
  if (hash === "#/region-border") return <RegionBorderView />;
  if (hash === "#/capture-hud") return <CaptureHudView />;
  if (hash.startsWith("#/capture-countdown")) return <CaptureCountdownView />;
  if (hash === "#/tray-menu") return <TrayMenuView />;
  if (hash === "#/quick-toast") return <QuickToastView />;
  if (hash.startsWith("#/pin")) return <PinnedWindowView />;
  return <StudioApp />;
}

export default App;
