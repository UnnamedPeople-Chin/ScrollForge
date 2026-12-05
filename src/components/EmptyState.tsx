import type { CSSProperties } from "react";
import { BrandMark, Icon } from "../lib/icons";
import type { RecentCaptureEntry } from "../types/studio";

interface EmptyStateProps {
  dragActive?: boolean;
  captureHotkey?: string;
  recentCaptures?: RecentCaptureEntry[];
  onCapture: () => void;
  onOpen: () => void;
  onPaste: () => void;
  onOpenRecent?: (entry: RecentCaptureEntry) => void;
  onRevealRecent?: (path: string) => void;
  onRemoveRecent?: (id: string) => void;
  onClearRecent?: () => void;
}

const DATE_FMT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

export function formatRelativeTime(tsMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return DATE_FMT.format(new Date(tsMs));
}

export function EmptyState({
  dragActive = false,
  captureHotkey = "F9",
  recentCaptures = [],
  onCapture,
  onOpen,
  onPaste,
  onOpenRecent,
  onRevealRecent,
  onRemoveRecent,
  onClearRecent,
}: EmptyStateProps) {
  const visibleRecent = recentCaptures.slice(0, 8);

  return (
    <div className="empty-layout">
      <div className={`empty-card ${dragActive ? "drag-over" : ""}`}>
        <div className="empty-icon" aria-hidden="true">
          <BrandMark size={52} />
        </div>
        <h2 className="empty-title">No capture yet</h2>
        <p className="empty-body">
          Capture a scrolling window, or open an image to annotate.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button type="button" className="cta-btn" onClick={onCapture}>
            <Icon name="capture" size={16} />
            <span>Start capture</span>
            <kbd className="kbd kbd-onacc" aria-hidden="true">
              {captureHotkey}
            </kbd>
          </button>
          <button type="button" className="opt-btn" style={{ height: 32 }} onClick={onOpen}>
            <Icon name="open" size={16} />
            <span>Open image</span>
            <kbd className="kbd" aria-hidden="true">
              Ctrl+O
            </kbd>
          </button>
          <button type="button" className="opt-btn" style={{ height: 32 }} onClick={onPaste}>
            <Icon name="paste" size={16} />
            <span>Paste</span>
            <kbd className="kbd" aria-hidden="true">
              Ctrl+V
            </kbd>
          </button>
        </div>
        <p className="empty-drop-hint">or drop an image here</p>
      </div>

      {visibleRecent.length > 0 && (
        <section className="recent-section" aria-label="Recent captures">
          <div className="recent-head">
            <div className="recent-title-row">
              <Icon name="history" size={14} />
              <h3 className="recent-heading">Recent captures</h3>
            </div>
            {onClearRecent && (
              <button
                type="button"
                className="opt-btn sm"
                onClick={onClearRecent}
                aria-label="Clear recent captures"
              >
                Clear history
              </button>
            )}
          </div>

          <div className="recent-grid">
            {visibleRecent.map((item, idx) => (
              <div
                key={item.id}
                className="recent-card"
                style={{ "--stagger-i": idx } as CSSProperties}
              >
                <button
                  type="button"
                  className="recent-card-open"
                  onClick={() => onOpenRecent?.(item)}
                  title={`Open ${item.filename}`}
                >
                  <div className="recent-thumb-wrap">
                    <img
                      src={`data:image/jpeg;base64,${item.thumb_base64}`}
                      alt={item.filename}
                      width={220}
                      height={132}
                      className="recent-thumb"
                    />
                  </div>
                  <div className="recent-card-name" title={item.filename}>
                    {item.filename}
                  </div>
                </button>
                <div className="recent-card-foot">
                  <span className="mono recent-card-meta">
                    {item.width}x{item.height} · {formatRelativeTime(item.timestamp_ms)}
                  </span>
                  <div className="recent-card-actions">
                    {onRevealRecent && (
                      <button
                        type="button"
                        className="toast-close"
                        aria-label={`Show ${item.filename} in folder`}
                        title="Show in folder"
                        onClick={() => onRevealRecent(item.path)}
                      >
                        <Icon name="folder" size={13} />
                      </button>
                    )}
                    {onRemoveRecent && (
                      <button
                        type="button"
                        className="toast-close"
                        aria-label={`Remove ${item.filename} from history`}
                        title="Remove from history"
                        onClick={() => onRemoveRecent(item.id)}
                      >
                        <Icon name="close" size={13} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
