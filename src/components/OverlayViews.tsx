import { useEffect, useRef, useState } from "react";
import { CopyMorphIcon, Icon } from "../lib/icons";
import { useSlidingIndicator } from "../lib/motion";
import {
  cancelCapture,
  copyCompositeImage,
  finishScrollCapture,
  getCaptureStatus,
  getPinnedImage,
  getSelectorBackdrop,
  isTauriRuntime,
  listenEvent,
  manualSnap,
  setAutoScroll,
  setAutoScrollDirection,
  startScrollCapture,
} from "../lib/tauriApi";
import type { CaptureProgressPayload, ImagePayload, SelectorBackdropPayload } from "../types/studio";

export function RegionSelectorView() {
  const [backdrop, setBackdrop] = useState<SelectorBackdropPayload | null>(null);
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>(null);
  const [curr, setCurr] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    getSelectorBackdrop()
      .then(setBackdrop)
      .catch(() => cancelCapture());
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        void cancelCapture();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const rect =
    origin && curr
      ? {
          x: Math.round(Math.min(origin.x, curr.x)),
          y: Math.round(Math.min(origin.y, curr.y)),
          width: Math.round(Math.abs(curr.x - origin.x)),
          height: Math.round(Math.abs(curr.y - origin.y)),
        }
      : null;

  return (
    <div
      className="relative h-screen w-screen overflow-hidden cursor-crosshair select-none"
      onContextMenu={(e) => {
        e.preventDefault();
        void cancelCapture();
      }}
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        const pt = { x: e.clientX, y: e.clientY };
        setOrigin(pt);
        setCurr(pt);
      }}
      onMouseMove={(e) => {
        if (origin) setCurr({ x: e.clientX, y: e.clientY });
      }}
      onMouseUp={() => {
        if (!rect || rect.width < 24 || rect.height < 24) {
          setOrigin(null);
          setCurr(null);
          return;
        }
        const vw = Math.max(1, window.innerWidth);
        const vh = Math.max(1, window.innerHeight);
        const screenOffsetX = window.screenX || 0;
        const screenOffsetY = window.screenY || 0;
        void startScrollCapture({
          rel_x: rect.x / vw,
          rel_y: rect.y / vh,
          rel_w: rect.width / vw,
          rel_h: rect.height / vh,
          logical_x: screenOffsetX + rect.x,
          logical_y: screenOffsetY + rect.y,
          logical_w: rect.width,
          logical_h: rect.height,
        }).catch(() => cancelCapture());
      }}
    >
      {backdrop && (
        <img
          src={`data:image/png;base64,${backdrop.image_base64}`}
          alt="Desktop backdrop"
          className="pointer-events-none h-full w-full object-fill"
        />
      )}

      {!rect ? (
        <div
          className="pointer-events-none absolute inset-0"
          style={{ background: "rgba(11, 11, 11, 0.55)" }}
        />
      ) : (
        <div
          className="pointer-events-none absolute"
          style={{
            left: rect.x,
            top: rect.y,
            width: rect.width,
            height: rect.height,
            border: "2px dashed #C9F31D",
            boxShadow: "0 0 0 9999px rgba(11, 11, 11, 0.55)",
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
            {rect.width} x {rect.height} px
          </span>
        </div>
      )}

      <div
        className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 rounded-lg px-4 py-2 text-[12px] font-semibold"
        style={{ background: "#0B0B0B", color: "#F6FFD9", border: "1px solid #C9F31D" }}
      >
        Drag to select capture area · Esc or Right-Click to cancel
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
  const dirPill = useSlidingIndicator(dirSegRef, status.scroll_up ? "up" : "down", true);

  useEffect(() => {
    void getCaptureStatus().then(setStatus).catch(() => {});
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenEvent<CaptureProgressPayload>("capture-progress", setStatus).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void finishScrollCapture().catch(() => {});
      } else if (e.key === "Escape") {
        e.preventDefault();
        void cancelCapture().catch(() => {});
      } else if (e.key === " ") {
        e.preventDefault();
        void manualSnap().catch(() => {});
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      disposed = true;
      if (unlisten) unlisten();
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const keepUnfocused = (e: React.MouseEvent) => e.preventDefault();

  return (
    <div
      className="flex h-screen w-screen items-center justify-between gap-2 rounded-2xl px-2.5"
      style={{
        background: "var(--surf)",
        border: "1px solid #C9F31D",
        color: "var(--tx)",
      }}
    >
      <button
        type="button"
        className={`ghost-btn ${status.auto_scroll ? "on" : ""}`}
        aria-pressed={status.auto_scroll}
        onMouseDown={keepUnfocused}
        onClick={() => void setAutoScroll(!status.auto_scroll).catch(() => {})}
      >
        <span className="hud-toggle-pill" />
        {status.auto_scroll && <span className="hud-live-dot" aria-hidden="true" />}
        <span>Auto Scroll: {status.auto_scroll ? "ON" : "OFF"}</span>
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
          title="Auto scroll down"
          className={!status.scroll_up ? "on" : ""}
          onMouseDown={keepUnfocused}
          onClick={() => void setAutoScrollDirection(false).catch(() => {})}
        >
          ↓
        </button>
        <button
          type="button"
          role="radio"
          data-pill-key="up"
          aria-checked={Boolean(status.scroll_up)}
          aria-label="Scroll up"
          title="Auto scroll up"
          className={status.scroll_up ? "on" : ""}
          onMouseDown={keepUnfocused}
          onClick={() => void setAutoScrollDirection(true).catch(() => {})}
        >
          ↑
        </button>
      </div>

      <button
        type="button"
        className="ghost-btn"
        onMouseDown={keepUnfocused}
        onClick={() => void manualSnap().catch(() => {})}
      >
        <Icon name="snap" size={16} />
        <span>Snap</span>
      </button>

      <i className="divider-v" aria-hidden="true" />

      <span className="mono px-2 text-[11px]" style={{ color: "var(--tx2)" }}>
        {status.reached_limit ? (
          <strong style={{ color: "#C9F31D" }}>Max length reached, press F10</strong>
        ) : (
          <>
            Frames: {status.frames} · {status.width}x{status.height}
            {status.reached_bottom ? " (bottom)" : ""}
          </>
        )}
      </span>

      <button
        type="button"
        className="cta-btn"
        style={{ marginLeft: 0 }}
        onMouseDown={keepUnfocused}
        onClick={() => void finishScrollCapture().catch(() => {})}
      >
        Finish &amp; Stitch (F10)
      </button>

      <button
        type="button"
        className="opt-btn"
        onMouseDown={keepUnfocused}
        onClick={() => void cancelCapture().catch(() => {})}
      >
        Esc ×2 to cancel
      </button>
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
