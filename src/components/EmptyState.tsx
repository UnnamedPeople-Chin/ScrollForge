import type { CSSProperties } from "react";
import { Icon } from "../lib/icons";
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

const STAMP_FMT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** Auto-named captures share a long prefix, so a list shows when they were taken instead. */
export function captureLabel(filename: string): string {
  const m = /^ScrollForge_(capture|snap|ocr)_(\d+)-(\d+)-(\d+)_(\d+)-(\d+)-\d+\.png$/.exec(filename);
  if (!m) return filename;
  const [year, month, day, hour, minute] = m.slice(2).map(Number);
  return STAMP_FMT.format(new Date(year, month - 1, day, hour, minute));
}

/** Three scrolled frames overlapping at their seams: what a capture does. */
function StitchFigure() {
  const lines = [150, 118, 136, 96, 142, 124, 88, 146, 110, 132, 100, 140, 122, 92, 138];
  const frames = [0, 88, 176];
  return (
    <svg className="empty-figure" viewBox="0 0 320 300" aria-hidden="true">
      <rect className="fig-page" x="76" y="6" width="190" height="288" rx="8" />
      {lines.map((w, i) => (
        <rect key={i} className="fig-line" x="94" y={24 + i * 18} width={w} height="6" rx="3" />
      ))}
      {frames.map((y, i) => (
        <rect
          key={y}
          className={`fig-frame ${i === 2 ? "is-current" : ""}`}
          x={76 - (2 - i) * 22 + 22}
          y={6 + y}
          width="190"
          height="112"
          rx="8"
        />
      ))}
      {[106, 194].map((y) => (
        <path key={y} className="fig-seam" d={`M40 ${y}H302`} />
      ))}
    </svg>
  );
}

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
    <div className={`empty-layout ${dragActive ? "drag-over" : ""}`}>
      <div className="empty-hero">
        <div className="empty-copy">
          <h2 className="empty-title">
            {visibleRecent.length > 0 ? "New capture" : "Capture the whole page, not just the screen"}
          </h2>
          <p className="empty-body">
            Pick an area and scroll. The frames are joined into one image you can mark up and export.
          </p>
          <div className="empty-actions">
            <button type="button" className="cta-btn" onClick={onCapture}>
              <Icon name="capture" size={16} />
              <span>Start capture</span>
              <kbd className="kbd kbd-onacc" aria-hidden="true">
                {captureHotkey}
              </kbd>
            </button>
            <button type="button" className="opt-btn lg" onClick={onOpen}>
              <Icon name="open" size={16} />
              <span>Open image</span>
              <kbd className="kbd" aria-hidden="true">
                Ctrl+O
              </kbd>
            </button>
            <button type="button" className="opt-btn lg" onClick={onPaste}>
              <Icon name="paste" size={16} />
              <span>Paste</span>
              <kbd className="kbd" aria-hidden="true">
                Ctrl+V
              </kbd>
            </button>
          </div>
          <p className="empty-drop-hint">
            {dragActive ? "Drop to open the image" : "You can also drop an image anywhere here."}
          </p>
        </div>
        {visibleRecent.length === 0 && <StitchFigure />}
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
                      alt=""
                      width={220}
                      height={132}
                      className="recent-thumb"
                    />
                  </div>
                  <div className="recent-card-name" title={item.filename}>
                    {captureLabel(item.filename)}
                  </div>
                </button>
                <div className="recent-card-foot">
                  <span className="mono recent-card-meta">
                    {item.width} x {item.height} · {formatRelativeTime(item.timestamp_ms)}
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
