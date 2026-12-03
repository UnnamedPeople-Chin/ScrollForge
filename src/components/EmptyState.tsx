import { Icon } from "../lib/icons";

interface EmptyStateProps {
  dragActive?: boolean;
  onCapture: () => void;
  onOpen: () => void;
  onPaste: () => void;
}

export function EmptyState({ dragActive = false, onCapture, onOpen, onPaste }: EmptyStateProps) {
  return (
    <div className="m-auto flex items-center justify-center">
      <div className={`empty-card ${dragActive ? "drag-over" : ""}`}>
        <div className="empty-icon">
          <Icon name="capture" size={26} />
        </div>
        <h2 className="m-0 text-[18px] leading-[24px] font-semibold tracking-[-0.2px]">
          No capture loaded yet
        </h2>
        <p className="m-0 mb-4 text-[13px] leading-[20px]" style={{ color: "var(--tx2)" }}>
          Select a screen region to record a scrolling capture, or open or paste an existing screenshot to edit and export.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button type="button" className="cta-btn" style={{ marginLeft: 0 }} onClick={onCapture}>
            <Icon name="capture" size={16} />
            <span>Start Capture (F9)</span>
          </button>
          <button type="button" className="opt-btn" style={{ height: 32 }} onClick={onOpen}>
            <Icon name="open" size={16} />
            <span>Open Image</span>
          </button>
          <button type="button" className="opt-btn" style={{ height: 32 }} onClick={onPaste}>
            <Icon name="paste" size={16} />
            <span>Paste Clipboard</span>
          </button>
        </div>
        <p className="mono m-0 mt-3 text-[11px]" style={{ color: "var(--tx2)" }}>
          Shortcuts: F9 Capture · V Select · B Blur · M Highlight · P Pen · T Text · R Shapes · Ctrl+S Save · Ctrl+E PDF
        </p>
      </div>
    </div>
  );
}
