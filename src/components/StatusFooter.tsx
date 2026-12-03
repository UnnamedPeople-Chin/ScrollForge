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
}: StatusFooterProps) {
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
        <span className="mono min-w-[48px] text-center" style={{ color: "var(--tx)" }}>
          {Math.round(zoom * 100)}%
        </span>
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
          title="Reset zoom to 100%"
          onClick={onActualSize}
        >
          100%
        </button>
      </div>
      <span className="mono text-right">{telemetryText}</span>
    </footer>
  );
}
