import type { CSSProperties } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { CAN_ANIMATE } from "../lib/motion";

export interface ToastAction {
  label: string;
  onClick: () => void;
  dismissOnClick?: boolean;
  primary?: boolean;
}

export interface ToastItem {
  id: string;
  kind: "success" | "warning" | "error";
  message: string;
  subtitle?: string;
  sticky?: boolean;
  actionLabel?: string;
  onAction?: () => void;
  actions?: ToastAction[];
}

interface ToastRowProps {
  item: ToastItem;
  onDismiss: (id: string) => void;
}

function ToastRow({ item, onDismiss }: ToastRowProps) {
  const [hovered, setHovered] = useState(false);
  const [closing, setClosing] = useState(false);
  const closeTimerRef = useRef<number | null>(null);

  const resolvedActions: ToastAction[] = item.actions?.length
    ? item.actions
    : item.actionLabel && item.onAction
      ? [{ label: item.actionLabel, onClick: item.onAction, dismissOnClick: true }]
      : [];

  const requestDismiss = useCallback(() => {
    if (!CAN_ANIMATE) {
      onDismiss(item.id);
      return;
    }
    setClosing((prev) => {
      if (prev) return prev;
      closeTimerRef.current = window.setTimeout(() => onDismiss(item.id), 160);
      return true;
    });
  }, [item.id, onDismiss]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  const autoDismissMs =
    item.kind === "error" || item.sticky ? 0 : resolvedActions.length > 0 ? 5000 : 2600;

  useEffect(() => {
    if (autoDismissMs <= 0 || hovered || closing) return;
    const timer = window.setTimeout(requestDismiss, autoDismissMs);
    return () => window.clearTimeout(timer);
  }, [autoDismissMs, closing, hovered, requestDismiss]);

  const state = closing ? "closed" : "open";

  return (
    <div className="toast-slot" data-state={state}>
      <div className="toast-slot-inner">
        <div
          className="toast-card"
          data-state={state}
          role={item.kind === "error" ? "alert" : "status"}
          aria-live={item.kind === "error" ? "assertive" : "polite"}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          <span className={`toast-icon ${item.kind}`} aria-hidden="true">
            {item.kind === "success" ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <path d="m8.5 12.5 2.5 2.5 4.8-5.5" />
              </svg>
            ) : item.kind === "warning" ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 9v4" />
                <path d="M12 17h.01" />
                <path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <path d="m15 9-6 6M9 9l6 6" />
              </svg>
            )}
          </span>
          <div className="toast-body">
            <span className="toast-msg">{item.message}</span>
            {item.subtitle && <span className="toast-sub mono">{item.subtitle}</span>}
          </div>
          {resolvedActions.length > 0 && (
            <div className="toast-actions">
              {resolvedActions.map((act) => (
                <button
                  key={act.label}
                  type="button"
                  className={`opt-btn sm ${act.primary ? "pri" : ""}`}
                  onClick={() => {
                    act.onClick();
                    if (act.dismissOnClick !== false) {
                      requestDismiss();
                    }
                  }}
                >
                  {act.label}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            className="toast-close"
            aria-label="Dismiss"
            onClick={requestDismiss}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
          {autoDismissMs > 0 && (
            <span
              className={`toast-progress ${hovered || closing ? "is-paused" : ""}`}
              style={{ "--toast-ms": `${autoDismissMs}ms` } as CSSProperties}
              aria-hidden="true"
            />
          )}
        </div>
      </div>
    </div>
  );
}

interface ToastStackProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export function ToastStack({ toasts, onDismiss }: ToastStackProps) {
  if (toasts.length === 0) return null;
  const visible = toasts.slice(-3);
  return (
    <div className="toast-stack">
      {visible.map((t) => (
        <ToastRow key={t.id} item={t} onDismiss={onDismiss} />
      ))}
    </div>
  );
}
