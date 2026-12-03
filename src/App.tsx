import { useCallback, useEffect, useRef, useState } from "react";
import { CanvasStage } from "./components/CanvasStage";
import { EmptyState } from "./components/EmptyState";
import { HeaderBar } from "./components/HeaderBar";
import { INK_COLORS, OptionsBar } from "./components/OptionsBar";
import { CaptureHudView, RegionBorderView, RegionSelectorView } from "./components/OverlayViews";
import { StatusFooter } from "./components/StatusFooter";
import { ToolDock } from "./components/ToolDock";
import {
  addAnnotation,
  applyCrop,
  clampZoom,
  createDocument,
  exportCompositePngBase64,
  getOutputSize,
  MAX_CANVAS_AREA,
  MAX_CANVAS_SIDE,
  pushSnapshot,
  redoDocument,
  removeAnnotations,
  removeAnnotationsBatch,
  translateAnnotation,
  undoDocument,
  zoomStep,
} from "./lib/documentModel";
import {
  beginRegionSelection,
  copyCompositeImage,
  exportCompositePdfDialog,
  getSettings,
  isTauriRuntime,
  listenEvent,
  openImageDialog,
  openImageFile,
  pasteClipboardImage,
  saveAllFramesDialog,
  saveCompositeDialog,
  takeLatestCapture,
  updateSettings,
} from "./lib/tauriApi";
import type {
  AnnotationItem,
  AppSettings,
  CaptureCompletedPayload,
  CropRect,
  DocumentSnapshot,
  DocumentState,
  PdfMode,
  ShapeKind,
  ThemeMode,
  ToolId,
} from "./types/studio";

