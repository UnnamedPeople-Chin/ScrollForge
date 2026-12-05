import { Icon } from "../lib/icons";

interface StatusFooterProps {
  statusMessage: string;
  hasDoc: boolean;
  zoom: number;
  telemetryText: string;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
  onActualSize: () => void;
  onOpenShortcuts?: () => void;
}

export function StatusFooter({
  statusMessage,
  hasDoc,
  zoom,
  telemetryText,
  onZoomIn,
  onZoomOut,
  onFit,
  onActualSize,
  onOpenShortcuts,
}: StatusFooterProps) {
  const isActualZoom = hasDoc && Math.round(zoom * 100) === 100;
  return (
    <footer className="studio-footer">
      <span className="truncate">{statusMessage}</span>
      <div className="zoom-bar">
        <button
          type="button"
          disabled={!hasDoc}
          aria-label="Zoom out"
          title="Zoom out (Ctrl+-)"
          onClick={onZoomOut}
        >
          <Icon name="minus" size={12} />
        </button>
        <span className="mono zoom-readout">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          disabled={!hasDoc}
          aria-label="Zoom in"
          title="Zoom in (Ctrl++)"
          onClick={onZoomIn}
        >
          <Icon name="plus" size={12} />
        </button>
        <button
          type="button"
          disabled={!hasDoc}
          title="Fit canvas to viewport (Ctrl+0)"
          onClick={onFit}
        >
          Fit
        </button>
        <button
          type="button"
          disabled={!hasDoc}
          className={isActualZoom ? "is-active" : ""}
          title="Reset zoom to 100%"
          onClick={onActualSize}
        >
          100%
        </button>
      </div>
      <div className="footer-right">
        <span className="mono truncate text-right">{telemetryText}</span>
        {onOpenShortcuts && (
          <button
            type="button"
            className="footer-help-btn"
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts (?)"
            onClick={onOpenShortcuts}
          >
            ?
          </button>
        )}
      </div>
    </footer>
  );
}
