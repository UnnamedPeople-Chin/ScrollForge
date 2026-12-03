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
  createDocument,
  exportCompositePngBase64,
  getOutputSize,
  pushSnapshot,
  redoDocument,
  removeAnnotations,
  translateAnnotation,
  undoDocument,
} from "./lib/documentModel";
import {
  beginRegionSelection,
  copyCompositeImage,
  exportCompositePdfDialog,
  getSettings,
  isTauriRuntime,
  listenEvent,
  openImageDialog,
  pasteClipboardImage,
  saveAllFramesDialog,
  saveCompositeDialog,
  takeLatestCapture,
  updateSettings,
} from "./lib/tauriApi";
import type {
  AnnotationItem,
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

function StudioApp() {
  const [theme, setTheme] = useState<ThemeMode>("dark");
  const [doc, setDoc] = useState<DocumentState | null>(null);
  const [baseImage, setBaseImage] = useState<HTMLImageElement | null>(null);
  const [tool, setTool] = useState<ToolId>("select");
  const [shape, setShape] = useState<ShapeKind>("Rectangle");
  const [color, setColor] = useState<string>(INK_COLORS[0]);
  const [size, setSize] = useState<number>(4);
  const [zoom, setZoom] = useState<number>(1.0);
  const [showSeams, setShowSeams] = useState<boolean>(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pendingCrop, setPendingCrop] = useState<CropRect | null>(null);
  const [capturing, setCapturing] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string>("Ready");
  const [banner, setBanner] = useState<{ text: string; severity: "warning" | "error" } | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastLoadedRef = useRef<string | null>(null);

  const applyTheme = useCallback((nextTheme: ThemeMode, persist = true) => {
    setTheme(nextTheme);
    document.documentElement.dataset.theme = nextTheme;
    if (persist) {
      void updateSettings({
        theme: nextTheme,
        default_export_dir: null,
        stitch_min_confidence: 0.78,
      });
    }
  }, []);

  useEffect(() => {
    void getSettings().then((s) => {
      const t: ThemeMode = s.theme === "light" ? "light" : "dark";
      setTheme(t);
      document.documentElement.dataset.theme = t;
    });
  }, []);

  const fitToViewport = useCallback(
    (docWidth: number, docHeight: number) => {
      const el = stageRef.current;
      const vw = el ? Math.max(160, el.clientWidth - 96) : 960;
      const vh = el ? Math.max(160, el.clientHeight - 96) : 560;
      const scaleW = vw / Math.max(1, docWidth);
      const scaleH = vh / Math.max(1, docHeight);
      const next = docHeight > docWidth * 1.6 ? Math.min(1, scaleW) : Math.min(1, scaleW, scaleH);
      setZoom(Math.max(0.15, Math.round(next * 100) / 100));
    },
    [],
  );

  const loadImagePayload = useCallback(
    (params: {
      imageBase64: string;
      width: number;
      height: number;
      filename: string;
      usedFrames?: number;
      seamYs?: number[];
      gaps?: CaptureCompletedPayload["gaps"];
    }) => {
      const nextDoc = createDocument(params);
      const img = new Image();
      img.onload = () => {
        setBaseImage(img);
        setDoc(nextDoc);
        setSelectedId(null);
        setPendingCrop(null);
        setBanner(
          params.gaps && params.gaps.length > 0
            ? {
                severity: "warning",
                text: `Detected ${params.gaps.length} scroll gap(s) where frames had low overlap. Toggle Seams or Save All to inspect raw frames.`,
              }
            : null,
        );
        setShowSeams(Boolean(params.gaps && params.gaps.length > 0));
        setStatusMessage(
          params.usedFrames && params.usedFrames > 1
            ? `Stitched ${params.usedFrames} frames · Ready`
            : `Loaded ${params.filename}`,
        );
        requestAnimationFrame(() => fitToViewport(params.width, params.height));
      };
      img.src = `data:image/png;base64,${params.imageBase64}`;
    },
    [fitToViewport],
  );

  useEffect(() => {
    let unlistenDone: (() => void) | null = null;
    let unlistenCancel: (() => void) | null = null;

    const applyCaptured = (payload: CaptureCompletedPayload) => {
      if (lastLoadedRef.current === payload.filename) return;
      lastLoadedRef.current = payload.filename;
      setCapturing(false);
      loadImagePayload({
        imageBase64: payload.image_base64,
        width: payload.width,
        height: payload.height,
        filename: payload.filename,
        usedFrames: payload.used_frames,
        seamYs: payload.seam_ys,
        gaps: payload.gaps,
      });
    };

    const syncLatest = () => {
      if (!isTauriRuntime()) return;
      void takeLatestCapture()
        .then((payload) => {
          if (payload) applyCaptured(payload);
        })
        .catch(() => {});
    };

    syncLatest();
    window.addEventListener("focus", syncLatest);

    void listenEvent<CaptureCompletedPayload>("capture-completed", applyCaptured).then((fn) => {
      unlistenDone = fn;
    });

    void listenEvent<void>("capture-cancelled", () => {
      setCapturing(false);
      setStatusMessage("Capture cancelled");
    }).then((fn) => {
      unlistenCancel = fn;
    });

    return () => {
      window.removeEventListener("focus", syncLatest);
      if (unlistenDone) unlistenDone();
      if (unlistenCancel) unlistenCancel();
    };
  }, [loadImagePayload]);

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
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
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
    if (!doc || !baseImage) return;
    try {
      const b64 = exportCompositePngBase64(baseImage, doc);
      const saved = await saveCompositeDialog(b64, doc.filename);
      if (saved) setStatusMessage(`Saved ${saved}`);
    } catch (err) {
      setBanner({ severity: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }, [baseImage, doc]);

  const handleSaveAll = useCallback(async () => {
    if (!doc || !baseImage) return;
    try {
      const b64 = exportCompositePngBase64(baseImage, doc);
      const prefix = doc.filename.replace(/\.[^.]+$/, "") || "scrollforge";
      const count = await saveAllFramesDialog(b64, prefix);
      if (count !== null) setStatusMessage(`Saved ${count} file(s)`);
    } catch (err) {
      setBanner({ severity: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }, [baseImage, doc]);

  const handleCopy = useCallback(async () => {
    if (!doc || !baseImage) return;
    try {
      const b64 = exportCompositePngBase64(baseImage, doc);
      await copyCompositeImage(b64);
      setStatusMessage("Copied composite image to clipboard");
    } catch (err) {
      setBanner({ severity: "error", text: err instanceof Error ? err.message : String(err) });
    }
  }, [baseImage, doc]);

  const handleExportPdf = useCallback(
    async (mode: PdfMode) => {
      if (!doc || !baseImage) return;
      try {
        const b64 = exportCompositePngBase64(baseImage, doc);
        const saved = await exportCompositePdfDialog(b64, doc.filename, mode);
        if (saved) setStatusMessage(`Exported ${mode} PDF`);
      } catch (err) {
        setBanner({ severity: "error", text: err instanceof Error ? err.message : String(err) });
      }
    },
    [baseImage, doc],
  );

  const handleApplyCrop = useCallback(
    (crop: CropRect) => {
      if (!doc) return;
      try {
        setDoc(applyCrop(doc, crop));
        setPendingCrop(null);
        setTool("select");
        setStatusMessage("Crop applied");
      } catch (err) {
        setBanner({ severity: "warning", text: err instanceof Error ? err.message : String(err) });
      }
    },
    [doc],
  );

  const handleUndo = useCallback(() => {
    if (!doc) return;
    setSelectedId(null);
    setDoc(undoDocument(doc));
  }, [doc]);

  const handleRedo = useCallback(() => {
    if (!doc) return;
    setSelectedId(null);
    setDoc(redoDocument(doc));
  }, [doc]);

  const handleDeleteSelected = useCallback(() => {
    if (!doc || !selectedId) return;
    setDoc(removeAnnotations(doc, [selectedId]));
    setSelectedId(null);
    setStatusMessage("Deleted selected annotation");
  }, [doc, selectedId]);

  const selectToolSafe = useCallback((nextTool: ToolId) => {
    setTool(nextTool);
    if (nextTool !== "crop") setPendingCrop(null);
    if (nextTool !== "select") setSelectedId(null);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA");
      if (inInput) return;

      if (e.key === "F9") {
        e.preventDefault();
        void handleCapture();
        return;
      }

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
        } else if (k === "c" && doc) {
          e.preventDefault();
          void handleCopy();
        } else if (k === "e") {
          e.preventDefault();
          void handleExportPdf("continuous");
        } else if (k === "z") {
          e.preventDefault();
          handleUndo();
        } else if (k === "y") {
          e.preventDefault();
          handleRedo();
        } else if (e.key === "=" || e.key === "+") {
          e.preventDefault();
          setZoom((z) => Math.min(4, Math.round((z + 0.15) * 100) / 100));
        } else if (e.key === "-") {
          e.preventDefault();
          setZoom((z) => Math.max(0.15, Math.round((z - 0.15) * 100) / 100));
        } else if (e.key === "0" && doc) {
          e.preventDefault();
          const out = getOutputSize(doc);
          fitToViewport(out.width, out.height);
        }
        return;
      }

      if (!doc) return;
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
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    doc,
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
    tool,
  ]);

  const outSize = doc ? getOutputSize(doc) : null;
  const telemetryText =
    doc && outSize
      ? `${outSize.width} x ${outSize.height} px · ${doc.usedFrames} frame(s) · ${doc.gaps.length} gap(s)`
      : "No image";

  return (
    <div className="studio-shell">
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
          role="status"
          className="flex items-center justify-between px-4 py-1.5 text-[12px] font-medium"
          style={{
            background: banner.severity === "error" ? "var(--danger-bg)" : "var(--warn-bg)",
            color: banner.severity === "error" ? "var(--danger)" : "var(--warn-text)",
            borderBottom: "1px solid var(--bd)",
          }}
        >
          <span>{banner.text}</span>
          <button type="button" className="opt-btn" onClick={() => setBanner(null)}>
            Dismiss
          </button>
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
          onSelectId={setSelectedId}
          onPendingCropChange={setPendingCrop}
          onApplyCrop={handleApplyCrop}
          onAddAnnotation={(ann: AnnotationItem) => setDoc((prev) => (prev ? addAnnotation(prev, ann) : prev))}
          onRemoveAnnotation={(id: string) => {
            setDoc((prev) => (prev ? removeAnnotations(prev, [id]) : prev));
            if (selectedId === id) setSelectedId(null);
          }}
          onTranslateAnnotation={(id: string, dx: number, dy: number) =>
            setDoc((prev) => (prev ? translateAnnotation(prev, id, dx, dy) : prev))
          }
          onCommitDragSnapshot={(snap: DocumentSnapshot) =>
            setDoc((prev) => (prev ? pushSnapshot(prev, snap) : prev))
          }
          onZoomChange={(next) => setZoom(Math.max(0.15, Math.min(4, Math.round(next * 100) / 100)))}
          stageRef={stageRef}
        />
      ) : (
        <main className="stage-area">
          <EmptyState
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
        onZoomIn={() => setZoom((z) => Math.min(4, Math.round((z + 0.15) * 100) / 100))}
        onZoomOut={() => setZoom((z) => Math.max(0.15, Math.round((z - 0.15) * 100) / 100))}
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
