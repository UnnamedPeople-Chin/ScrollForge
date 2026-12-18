import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CopyMorphIcon, Icon } from "../lib/icons";
import { useSlidingIndicator } from "../lib/motion";
import {
  buildSelectionPayloadFromPhysical,
  buildSelectionPayloadFromViewport,
  clampBarCustomPosition,
  classifyBarProximity,
  computeDragRect,
  computeLoupePosition,
  findHoveredMonitor,
  findHoveredWindow,
  rectToViewport,
  rgbToHex,
  shouldAutoFlipBar,
  viewportPointToPhysical,
  viewportRectToPhysical,
  type BarDock,
} from "../lib/selectorGeometry";
import {
  cancelCapture,
  copyCompositeImage,
  copyTextToClipboard,
  delayRegionSelection,
  finishScrollCapture,
  getCaptureStatus,
  getPinnedImage,
  getSelectorBackdrop,
  instantCaptureRegion,
  isTauriRuntime,
  listenEvent,
  manualSnap,
  quickOcrRegion,
  setAutoScroll,
  setAutoScrollDirection,
  startScrollCapture,
} from "../lib/tauriApi";
import type {
  CaptureActionMode,
  CaptureProgressPayload,
  CaptureTargetMode,
  CountdownTickPayload,
  ImagePayload,
  SelectionPayload,
  SelectorBackdropPayload,
} from "../types/studio";

const SELECTOR_MODE_KEY = "scrollforge_selector_mode";
const SELECTOR_ACTION_KEY = "scrollforge_selector_action";
const LOUPE_W = 128;
const LOUPE_H = 186;
const CURSOR_TAG_W = 86;
const CURSOR_TAG_H = 26;

const ACTION_META: Record<
  CaptureActionMode,
  { badge: string; label: string; verb: string; icon: "scroll" | "snap" | "ocr" }
> = {
  scroll: { badge: "SCROLL", label: "Scroll", verb: "scroll capture", icon: "scroll" },
  snap: { badge: "SNAP", label: "Snap", verb: "snap", icon: "snap" },
  ocr: { badge: "OCR", label: "OCR", verb: "extract text from", icon: "ocr" },
};

