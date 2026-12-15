import type { CSSProperties } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { CopyMorphIcon, Icon } from "../lib/icons";
import {
  closeQuickToast,
  getQuickToastState,
  listenEvent,
  runQuickToastAction,
} from "../lib/tauriApi";
import type { QuickToastAction, QuickToastPayload } from "../types/studio";

const QUICK_TOAST_DURATION_MS = 6500;

export function QuickToastView() {
  const [payload, setPayload] = useState<QuickToastPayload | null>(null);
  const [visible, setVisible] = useState<boolean>(true);
  const [hovered, setHovered] = useState<boolean>(false);
  const [busyAction, setBusyAction] = useState<QuickToastAction | null>(null);
  const [copiedFeedback, setCopiedFeedback] = useState<boolean>(false);
  const [timerEpoch, setTimerEpoch] = useState<number>(1);
  const remainingRef = useRef<number>(QUICK_TOAST_DURATION_MS);
  const startedAtRef = useRef<number>(0);
  const timerRef = useRef<number | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  const clearDismissTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const dismiss = useCallback(() => {
    clearDismissTimer();
    setVisible(false);
    window.setTimeout(() => {
      void closeQuickToast().catch(() => {});
    }, 150);
  }, [clearDismissTimer]);

  const applyPayload = useCallback((next: QuickToastPayload | null) => {
    if (!next) return;
    const nextTheme = next.theme === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = nextTheme;
    setPayload(next);
    setVisible(true);
    setBusyAction(null);
    remainingRef.current = QUICK_TOAST_DURATION_MS;
    setTimerEpoch((n) => n + 1);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.overlay = "transparent";
    let disposed = false;
    let unlisten: (() => void) | null = null;

    void getQuickToastState()
      .then((st) => {
        if (!disposed && st) {
          applyPayload(st);
        }
      })
      .catch(() => {});

    void listenEvent<QuickToastPayload>("quick-toast-open", (next) => {
      if (!disposed) {
        applyPayload(next);
      }
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        dismiss();
      }
    };
    window.addEventListener("keydown", onKey);

    return () => {
      disposed = true;
      clearDismissTimer();
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
      window.removeEventListener("keydown", onKey);
      unlisten?.();
    };
  }, [applyPayload, clearDismissTimer, dismiss]);

  useEffect(() => {
    clearDismissTimer();
    if (!payload || !visible || hovered || busyAction !== null) {
      return;
    }
    startedAtRef.current = Date.now();
    timerRef.current = window.setTimeout(() => {
      dismiss();
    }, Math.max(400, remainingRef.current));

    return () => {
      if (timerRef.current !== null) {
        const elapsed = Date.now() - startedAtRef.current;
        remainingRef.current = Math.max(400, remainingRef.current - elapsed);
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [payload, visible, hovered, busyAction, timerEpoch, clearDismissTimer, dismiss]);

  const handleAction = useCallback(
    async (action: QuickToastAction) => {
      if (busyAction !== null) return;
      setBusyAction(action);
      try {
        const updated = await runQuickToastAction(action);
        if (updated) {
          applyPayload(updated);
          if (action === "copy_text" || action === "copy_image") {
            setCopiedFeedback(true);
            if (feedbackTimerRef.current !== null) {
              window.clearTimeout(feedbackTimerRef.current);
            }
            feedbackTimerRef.current = window.setTimeout(() => {
              setCopiedFeedback(false);
              feedbackTimerRef.current = null;
            }, 1200);
          }
        }
      } catch {
        setBusyAction(null);
      } finally {
        setBusyAction(null);
      }
    },
    [applyPayload, busyAction],
  );

  if (!payload) return null;

  const isOcr = payload.kind === "ocr";
  const isError = payload.kind === "error" || payload.kind === "ocr_empty";
  const isPaused = hovered || busyAction !== null;

  return (
    <div
      className="qtoast-shell"
      onContextMenu={(e) => {
        e.preventDefault();
        dismiss();
      }}
    >
      <div
        className={`qtoast-card ${isError ? "is-warn" : ""}`}
        data-state={visible ? "open" : "closed"}
        role="status"
        aria-live="polite"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        <div className="qtoast-top">
          {payload.thumb_base64 && !isOcr ? (
            <button
              type="button"
              className="qtoast-thumb-btn"
              title="Open capture in Studio"
              aria-label="Open capture in Studio"
              disabled={!payload.has_capture || busyAction !== null}
              onClick={() => void handleAction("edit")}
            >
              <img
                src={`data:image/jpeg;base64,${payload.thumb_base64}`}
                alt={payload.filename}
                width={68}
                height={48}
                className="qtoast-thumb"
              />
            </button>
          ) : (
            <span
              className={`qtoast-glyph ${isError ? "is-warn" : ""}`}
              aria-hidden="true"
            >
              <Icon name={isOcr || payload.kind === "ocr_empty" ? "ocr" : "snap"} size={18} />
            </span>
          )}

          <div className="qtoast-copy">
            <div className="qtoast-title">{payload.title}</div>
            <div className="qtoast-sub mono">{payload.subtitle}</div>
            {isOcr && payload.ocr_text && (
              <div className="qtoast-ocr-snippet" title={payload.ocr_text}>
                {payload.ocr_text}
              </div>
            )}
          </div>

          <button
            type="button"
            className="toast-close"
            aria-label="Dismiss notification"
            title="Dismiss (Esc)"
            onClick={dismiss}
          >
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="qtoast-actions">
          {isOcr ? (
            <>
              <button
                type="button"
                className="opt-btn sm pri"
                disabled={busyAction !== null}
                onClick={() => void handleAction("copy_text")}
              >
                <CopyMorphIcon copied={copiedFeedback} size={13} />
                <span>{copiedFeedback ? "Copied" : "Copy text"}</span>
              </button>
              {payload.has_capture && (
                <button
                  type="button"
                  className="opt-btn sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleAction("edit")}
                >
                  <Icon name="studio" size={13} />
                  <span>Edit</span>
                </button>
              )}
              {payload.has_capture && (
                <button
                  type="button"
                  className="opt-btn sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleAction("pin")}
                >
                  <Icon name="pin" size={13} />
                  <span>Pin</span>
                </button>
              )}
            </>
          ) : (
            <>
              {payload.has_capture && (
                <button
                  type="button"
                  className="opt-btn sm pri"
                  disabled={busyAction !== null}
                  onClick={() => void handleAction("edit")}
                >
                  <Icon name="studio" size={13} />
                  <span>Edit</span>
                </button>
              )}
              {payload.has_capture && (
                <button
                  type="button"
                  className="opt-btn sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleAction("pin")}
                >
                  <Icon name="pin" size={13} />
                  <span>Pin</span>
                </button>
              )}
              {payload.has_capture && payload.kind !== "ocr_empty" && (
                <button
                  type="button"
                  className="opt-btn sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleAction("ocr")}
                >
                  <Icon name="ocr" size={13} />
                  <span>{busyAction === "ocr" ? "Reading..." : "OCR"}</span>
                </button>
              )}
              {payload.has_capture &&
                (payload.saved_path ? (
                  <button
                    type="button"
                    className="opt-btn sm"
                    disabled={busyAction !== null}
                    onClick={() => void handleAction("open_folder")}
                  >
                    <Icon name="folder" size={13} />
                    <span>Folder</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="opt-btn sm"
                    disabled={busyAction !== null}
                    onClick={() => void handleAction("save")}
                  >
                    <Icon name="save" size={13} />
                    <span>{busyAction === "save" ? "Saving..." : "Save"}</span>
                  </button>
                ))}
            </>
          )}
        </div>

        <span
          key={timerEpoch}
          className={`toast-progress ${isPaused ? "is-paused" : ""}`}
          style={{ "--toast-ms": `${QUICK_TOAST_DURATION_MS}ms` } as CSSProperties}
          aria-hidden="true"
        />
      </div>
    </div>
  );
}
