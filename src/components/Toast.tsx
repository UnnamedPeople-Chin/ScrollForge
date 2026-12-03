import { useEffect, useState } from "react";

export interface ToastItem {
  id: string;
  kind: "success" | "warning" | "error";
  message: string;
  subtitle?: string;
  actionLabel?: string;
  onAction?: () => void;
}

interface ToastRowProps {
  item: ToastItem;
  onDismiss: (id: string) => void;
}

function ToastRow({ item, onDismiss }: ToastRowProps) {
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    if (item.kind === "error" || hovered) return;
    const ms = item.actionLabel ? 4500 : 2500;
    const timer = window.setTimeout(() => onDismiss(item.id), ms);
    return () => window.clearTimeout(timer);
  }, [hovered, item.actionLabel, item.id, item.kind, onDismiss]);

  return (
    <div
      className="toast-card"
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
      {item.actionLabel && item.onAction && (
        <button
          type="button"
          className="opt-btn sm"
          onClick={() => {
            item.onAction?.();
            onDismiss(item.id);
          }}
        >
          {item.actionLabel}
        </button>
      )}
      <button
        type="button"
        className="toast-close"
        aria-label="Dismiss"
        onClick={() => onDismiss(item.id)}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </button>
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