const SHORTCUT_TOOLS: Record<string, ToolId> = {
  v: "select",
  h: "pan",
  c: "crop",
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
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function StudioApp() {
  const [theme, setTheme] = useState<ThemeMode>("dark");
  const [doc, setDoc] = useState<DocumentState | null>(null);
  const [baseImage, setBaseImage] = useState<HTMLImageElement | null>(null);
  const [tool, setTool] = useState<ToolId>("select");
  const [shape, setShape] = useState<ShapeKind>("Rectangle");
  const [color, setColor] = useState<string>(INK_COLORS[0]);
  const [toolSizes, setToolSizes] = useState<Record<ToolId, number>>(DEFAULT_TOOL_SIZES);
  const [zoom, setZoom] = useState<number>(1.0);
  const [showSeams, setShowSeams] = useState<boolean>(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pendingCrop, setPendingCrop] = useState<CropRect | null>(null);
  const [capturing, setCapturing] = useState<boolean>(false);
  const [exporting, setExporting] = useState<boolean>(false);
  const [spacePanning, setSpacePanning] = useState<boolean>(false);
  const [dragActive, setDragActive] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string>("Ready");
  const [banner, setBanner] = useState<{
    text: string;
    severity: "warning" | "error";
    actionLabel?: string;
    onAction?: () => void;
  } | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastLoadedRef = useRef<string | null>(null);
  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS);
  const docRef = useRef<DocumentState | null>(null);
  const baseImageRef = useRef<HTMLImageElement | null>(null);
  const previousDocRef = useRef<{ doc: DocumentState; baseImage: HTMLImageElement } | null>(null);

  docRef.current = doc;
  baseImageRef.current = baseImage;

  const size = toolSizes[tool] ?? 4;
  const setSize = useCallback(
    (nextSize: number) => {
      setToolSizes((prev) => ({ ...prev, [tool]: nextSize }));
    },
    [tool],
  );

  const applyTheme = useCallback((nextTheme: ThemeMode, persist = true) => {
    setTheme(nextTheme);
    document.documentElement.dataset.theme = nextTheme;
    try {
      localStorage.setItem("scrollforge_theme", nextTheme);
    } catch {
      // ignore storage errors
    }
    if (persist) {
      const nextSettings: AppSettings = { ...settingsRef.current, theme: nextTheme };
      settingsRef.current = nextSettings;
      void updateSettings(nextSettings);
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    void getSettings().then((s) => {
      if (disposed) return;
      settingsRef.current = s;
      const t: ThemeMode = s.theme === "light" ? "light" : "dark";
      setTheme(t);
      document.documentElement.dataset.theme = t;
      try {
        localStorage.setItem("scrollforge_theme", t);
      } catch {
        // ignore
      }
    });
    return () => {
      disposed = true;
    };
  }, []);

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
    setSelectedId(null);
    setPendingCrop(null);
    setBanner(null);
    setStatusMessage(`Restored ${prev.doc.filename}`);
  }, []);

  const loadImagePayload = useCallback(
    (params: {
      imageBase64: string;
      width: number;
      height: number;
      filename: string;
      usedFrames?: number;
      seamYs?: number[];
      gaps?: CaptureCompletedPayload["gaps"];
      reachedLimit?: boolean;
    }) => {
      if (
        params.width > MAX_CANVAS_SIDE ||
        params.height > MAX_CANVAS_SIDE ||
        params.width * params.height > MAX_CANVAS_AREA
      ) {
        setBanner({
          severity: "error",
          text: `Image (${params.width}x${params.height}) exceeds maximum supported dimensions (${MAX_CANVAS_SIDE}px side / 200M px).`,
        });
        return;
      }

      const nextDoc = createDocument(params);
      const img = new Image();
      img.onload = () => {
        const prevDoc = docRef.current;
        const prevImg = baseImageRef.current;
        const hadEdits = Boolean(prevDoc && prevImg && prevDoc.undoStack.length > 0);
        if (hadEdits && prevDoc && prevImg) {
          previousDocRef.current = { doc: prevDoc, baseImage: prevImg };
        } else {
          previousDocRef.current = null;
        }

        setBaseImage(img);
        setDoc(nextDoc);
        setSelectedId(null);
        setPendingCrop(null);

        if (params.gaps && params.gaps.length > 0) {
          setBanner({
            severity: "warning",
            text: `Detected ${params.gaps.length} scroll gap(s) where frames had low overlap. Toggle Seams or Save All to inspect raw frames.`,
          });
        } else if (params.reachedLimit) {
          setBanner({
            severity: "warning",
            text: "Capture reached the 30,000 px height limit and was trimmed to fit cleanly.",
          });
        } else if (hadEdits) {
          setBanner({
            severity: "warning",
            text: "Replaced previous image",
            actionLabel: "Undo",
            onAction: restorePreviousDoc,
          });
        } else {
          setBanner(null);
        }

        setShowSeams(Boolean(params.gaps && params.gaps.length > 0));
        setStatusMessage(
          params.usedFrames && params.usedFrames > 1
            ? `Stitched ${params.usedFrames} frames · Ready`
            : `Loaded ${params.filename}`,
        );
        requestAnimationFrame(() => {
          fitToViewport(params.width, params.height);
          if (stageRef.current) {
            stageRef.current.scrollTop = 0;
            stageRef.current.scrollLeft = 0;
          }
        });
      };
      img.onerror = () => {
        setBanner({
          severity: "error",
          text: `Could not decode image "${params.filename}".`,
        });
        setStatusMessage("Image decode failed");
      };
      img.src = `data:image/png;base64,${params.imageBase64}`;
    },
    [fitToViewport, restorePreviousDoc],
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
        gaps: payload.gaps,
        reachedLimit: payload.reached_limit,
      });
    };

    const syncLatest = () => {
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
      setStatusMessage("Capture cancelled");
    }).then((fn) => {
      if (disposed) fn();
      else unlistenCancel = fn;
    });

    void listenEvent<{ message: string }>("capture-failed", (payload) => {
      setCapturing(false);
      setBanner({ severity: "error", text: payload?.message || "Capture failed" });
      setStatusMessage("Capture failed");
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
  }, [loadImagePayload]);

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
                setBanner({
                  severity: "error",
                  text: err instanceof Error ? err.message : String(err),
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
  }, [loadImagePayload]);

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
          setBanner({ severity: "error", text: `Could not read image "${file.name}".` });
        };
        img.src = dataUrl;
      };
      reader.readAsDataURL(file);
    },
    [loadImagePayload],
  );

  const handleCapture = useCallback(async () => {
    setBanner(null);
    setCapturing(true);
    setStatusMessage("Select a region on screen...");
    try {
      await beginRegionSelection();
    } catch (err) {
      setCapturing(false);
      setBanner({ severity: "error", text: err instanceof Error ? err.message : String(err) });
      setStatusMessage("Capture failed");
    }
  }, []);

  const handleOpen = useCallback(async () => {
    setBanner(null);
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
      setBanner({ severity: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }, [loadImagePayload]);

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    loadBrowserFile(file);
    e.target.value = "";
  };

  const handlePaste = useCallback(async () => {
    setBanner(null);
    try {
      const payload = await pasteClipboardImage();
      loadImagePayload({
        imageBase64: payload.image_base64,
        width: payload.width,
        height: payload.height,
        filename: payload.filename,
      });
    } catch (err) {
      setBanner({ severity: "warning", text: err instanceof Error ? err.message : String(err) });
    }
  }, [loadImagePayload]);

  const handleSave = useCallback(async () => {
    if (!doc || !baseImage || exporting) return;
    setExporting(true);
    try {
      const b64 = exportCompositePngBase64(baseImage, doc);
      const saved = await saveCompositeDialog(b64, doc.filename);
      if (saved) setStatusMessage(`Saved ${saved}`);
    } catch (err) {
      setBanner({ severity: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setExporting(false);
    }
  }, [baseImage, doc, exporting]);

  const handleSaveAll = useCallback(async () => {
    if (!doc || !baseImage || exporting) return;
    setExporting(true);
    try {
      const b64 = exportCompositePngBase64(baseImage, doc);
      const prefix = doc.filename.replace(/\.[^.]+$/, "") || "scrollforge";
      const count = await saveAllFramesDialog(b64, prefix);
      if (count !== null) setStatusMessage(`Saved ${count} file(s)`);
    } catch (err) {
      setBanner({ severity: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setExporting(false);
    }
  }, [baseImage, doc, exporting]);

  const handleCopy = useCallback(async () => {
    if (!doc || !baseImage || exporting) return;
    setExporting(true);
    try {
      const b64 = exportCompositePngBase64(baseImage, doc);
      await copyCompositeImage(b64);
      setStatusMessage("Copied composite image to clipboard");
    } catch (err) {
      setBanner({ severity: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setExporting(false);
    }
  }, [baseImage, doc, exporting]);

  const handleExportPdf = useCallback(
    async (mode: PdfMode) => {
      if (!doc || !baseImage || exporting) return;
      setExporting(true);
      try {
        const b64 = exportCompositePngBase64(baseImage, doc);
        const saved = await exportCompositePdfDialog(b64, doc.filename, mode);
        if (saved) setStatusMessage(`Exported ${mode} PDF`);
      } catch (err) {
        setBanner({ severity: "error", text: err instanceof Error ? err.message : String(err) });
      } finally {
        setExporting(false);
      }
    },
    [baseImage, doc, exporting],
  );

  const handleApplyCrop = useCallback((crop: CropRect) => {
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
      setBanner({ severity: "warning", text: cropErr });
    } else {
      setPendingCrop(null);
      setTool("select");
      setStatusMessage("Crop applied");
    }
  }, []);

  const handleUndo = useCallback(() => {
    setSelectedId(null);
    setDoc((prev) => (prev ? undoDocument(prev) : prev));
  }, []);

  const handleRedo = useCallback(() => {
    setSelectedId(null);
    setDoc((prev) => (prev ? redoDocument(prev) : prev));
  }, []);

  const handleDeleteSelected = useCallback(() => {
    if (!selectedId) return;
    const idToRemove = selectedId;
    setDoc((prev) => (prev ? removeAnnotations(prev, [idToRemove]) : prev));
    setSelectedId(null);
    setStatusMessage("Deleted selected annotation");
  }, [selectedId]);

  const selectToolSafe = useCallback((nextTool: ToolId) => {
    setTool(nextTool);
    if (nextTool !== "crop") setPendingCrop(null);
    if (nextTool !== "select") setSelectedId(null);
  }, []);

  const stepZoom = useCallback((dir: 1 | -1) => {
    const curDoc = docRef.current;
    const out = curDoc ? getOutputSize(curDoc) : { width: 1, height: 1 };
    setZoom((z) => zoomStep(z, dir, out.width, out.height));
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;

      if (e.key === " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (docRef.current) {
          e.preventDefault();
          setSpacePanning(true);
        }
        return;
      }

      if (e.key === "F9") {
        e.preventDefault();
        void handleCapture();
        return;
      }

      if (e.altKey) return;

      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === "o") {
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
        if (pendingCrop) setPendingCrop(null);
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
    handleRedo,
    handleSave,
    handleSaveAll,
    handleUndo,
    pendingCrop,
    selectToolSafe,
    selectedId,
    stepZoom,
    tool,
  ]);

  const outSize = doc ? getOutputSize(doc) : null;
  const telemetryText =
    doc && outSize
      ? `${outSize.width} x ${outSize.height} px · ${doc.usedFrames} frame(s) · ${doc.gaps.length} gap(s)`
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
        onOpen={() => void handleOpen()}
        onPaste={() => void handlePaste()}
        onThemeChange={(t) => applyTheme(t)}
        onCapture={() => void handleCapture()}
      />

      <ToolDock
        hasDoc={Boolean(doc)}
        exporting={exporting}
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
        onExportPdf={(m) => void handleExportPdf(m)}
      />

      <OptionsBar
        hasDoc={Boolean(doc)}
        tool={tool}
        color={color}
        size={size}
        shape={shape}
        hasSelection={Boolean(selectedId)}
        hasPendingCrop={Boolean(pendingCrop)}
        onColorChange={setColor}
        onSizeChange={setSize}
        onShapeChange={setShape}
        onDeleteSelected={handleDeleteSelected}
        onCancelCrop={() => setPendingCrop(null)}
        onApplyCrop={() => {
          if (pendingCrop) handleApplyCrop(pendingCrop);
        }}
      />

      {banner ? (
        <div
          role={banner.severity === "error" ? "alert" : "status"}
          className="flex items-center justify-between gap-2 px-4 py-1.5 text-[12px] font-medium"
          style={{
            background: banner.severity === "error" ? "var(--danger-bg)" : "var(--warn-bg)",
            color: banner.severity === "error" ? "var(--danger)" : "var(--warn-text)",
            borderBottom: "1px solid var(--bd)",
          }}
        >
          <span>{banner.text}</span>
          <div className="flex items-center gap-2">
            {banner.actionLabel && banner.onAction && (
              <button type="button" className="opt-btn" onClick={banner.onAction}>
                {banner.actionLabel}
              </button>
            )}
            <button type="button" className="opt-btn" onClick={() => setBanner(null)}>
              Dismiss
            </button>
          </div>
        </div>
      ) : (
        <div className="hidden" />
      )}

      {doc && baseImage ? (
        <CanvasStage
          doc={doc}
          baseImage={baseImage}
          tool={tool}
          color={color}
          size={size}
          shape={shape}
          zoom={zoom}
          showSeams={showSeams}
          selectedId={selectedId}
          pendingCrop={pendingCrop}
          spacePanning={spacePanning}
          onSelectId={setSelectedId}
          onPendingCropChange={setPendingCrop}
          onApplyCrop={handleApplyCrop}
          onAddAnnotation={(ann: AnnotationItem) =>
            setDoc((prev) => (prev ? addAnnotation(prev, ann) : prev))
          }
          onRemoveAnnotationsBatch={(ids: string[], before: DocumentSnapshot) => {
            setDoc((prev) => (prev ? removeAnnotationsBatch(prev, ids, before) : prev));
            if (selectedId && ids.includes(selectedId)) setSelectedId(null);
          }}
          onCommitTranslate={(id: string, dx: number, dy: number, before: DocumentSnapshot) => {
            setDoc((prev) => {
              if (!prev) return prev;
              const moved = translateAnnotation(prev, id, dx, dy);
              return pushSnapshot(moved, before);
            });
          }}
          onZoomChange={(next) => {
            const out = doc ? getOutputSize(doc) : { width: 1, height: 1 };
            setZoom(clampZoom(next, out.width, out.height));
          }}
          stageRef={stageRef}
        />
      ) : (
        <main className="stage-area">
          <EmptyState
            dragActive={dragActive}
            onCapture={() => void handleCapture()}
            onOpen={() => void handleOpen()}
            onPaste={() => void handlePaste()}
          />
        </main>
      )}

      <StatusFooter
        statusMessage={statusMessage}
        hasDoc={Boolean(doc)}
        zoom={zoom}
        telemetryText={telemetryText}
        onZoomIn={() => stepZoom(1)}
        onZoomOut={() => stepZoom(-1)}
        onFit={() => {
          if (outSize) fitToViewport(outSize.width, outSize.height);
        }}
        onActualSize={() => setZoom(1.0)}
      />
    </div>
  );
}

export function App() {
  const hash = typeof window !== "undefined" ? window.location.hash : "";
  if (hash === "#/region-selector") return <RegionSelectorView />;
  if (hash === "#/region-border") return <RegionBorderView />;
  if (hash === "#/capture-hud") return <CaptureHudView />;
  return <StudioApp />;
}

export default App;
