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
        <div className="empty-icon" aria-hidden="true">
          <Icon name="capture" size={24} />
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
              F9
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
    </div>
  );
}