function readStoredMode(): CaptureTargetMode {
  try {
    const val = localStorage.getItem(SELECTOR_MODE_KEY);
    if (val === "region" || val === "window" || val === "fullscreen") return val;
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
  return "region";
}

function readStoredAction(): CaptureActionMode {
  try {
    const val = localStorage.getItem(SELECTOR_ACTION_KEY);
    if (val === "scroll" || val === "snap") return val;
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
  return "scroll";
}

export function RegionSelectorView() {
  const modeSegRef = useRef<HTMLDivElement>(null);
  const actionSegRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const offscreenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const offscreenSizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const loupeCanvasRef = useRef<HTMLCanvasElement>(null);
  const originRef = useRef<{ x: number; y: number } | null>(null);
  const pressStartRef = useRef<{ x: number; y: number } | null>(null);
  const barRegionPressRef = useRef<{ x: number; y: number } | null>(null);
  const suppressBarClickRef = useRef<boolean>(false);
  const barMoveRef = useRef<{ offsetX: number; offsetY: number; width: number; height: number } | null>(
    null,
  );
  const shiftHeldRef = useRef<boolean>(false);
  const barNearRef = useRef<boolean>(false);
  const copiedTimerRef = useRef<number | null>(null);
  const busyRef = useRef<boolean>(false);

  const [backdrop, setBackdrop] = useState<SelectorBackdropPayload | null>(null);
  const [backdropReady, setBackdropReady] = useState<boolean>(false);
  const [mode, setModeState] = useState<CaptureTargetMode>(readStoredMode);
  const [action, setActionState] = useState<CaptureActionMode>(readStoredAction);
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>(null);
  const [curr, setCurr] = useState<{ x: number; y: number } | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [shiftHeld, setShiftHeld] = useState<boolean>(false);
  const [overBar, setOverBar] = useState<boolean>(false);
  const [barNear, setBarNear] = useState<boolean>(false);
  const [barDock, setBarDock] = useState<BarDock>("top");
  const [barCustomPos, setBarCustomPos] = useState<{ x: number; y: number } | null>(null);
  const [draggingBar, setDraggingBar] = useState<boolean>(false);
  const [lastHovered, setLastHovered] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const [hexInfo, setHexInfo] = useState<{ hex: string; physX: number; physY: number }>({
    hex: "#0B0B0B",
    physX: 0,
    physY: 0,
  });
  const [copiedHex, setCopiedHex] = useState<string | null>(null);
  const [viewport, setViewport] = useState<{ vw: number; vh: number }>(() => ({
    vw: typeof window !== "undefined" ? Math.max(1, window.innerWidth) : 1920,
    vh: typeof window !== "undefined" ? Math.max(1, window.innerHeight) : 1080,
  }));

  const modePill = useSlidingIndicator(modeSegRef, mode, true);
  const actionPill = useSlidingIndicator(actionSegRef, action, true);

  const updateOrigin = useCallback((pt: { x: number; y: number } | null) => {
    originRef.current = pt;
    setOrigin(pt);
  }, []);

  const updateBarNear = useCallback((next: boolean) => {
    barNearRef.current = next;
    setBarNear(next);
  }, []);

  const toggleBarDock = useCallback(() => {
    setBarCustomPos(null);
    updateBarNear(false);
    setOverBar(false);
    setBarDock((prev) => (prev === "top" ? "bottom" : "top"));
  }, [updateBarNear]);

  const setMode = useCallback(
    (next: CaptureTargetMode) => {
      setModeState(next);
      updateOrigin(null);
      setCurr(null);
      pressStartRef.current = null;
      barRegionPressRef.current = null;
      updateBarNear(false);
      try {
        localStorage.setItem(SELECTOR_MODE_KEY, next);
      } catch {
        // Ignore storage access errors.
      }
    },
    [updateOrigin, updateBarNear],
  );

  const setAction = useCallback((next: CaptureActionMode) => {
    setActionState(next);
    if (next === "scroll" || next === "snap") {
      try {
        localStorage.setItem(SELECTOR_ACTION_KEY, next);
      } catch {
        // Ignore storage access errors.
      }
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlistenSetAction: (() => void) | null = null;

    getSelectorBackdrop()
      .then((data) => {
        if (disposed) return;
        setBackdrop(data);
        setBackdropReady(false);
        if (
          data.initial_action === "scroll" ||
          data.initial_action === "snap" ||
          data.initial_action === "ocr"
        ) {
          setActionState(data.initial_action);
        }
      })
      .catch(() => cancelCapture());

    void listenEvent<string>("selector-set-action", (next) => {
      if (disposed) return;
      if (next === "scroll" || next === "snap" || next === "ocr") {
        setActionState(next);
      }
    })
      .then((fn) => {
        if (disposed) fn();
        else unlistenSetAction = fn;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlistenSetAction?.();
    };
  }, []);

  useEffect(() => {
    const onResize = () => {
      setViewport({
        vw: Math.max(1, window.innerWidth),
        vh: Math.max(1, window.innerHeight),
      });
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const executeSelection = useCallback(
    (payload: SelectionPayload) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      const promise =
        action === "ocr"
          ? quickOcrRegion(payload)
          : action === "snap"
            ? instantCaptureRegion(payload)
            : startScrollCapture(payload);
      void promise.catch(() => {
        busyRef.current = false;
        setBusy(false);
        void cancelCapture();
      });
    },
    [action],
  );

  const bounds = useMemo(
    () =>
      backdrop?.bounds ?? {
        x: 0,
        y: 0,
        width: viewport.vw,
        height: viewport.vh,
      },
    [backdrop?.bounds, viewport.vw, viewport.vh],
  );
  const windows = useMemo(() => backdrop?.windows ?? [], [backdrop?.windows]);
  const monitors = useMemo(() => backdrop?.monitors ?? [], [backdrop?.monitors]);
  const lastRegion = backdrop?.last_region ?? null;

  const rect =
    mode === "region" && origin && curr
      ? computeDragRect(origin, curr, shiftHeld, viewport.vw, viewport.vh)
      : null;
  const isDragging = Boolean(rect && (rect.width >= 2 || rect.height >= 2));

  const physCursor = cursor
    ? viewportPointToPhysical(cursor.x, cursor.y, bounds, viewport.vw, viewport.vh)
    : null;

  const activeWindow =
    mode === "window"
      ? physCursor
        ? findHoveredWindow(windows, physCursor.x, physCursor.y)
        : (windows[0] ?? null)
      : null;

  const activeMonitor =
    mode === "fullscreen"
      ? physCursor
        ? findHoveredMonitor(monitors, physCursor.x, physCursor.y)
        : (monitors.find((m) => m.is_primary) ?? monitors[0] ?? null)
      : null;

  const activeWindowVp = activeWindow
    ? rectToViewport(activeWindow.rect, bounds, viewport.vw, viewport.vh)
    : null;
  const activeMonitorVp = activeMonitor
    ? rectToViewport(activeMonitor.rect, bounds, viewport.vw, viewport.vh)
    : null;
  const dragPhysRect = rect
    ? viewportRectToPhysical(rect, bounds, viewport.vw, viewport.vh)
    : null;
  const lastRegionVp = lastRegion
    ? rectToViewport(lastRegion, bounds, viewport.vw, viewport.vh)
    : null;

  const triggerRepeatLast = useCallback(() => {
    if (!lastRegion) return;
    executeSelection(
      buildSelectionPayloadFromPhysical(lastRegion, bounds, viewport.vw, viewport.vh, null),
    );
  }, [lastRegion, executeSelection, bounds, viewport.vw, viewport.vh]);

  const triggerDelay = useCallback((secs: number) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    void delayRegionSelection(secs).catch(() => {
      busyRef.current = false;
      setBusy(false);
    });
  }, []);

  const triggerCopyHex = useCallback(() => {
    if (mode !== "region" || !cursor) return;
    const hex = hexInfo.hex;
    void copyTextToClipboard(hex)
      .then(() => {
        setCopiedHex(hex);
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current);
        }
        copiedTimerRef.current = window.setTimeout(() => {
          setCopiedHex(null);
          copiedTimerRef.current = null;
        }, 1200);
      })
      .catch(() => {});
  }, [mode, cursor, hexInfo.hex]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Shift") {
        shiftHeldRef.current = true;
        setShiftHeld(true);
      }
      if (e.key === "Escape") {
        e.preventDefault();
        void cancelCapture();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const lower = e.key.toLowerCase();
      if (e.key === "1") {
        e.preventDefault();
        setMode("region");
      } else if (e.key === "2") {
        e.preventDefault();
        setMode("window");
      } else if (e.key === "3") {
        e.preventDefault();
        setMode("fullscreen");
      } else if (e.key === "Tab") {
        e.preventDefault();
        const order: CaptureTargetMode[] = ["region", "window", "fullscreen"];
        const nextIdx = (order.indexOf(mode) + (e.shiftKey ? 2 : 1)) % order.length;
        setMode(order[nextIdx]);
      } else if (e.key === " " || lower === "b") {
        e.preventDefault();
        toggleBarDock();
      } else if (lower === "s" || e.code === "KeyS") {
        e.preventDefault();
        setAction(action === "scroll" ? "snap" : "scroll");
      } else if (lower === "o" || e.code === "KeyO") {
        e.preventDefault();
        setAction("ocr");
      } else if (lower === "d") {
        e.preventDefault();
        triggerDelay(e.shiftKey ? 5 : 3);
      } else if (lower === "l" && lastRegion) {
        e.preventDefault();
        triggerRepeatLast();
      } else if (lower === "c" && mode === "region") {
        e.preventDefault();
        triggerCopyHex();
      } else if (lower === "a" && mode === "fullscreen" && monitors.length > 1) {
        e.preventDefault();
        executeSelection(
          buildSelectionPayloadFromPhysical(bounds, bounds, viewport.vw, viewport.vh, null),
        );
      } else if (e.key === "Enter") {
        if (mode === "fullscreen" && activeMonitor) {
          e.preventDefault();
          executeSelection(
            buildSelectionPayloadFromPhysical(
              activeMonitor.rect,
              bounds,
              viewport.vw,
              viewport.vh,
              null,
            ),
          );
        } else if (mode === "window" && activeWindow) {
          e.preventDefault();
          executeSelection(
            buildSelectionPayloadFromPhysical(
              activeWindow.rect,
              bounds,
              viewport.vw,
              viewport.vh,
              activeWindow.hwnd,
            ),
          );
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Shift") {
        shiftHeldRef.current = false;
        setShiftHeld(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [
    mode,
    action,
    lastRegion,
    monitors.length,
    activeMonitor,
    activeWindow,
    bounds,
    viewport.vw,
    viewport.vh,
    setMode,
    setAction,
    toggleBarDock,
    triggerDelay,
    triggerRepeatLast,
    triggerCopyHex,
    executeSelection,
  ]);

  useEffect(() => {
    if (mode !== "region" || !cursor || overBar) return;
    const srcCtx = offscreenCtxRef.current;
    const dstCanvas = loupeCanvasRef.current;
    const { width: imgW, height: imgH } = offscreenSizeRef.current;
    if (!srcCtx || !dstCanvas || imgW <= 0 || imgH <= 0) return;

    const px = Math.max(0, Math.min(imgW - 1, Math.round((cursor.x / viewport.vw) * imgW)));
    const py = Math.max(0, Math.min(imgH - 1, Math.round((cursor.y / viewport.vh) * imgH)));
    const physX = bounds.x + Math.round((cursor.x / viewport.vw) * bounds.width);
    const physY = bounds.y + Math.round((cursor.y / viewport.vh) * bounds.height);

    let dstCtx: CanvasRenderingContext2D | null = null;
    try {
      dstCtx = dstCanvas.getContext("2d");
    } catch {
      dstCtx = null;
    }
    if (!dstCtx) return;

    try {
      const grid = 11;
      const half = 5;
      const sx = Math.max(0, px - half);
      const sy = Math.max(0, py - half);
      const ex = Math.min(imgW - 1, px + half);
      const ey = Math.min(imgH - 1, py + half);
      const sw = ex - sx + 1;
      const sh = ey - sy + 1;
      const sample = srcCtx.getImageData(sx, sy, sw, sh).data;

      dstCtx.imageSmoothingEnabled = false;
      let centerR = 11;
      let centerG = 11;
      let centerB = 11;

      for (let row = 0; row < grid; row += 1) {
        const sampleY = Math.max(sy, Math.min(ey, py - half + row)) - sy;
        for (let col = 0; col < grid; col += 1) {
          const sampleX = Math.max(sx, Math.min(ex, px - half + col)) - sx;
          const idx = (sampleY * sw + sampleX) * 4;
          const r = sample[idx] ?? 11;
          const g = sample[idx + 1] ?? 11;
          const b = sample[idx + 2] ?? 11;
          if (row === half && col === half) {
            centerR = r;
            centerG = g;
            centerB = b;
          }
          dstCtx.fillStyle = `rgb(${r},${g},${b})`;
          dstCtx.fillRect(col * 10, row * 10, 10, 10);
        }
      }

      // Crisp dual-contrast center pixel reticle
      dstCtx.strokeStyle = "#0B0B0B";
      dstCtx.lineWidth = 2;
      dstCtx.strokeRect(50, 50, 10, 10);
      dstCtx.strokeStyle = "#C9F31D";
      dstCtx.lineWidth = 1.25;
      dstCtx.strokeRect(50.5, 50.5, 9, 9);

      setHexInfo({
        hex: rgbToHex(centerR, centerG, centerB),
        physX,
        physY,
      });
    } catch {
      // Ignore canvas readback failures if image data is incomplete.
    }
  }, [mode, cursor, overBar, backdropReady, viewport.vw, viewport.vh, bounds.x, bounds.y, bounds.width, bounds.height]);

  const handleBackdropLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    if (!img.naturalWidth || !img.naturalHeight) return;
    let canvas = offscreenCanvasRef.current;
    if (!canvas) {
      canvas = document.createElement("canvas");
      offscreenCanvasRef.current = canvas;
    }
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d", { willReadFrequently: true });
    } catch {
      ctx = null;
    }
    if (!ctx) return;
    ctx.drawImage(img, 0, 0);
    offscreenCtxRef.current = ctx;
    offscreenSizeRef.current = { width: img.naturalWidth, height: img.naturalHeight };
    setBackdropReady(true);
  };

  useEffect(() => {
    const onWinMouseMove = (e: MouseEvent) => {
      if (barMoveRef.current) {
        const m = barMoveRef.current;
        setBarCustomPos(
          clampBarCustomPosition(
            e.clientX - m.offsetX,
            e.clientY - m.offsetY,
            m.width,
            m.height,
            viewport.vw,
            viewport.vh,
          ),
        );
        return;
      }

      if (barRegionPressRef.current) {
        const start = barRegionPressRef.current;
        if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 5) {
          barRegionPressRef.current = null;
          suppressBarClickRef.current = true;
          setOverBar(false);
          updateBarNear(false);
          updateOrigin(start);
          setCurr({ x: e.clientX, y: e.clientY });
          setCursor({ x: e.clientX, y: e.clientY });
        }
        return;
      }

      shiftHeldRef.current = e.shiftKey;
      setShiftHeld(e.shiftKey);
      const pt = { x: e.clientX, y: e.clientY };
      setCursor(pt);

      if (mode === "region" && originRef.current) {
        setCurr(pt);
        setOverBar(false);
        updateBarNear(false);
        return;
      }

      const barEl = barRef.current;
      if (barEl) {
        const br = barEl.getBoundingClientRect();
        if (br.width > 0 && br.height > 0) {
          const prox = classifyBarProximity(e.clientX, e.clientY, br, barNearRef.current ? 64 : 56);
          setOverBar(prox === "inside");
          updateBarNear(mode === "region" && prox === "near");
          if (
            mode === "region" &&
            barCustomPos === null &&
            shouldAutoFlipBar(e.clientX, e.clientY, br, barDock, viewport.vh)
          ) {
            setBarDock((prev) => (prev === "top" ? "bottom" : "top"));
            setOverBar(false);
            updateBarNear(false);
          }
        }
      }
    };

    const onWinMouseUp = (e: MouseEvent) => {
      if (barMoveRef.current) {
        barMoveRef.current = null;
        setDraggingBar(false);
        return;
      }
      if (barRegionPressRef.current) {
        barRegionPressRef.current = null;
        return;
      }
      if (e.button !== 0 || busyRef.current) return;

      if (mode === "region" && originRef.current) {
        const lockSq = e.shiftKey || shiftHeldRef.current;
        const finalRect = computeDragRect(
          originRef.current,
          { x: e.clientX, y: e.clientY },
          lockSq,
          viewport.vw,
          viewport.vh,
        );
        if (finalRect.width < 24 || finalRect.height < 24) {
          updateOrigin(null);
          setCurr(null);
          return;
        }
        const screenOffsetX = window.screenX || 0;
        const screenOffsetY = window.screenY || 0;
        executeSelection(
          buildSelectionPayloadFromViewport(
            finalRect,
            bounds,
            viewport.vw,
            viewport.vh,
            screenOffsetX,
            screenOffsetY,
          ),
        );
        return;
      }

      const downPt = pressStartRef.current;
      pressStartRef.current = null;
      if (!downPt) return;
      if (Math.hypot(e.clientX - downPt.x, e.clientY - downPt.y) > 8) return;

      const ptPhys = viewportPointToPhysical(e.clientX, e.clientY, bounds, viewport.vw, viewport.vh);
      if (mode === "window") {
        const targetWin = findHoveredWindow(windows, ptPhys.x, ptPhys.y);
        if (!targetWin) return;
        executeSelection(
          buildSelectionPayloadFromPhysical(
            targetWin.rect,
            bounds,
            viewport.vw,
            viewport.vh,
            targetWin.hwnd,
          ),
        );
        return;
      }

      if (mode === "fullscreen") {
        const targetMon = findHoveredMonitor(monitors, ptPhys.x, ptPhys.y);
        if (!targetMon) return;
        executeSelection(
          buildSelectionPayloadFromPhysical(
            targetMon.rect,
            bounds,
            viewport.vw,
            viewport.vh,
            null,
          ),
        );
      }
    };

    window.addEventListener("mousemove", onWinMouseMove);
    window.addEventListener("mouseup", onWinMouseUp);
    return () => {
      window.removeEventListener("mousemove", onWinMouseMove);
      window.removeEventListener("mouseup", onWinMouseUp);
    };
  }, [
    mode,
    barDock,
    barCustomPos,
    bounds,
    windows,
    monitors,
    viewport.vw,
    viewport.vh,
    updateOrigin,
    updateBarNear,
    executeSelection,
  ]);

  const handleRootMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || busy) return;
    setOverBar(false);
    updateBarNear(false);
    shiftHeldRef.current = e.shiftKey;
    setShiftHeld(e.shiftKey);
    const pt = { x: e.clientX, y: e.clientY };
    setCursor(pt);
    if (mode === "region") {
      updateOrigin(pt);
      setCurr(pt);
    } else {
      pressStartRef.current = pt;
    }
  };

  const handleBarMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    suppressBarClickRef.current = false;
    if (e.button !== 0 || busy) return;
    if (mode !== "region") return;
    const target = e.target as HTMLElement | null;
    if (target?.closest(".selector-grip, .selector-flip-btn")) return;
    barRegionPressRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleBarGripMouseDown = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    e.preventDefault();
    if (e.button !== 0 || busy || !barRef.current) return;
    const rectNow = barRef.current.getBoundingClientRect();
    barRegionPressRef.current = null;
    barMoveRef.current = {
      offsetX: e.clientX - rectNow.left,
      offsetY: e.clientY - rectNow.top,
      width: rectNow.width,
      height: rectNow.height,
    };
    setDraggingBar(true);
    updateBarNear(false);
    setOverBar(true);
    setBarCustomPos(
      clampBarCustomPosition(
        rectNow.left,
        rectNow.top,
        rectNow.width,
        rectNow.height,
        viewport.vw,
        viewport.vh,
      ),
    );
  };

  const loupePos =
    mode === "region" && cursor && !overBar
      ? computeLoupePosition(cursor.x, cursor.y, viewport.vw, viewport.vh, LOUPE_W, LOUPE_H)
      : null;

  const cursorTagPos =
    mode !== "region" && cursor && !overBar
      ? computeLoupePosition(cursor.x, cursor.y, viewport.vw, viewport.vh, CURSOR_TAG_W, CURSOR_TAG_H)
      : null;

  const actionMeta = ACTION_META[action];

  const barHidden = isDragging;
  const cursorClass =
    mode === "region" ? "cursor-crosshair" : mode === "window" ? "cursor-pointer" : "cursor-default";

  const barClassNames = [
    "selector-bar",
    barDock === "bottom" && barCustomPos === null ? "is-bottom" : "",
    barCustomPos !== null ? "is-custom" : "",
    barNear && !barHidden ? "is-near" : "",
    barHidden ? "is-hidden" : "",
    draggingBar ? "is-dragging-bar" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={`fixed inset-0 h-screen w-screen overflow-hidden select-none ${cursorClass}`}
      style={{ background: "#0B0B0B" }}
      onContextMenu={(e) => {
        e.preventDefault();
        void cancelCapture();
      }}
      onMouseDown={handleRootMouseDown}
    >
      {backdrop?.image_base64 && (
        <img
          src={`data:image/png;base64,${backdrop.image_base64}`}
          alt="Desktop backdrop"
          draggable={false}
          onLoad={handleBackdropLoad}
          className="pointer-events-none block h-full w-full object-fill"
        />
      )}

      {mode === "region" &&
        (!isDragging || !rect ? (
          <div
            className="pointer-events-none absolute inset-0"
            style={{ background: "rgba(11, 11, 11, 0.45)" }}
          />
        ) : (
          <div
            className="pointer-events-none absolute"
            style={{
              left: rect.x,
              top: rect.y,
              width: rect.width,
              height: rect.height,
              border: "2px solid #C9F31D",
              boxShadow: "0 0 0 9999px rgba(11, 11, 11, 0.56)",
            }}
          >
            <span
              className="mono absolute rounded-md px-2 py-0.5 text-[11px] font-semibold"
              style={{
                left: rect.y < 32 ? 6 : 0,
                top: rect.y < 32 ? 6 : -28,
                background: "#0B0B0B",
                color: "#C9F31D",
                border: "1px solid #C9F31D",
              }}
            >
              {(dragPhysRect ?? rect).width} x {(dragPhysRect ?? rect).height} px ·{" "}
              {actionMeta.label}
            </span>
          </div>
        ))}

      {mode === "region" && cursor && !overBar && (
        <>
          <div
            className="pointer-events-none absolute top-0 bottom-0"
            style={{
              left: cursor.x,
              width: 1,
              background: "rgba(201, 243, 29, 0.34)",
            }}
          />
          <div
            className="pointer-events-none absolute right-0 left-0"
            style={{
              top: cursor.y,
              height: 1,
              background: "rgba(201, 243, 29, 0.34)",
            }}
          />
        </>
      )}

      {mode === "region" && loupePos && (
        <div
          className="selector-loupe pointer-events-none"
          style={{ left: loupePos.left, top: loupePos.top }}
          aria-hidden="true"
        >
          <div className={`selector-mode-tag is-${action}`}>
            <Icon name={actionMeta.icon} size={11} />
            <span>{actionMeta.badge}</span>
          </div>
          <canvas
            ref={loupeCanvasRef}
            width={110}
            height={110}
            className="selector-loupe-canvas"
          />
          <div className="selector-loupe-meta">
            <div className="selector-loupe-row">
              <span
                className="selector-loupe-swatch"
                style={{ backgroundColor: hexInfo.hex }}
              />
              <span className="mono">{copiedHex ? `Copied ${copiedHex}` : hexInfo.hex}</span>
            </div>
            <div className="selector-loupe-sub mono">
              {isDragging && dragPhysRect
                ? `${dragPhysRect.width}x${dragPhysRect.height}`
                : `${hexInfo.physX}, ${hexInfo.physY}`}
            </div>
          </div>
        </div>
      )}

      {mode !== "region" && cursorTagPos && (
        <div
          className={`selector-cursor-tag selector-mode-tag is-${action} pointer-events-none`}
          style={{ left: cursorTagPos.left, top: cursorTagPos.top }}
          aria-hidden="true"
        >
          <Icon name={actionMeta.icon} size={11} />
          <span>{actionMeta.badge}</span>
        </div>
      )}

      {mode === "window" &&
        (activeWindow && activeWindowVp ? (
          <>
            <div
              className="selector-window-highlight pointer-events-none"
              style={{
                left: activeWindowVp.x,
                top: activeWindowVp.y,
                width: activeWindowVp.width,
                height: activeWindowVp.height,
              }}
            />
            <div
              className="selector-window-pill pointer-events-none"
              style={{
                left: Math.max(12, Math.min(viewport.vw - 360, activeWindowVp.x)),
                top:
                  activeWindowVp.y < (barDock === "top" && barCustomPos === null ? 68 : 38)
                    ? Math.max(barDock === "top" && barCustomPos === null ? 66 : 12, activeWindowVp.y + 10)
                    : activeWindowVp.y - 34,
              }}
            >
              <span className="selector-window-title">{activeWindow.title}</span>
              <span className="selector-window-dims mono">
                {activeWindow.rect.width} x {activeWindow.rect.height} px
              </span>
            </div>
          </>
        ) : (
          <div
            className="pointer-events-none absolute inset-0"
            style={{ background: "rgba(11, 11, 11, 0.56)" }}
          />
        ))}

      {mode === "fullscreen" &&
        (activeMonitor && activeMonitorVp ? (
          <div
            className="pointer-events-none absolute box-border"
            style={{
              left: activeMonitorVp.x,
              top: activeMonitorVp.y,
              width: activeMonitorVp.width,
              height: activeMonitorVp.height,
              border: "2px solid #C9F31D",
              boxShadow: "0 0 0 9999px rgba(11, 11, 11, 0.56)",
            }}
          >
            <div
              className="selector-monitor-card"
              style={{
                left: "50%",
                top: "50%",
              }}
            >
              <Icon name="monitor" size={18} />
              <strong>
                {activeMonitor.name}
                {activeMonitor.is_primary ? " (Primary)" : ""}
              </strong>
              <span className="mono">
                {activeMonitor.rect.width} x {activeMonitor.rect.height} px ·{" "}
                {Math.round(activeMonitor.scale_factor * 100)}%
              </span>
              <span className="selector-monitor-sub">
                Click anywhere or press Enter to {actionMeta.verb}
              </span>
            </div>
          </div>
        ) : (
          <div
            className="pointer-events-none absolute inset-0"
            style={{ background: "rgba(11, 11, 11, 0.56)" }}
          />
        ))}

      {!isDragging && lastHovered && lastRegion && lastRegionVp && (
        <div
          className="pointer-events-none absolute"
          style={{
            left: lastRegionVp.x,
            top: lastRegionVp.y,
            width: lastRegionVp.width,
            height: lastRegionVp.height,
            border: "2px dashed #C9F31D",
            background: "rgba(201, 243, 29, 0.08)",
          }}
        >
          <span
            className="mono absolute rounded-md px-2 py-0.5 text-[11px] font-semibold"
            style={{
              left: lastRegionVp.y < 32 ? 6 : 0,
              top: lastRegionVp.y < 32 ? 6 : -28,
              background: "#0B0B0B",
              color: "#C9F31D",
              border: "1px solid #C9F31D",
            }}
          >
            Last region · {lastRegion.width} x {lastRegion.height} px
          </span>
        </div>
      )}

      <div
        ref={barRef}
        className={barClassNames}
        style={
          barCustomPos !== null
            ? { left: barCustomPos.x, top: barCustomPos.y, bottom: "auto" }
            : undefined
        }
        role="toolbar"
        aria-label="Capture selector controls"
        onMouseDown={handleBarMouseDown}
        onClickCapture={(e) => {
          if (suppressBarClickRef.current) {
            e.preventDefault();
            e.stopPropagation();
            suppressBarClickRef.current = false;
          }
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="selector-grip"
          aria-label="Drag toolbar"
          title="Drag to move toolbar · Double-click to reset"
          onMouseDown={handleBarGripMouseDown}
          onDoubleClick={(e) => {
            e.stopPropagation();
            setBarCustomPos(null);
          }}
        >
          <Icon name="grip" size={14} />
        </button>
        <div
          ref={modeSegRef}
          className="selector-seg"
          data-pill-ready={modePill.ready ? "true" : undefined}
          role="radiogroup"
          aria-label="Capture target mode"
        >
          {modePill.ready && modePill.style && (
            <span
              className={`sliding-pill ${modePill.animated ? "is-animated" : ""}`}
              style={modePill.style}
              aria-hidden="true"
            />
          )}
          <button
            type="button"
            role="radio"
            data-pill-key="region"
            aria-checked={mode === "region"}
            className={mode === "region" ? "on" : ""}
            title="Drag rectangular region (1)"
            onClick={() => setMode("region")}
          >
            <Icon name="capture" size={14} />
            <span>Region</span>
            <kbd className="selector-kbd">1</kbd>
          </button>
          <button
            type="button"
            role="radio"
            data-pill-key="window"
            aria-checked={mode === "window"}
            className={mode === "window" ? "on" : ""}
            title="Snap to window under cursor (2)"
            onClick={() => setMode("window")}
          >
            <Icon name="studio" size={14} />
            <span>Window</span>
            <kbd className="selector-kbd">2</kbd>
          </button>
          <button
            type="button"
            role="radio"
            data-pill-key="fullscreen"
            aria-checked={mode === "fullscreen"}
            className={mode === "fullscreen" ? "on" : ""}
            title="Capture full monitor (3)"
            onClick={() => setMode("fullscreen")}
          >
            <Icon name="monitor" size={14} />
            <span>Full Screen</span>
            <kbd className="selector-kbd">3</kbd>
          </button>
        </div>

        <span className="selector-divider" aria-hidden="true" />

        <div
          ref={actionSegRef}
          className="selector-seg"
          data-pill-ready={actionPill.ready ? "true" : undefined}
          role="radiogroup"
          aria-label="Capture behavior"
        >
          {actionPill.ready && actionPill.style && (
            <span
              className={`sliding-pill ${actionPill.animated ? "is-animated" : ""}`}
              style={actionPill.style}
              aria-hidden="true"
            />
          )}
          <button
            type="button"
            role="radio"
            data-pill-key="scroll"
            aria-checked={action === "scroll"}
            className={action === "scroll" ? "on" : ""}
            title="Start scrolling capture session (S)"
            onClick={() => setAction("scroll")}
          >
            <Icon name="scroll" size={14} />
            <span>Scroll</span>
          </button>
          <button
            type="button"
            role="radio"
            data-pill-key="snap"
            aria-checked={action === "snap"}
            className={action === "snap" ? "on" : ""}
            title="Instant single-frame snap (S)"
            onClick={() => setAction("snap")}
          >
            <Icon name="snap" size={14} />
            <span>Snap</span>
          </button>
          <button
            type="button"
            role="radio"
            data-pill-key="ocr"
            aria-checked={action === "ocr"}
            className={action === "ocr" ? "on" : ""}
            title="Extract text directly to clipboard (O)"
            onClick={() => setAction("ocr")}
          >
            <Icon name="ocr" size={14} />
            <span>OCR</span>
          </button>
          <kbd
            className="selector-kbd selector-seg-kbd"
            title="Press S for Scroll/Snap or O for OCR"
            aria-hidden="true"
          >
            S
          </kbd>
        </div>

        <span className="selector-divider" aria-hidden="true" />

        {mode === "fullscreen" && monitors.length > 1 && (
          <button
            type="button"
            className="selector-btn"
            title="Capture all monitors combined (A)"
            onClick={() =>
              executeSelection(
                buildSelectionPayloadFromPhysical(bounds, bounds, viewport.vw, viewport.vh, null),
              )
            }
          >
            <span>All</span>
          </button>
        )}

        {lastRegion && (
          <button
            type="button"
            className="selector-btn"
            title={`Repeat last region ${lastRegion.width}x${lastRegion.height} (L)`}
            onMouseEnter={() => setLastHovered(true)}
            onMouseLeave={() => setLastHovered(false)}
            onClick={triggerRepeatLast}
          >
            <Icon name="reset" size={13} />
            <span>Last</span>
          </button>
        )}

        <button
          type="button"
          className="selector-btn"
          title="3s delay before capture (D) · Shift+Click for 5s"
          onClick={(e) => triggerDelay(e.shiftKey ? 5 : 3)}
        >
          <Icon name="timer" size={13} />
          <span>3s</span>
        </button>

        <button
          type="button"
          className="selector-btn selector-flip-btn"
          aria-label={barDock === "top" ? "Move toolbar to bottom" : "Move toolbar to top"}
          title={barDock === "top" ? "Move toolbar to bottom (Space)" : "Move toolbar to top (Space)"}
          onClick={toggleBarDock}
        >
          <Icon name={barDock === "top" ? "arrowDown" : "arrowUp"} size={13} />
        </button>

        <button
          type="button"
          className="selector-btn is-close"
          aria-label="Cancel capture"
          title="Cancel capture (Esc or Right-Click)"
          onClick={() => void cancelCapture()}
        >
          <Icon name="close" size={14} />
        </button>
      </div>

      <div
        className={`selector-hint ${barHidden ? "is-hidden" : ""} ${
          barDock === "bottom" && barCustomPos === null ? "is-top" : ""
        }`}
      >
        {mode === "region" &&
          "Drag anywhere · S Scroll/Snap · O Quick OCR · Shift 1:1 · Space move bar · C copy HEX · Esc cancel"}
        {mode === "window" &&
          (activeWindow
            ? `Click to ${actionMeta.verb} window · S Scroll/Snap · O OCR · 1/2/3 mode · Space move bar · Esc cancel`
            : "Hover an open window, or press 3 for Full Screen · S Scroll/Snap · O OCR · Space move bar · Esc cancel")}
        {mode === "fullscreen" &&
          `Click monitor or Enter to ${actionMeta.verb} · S Scroll/Snap · O OCR · Space move bar · Esc cancel`}
      </div>
    </div>
  );
}

export function CaptureCountdownView() {
  const [remaining, setRemaining] = useState<number>(() => {
    const query = typeof window !== "undefined" ? (window.location.hash.split("?")[1] ?? "") : "";
    const parsed = Number(new URLSearchParams(query).get("secs") ?? "3");
    return Number.isFinite(parsed) && parsed > 0 ? Math.min(10, Math.round(parsed)) : 3;
  });

  useEffect(() => {
    document.documentElement.dataset.overlay = "transparent";
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenEvent<CountdownTickPayload>("capture-countdown-tick", (payload) => {
      if (!disposed && typeof payload.remaining === "number") {
        setRemaining(payload.remaining);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        void cancelCapture();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      disposed = true;
      delete document.documentElement.dataset.overlay;
      if (unlisten) unlisten();
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <div className="countdown-shell">
      <div className="countdown-pill" role="status" aria-live="polite">
        <span className="hud-live-dot" aria-hidden="true" />
        <span className="countdown-label mono">Capturing in {remaining}s</span>
        <button
          type="button"
          className="countdown-cancel"
          onClick={() => void cancelCapture()}
        >
          Cancel (Esc)
        </button>
      </div>
    </div>
  );
}

export function RegionBorderView() {
  return (
    <div
      className="h-screen w-screen"
      style={{
        background: "transparent",
        border: "3px solid #C9F31D",
      }}
    />
  );
}

export function CaptureHudView() {
  const dirSegRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<CaptureProgressPayload>({
    frames: 1,
    width: 0,
    height: 0,
    auto_scroll: false,
    scroll_up: false,
    reached_bottom: false,
  });
  const [snapFeedback, setSnapFeedback] = useState<"added" | "unchanged" | null>(null);
  const statusRef = useRef<CaptureProgressPayload>(status);
  statusRef.current = status;
  const lastSnapSeqRef = useRef<number>(0);
  const snapTimerRef = useRef<number | null>(null);
  const dirPill = useSlidingIndicator(dirSegRef, status.scroll_up ? "up" : "down", true);

  const applyProgress = useCallback((next: CaptureProgressPayload) => {
    setStatus(next);
    const seq = next.snap_seq ?? 0;
    if (next.last_snap_result && seq > 0 && seq !== lastSnapSeqRef.current) {
      lastSnapSeqRef.current = seq;
      setSnapFeedback(next.last_snap_result);
      if (snapTimerRef.current !== null) {
        window.clearTimeout(snapTimerRef.current);
      }
      snapTimerRef.current = window.setTimeout(() => {
        snapTimerRef.current = null;
        setSnapFeedback(null);
      }, 1100);
    }
  }, []);

  useEffect(() => {
    document.documentElement.dataset.overlay = "transparent";
    void getCaptureStatus().then(applyProgress).catch(() => {});
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenEvent<CaptureProgressPayload>("capture-progress", applyProgress).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey) return;
      const key = e.key.toLowerCase();
      if (e.key === "Enter") {
        e.preventDefault();
        void finishScrollCapture().catch(() => {});
      } else if (e.key === "Escape") {
        e.preventDefault();
        void cancelCapture().catch(() => {});
      } else if (e.key === " " || (e.altKey && key === "s")) {
        e.preventDefault();
        void manualSnap().then(applyProgress).catch(() => {});
      } else if (key === "a") {
        e.preventDefault();
        void setAutoScroll(!statusRef.current.auto_scroll).then(applyProgress).catch(() => {});
      } else if (key === "d") {
        e.preventDefault();
        void setAutoScrollDirection(!statusRef.current.scroll_up)
          .then(applyProgress)
          .catch(() => {});
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      disposed = true;
      delete document.documentElement.dataset.overlay;
      if (unlisten) unlisten();
      if (snapTimerRef.current !== null) {
        window.clearTimeout(snapTimerRef.current);
      }
      window.removeEventListener("keydown", onKey);
    };
  }, [applyProgress]);

  const keepUnfocused = (e: React.MouseEvent) => e.preventDefault();
  const snapLabel =
    snapFeedback === "added" ? "+1" : snapFeedback === "unchanged" ? "Same" : "+ Frame";

  return (
    <div className="capture-hud-shell">
      <div className="capture-hud-card">
        <button
          type="button"
          className={`ghost-btn ${status.auto_scroll ? "on" : ""}`}
          aria-pressed={status.auto_scroll}
          title="Toggle auto scroll (Alt+A)"
          onMouseDown={keepUnfocused}
          onClick={() => void setAutoScroll(!status.auto_scroll).then(applyProgress).catch(() => {})}
        >
          <span className="hud-toggle-pill" />
          {status.auto_scroll && <span className="hud-live-dot" aria-hidden="true" />}
          <span>Auto Scroll: {status.auto_scroll ? "ON" : "OFF"}</span>
          <kbd className="hud-kbd">Alt+A</kbd>
        </button>

        <div
          ref={dirSegRef}
          className="shape-seg"
          data-pill-ready={dirPill.ready ? "true" : undefined}
          role="radiogroup"
          aria-label="Auto scroll direction"
        >
          {dirPill.ready && dirPill.style && (
            <span
              className={`sliding-pill ${dirPill.animated ? "is-animated" : ""}`}
              style={dirPill.style}
              aria-hidden="true"
            />
          )}
          <button
            type="button"
            role="radio"
            data-pill-key="down"
            aria-checked={!status.scroll_up}
            aria-label="Scroll down"
            title="Auto scroll down (Alt+D)"
            className={!status.scroll_up ? "on" : ""}
            onMouseDown={keepUnfocused}
            onClick={() => void setAutoScrollDirection(false).then(applyProgress).catch(() => {})}
          >
            ↓
          </button>
          <button
            type="button"
            role="radio"
            data-pill-key="up"
            aria-checked={Boolean(status.scroll_up)}
            aria-label="Scroll up"
            title="Auto scroll up (Alt+D)"
            className={status.scroll_up ? "on" : ""}
            onMouseDown={keepUnfocused}
            onClick={() => void setAutoScrollDirection(true).then(applyProgress).catch(() => {})}
          >
            ↑
          </button>
        </div>

        <button
          type="button"
          className={`ghost-btn hud-snap-btn ${
            snapFeedback === "added"
              ? "is-added"
              : snapFeedback === "unchanged"
                ? "is-unchanged"
                : ""
          }`}
          aria-label="+ Frame (Alt+S)"
          title="Capture frame manually (Alt+S or Space)"
          onMouseDown={keepUnfocused}
          onClick={() => void manualSnap().then(applyProgress).catch(() => {})}
        >
          <Icon name="snap" size={15} />
          <span className="hud-snap-label">{snapLabel}</span>
          <kbd className="hud-kbd">Alt+S</kbd>
        </button>

        <i className="divider-v" aria-hidden="true" />

        <span className="capture-hud-status mono">
          {status.reached_limit ? (
            <strong style={{ color: "#C9F31D" }}>Max length reached, press F10</strong>
          ) : status.reached_bottom ? (
            <strong style={{ color: "#C9F31D" }}>
              Frames: {status.frames} · {status.scroll_up ? "Top" : "Bottom"} reached (F10)
            </strong>
          ) : (
            <>
              Frames: {status.frames} · {status.width}x{status.height}
            </>
          )}
        </span>

        <button
          type="button"
          className="cta-btn"
          style={{ marginLeft: 0 }}
          title="Finish and stitch captured frames (F10)"
          onMouseDown={keepUnfocused}
          onClick={() => void finishScrollCapture().catch(() => {})}
        >
          <span>Finish &amp; Stitch</span>
          <kbd className="hud-kbd is-onacc">F10</kbd>
        </button>

        <button
          type="button"
          className="opt-btn"
          title="Press Esc twice to cancel capture"
          onMouseDown={keepUnfocused}
          onClick={() => void cancelCapture().catch(() => {})}
        >
          Esc ×2
        </button>
      </div>
    </div>
  );
}

const PIN_OPACITIES = [1, 0.75, 0.45] as const;

export function PinnedWindowView() {
  const [payload, setPayload] = useState<ImagePayload | null>(null);
  const [opacityIdx, setOpacityIdx] = useState<number>(0);
  const [copied, setCopied] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const closePin = () => {
    if (!isTauriRuntime()) {
      window.close();
      return;
    }
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().close())
      .catch(() => {});
  };

  useEffect(() => {
    const query = window.location.hash.split("?")[1] ?? "";
    const id = new URLSearchParams(query).get("id") ?? "";
    if (!id) {
      setError("Missing pinned image ID");
      return;
    }
    getPinnedImage(id)
      .then(setPayload)
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closePin();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const opacity = PIN_OPACITIES[opacityIdx];

  return (
    <div className="pin-shell" style={{ opacity }}>
      <div className="pin-drag" data-tauri-drag-region>
        {payload ? (
          <img
            src={`data:image/png;base64,${payload.image_base64}`}
            alt={payload.filename}
            className="pin-img"
            draggable={false}
            data-tauri-drag-region
          />
        ) : (
          <span className="mono text-[12px]" style={{ color: "var(--tx2)" }}>
            {error ?? "Loading pinned capture..."}
          </span>
        )}
      </div>

      <div className="pin-bar">
        <button
          type="button"
          className="opt-btn sm"
          title="Cycle window opacity"
          onClick={() => setOpacityIdx((i) => (i + 1) % PIN_OPACITIES.length)}
        >
          {Math.round(opacity * 100)}%
        </button>
        {payload && (
          <button
            type="button"
            className="opt-btn sm"
            title="Copy pinned image"
            onClick={() => {
              void copyCompositeImage(payload.image_base64)
                .then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1200);
                })
                .catch(() => {});
            }}
          >
            <CopyMorphIcon copied={copied} size={13} />
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
        )}
        <button
          type="button"
          className="toast-close"
          aria-label="Close pinned window"
          title="Close (Esc)"
          onClick={closePin}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
    </div>
  );
}
