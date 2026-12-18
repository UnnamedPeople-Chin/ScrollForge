import { useEffect, useRef } from "react";
import { Icon } from "../lib/icons";
import { useAnimatedMount, useModalFocusTrap } from "../lib/motion";

interface ShortcutsModalProps {
  open: boolean;
  captureHotkey: string;
  captureHotkeyAlt: string;
  ocrHotkey?: string;
  replaceWinShiftS?: boolean;
  replacePrintScreen?: boolean;
  onClose: () => void;
}

interface ShortcutEntry {
  label: string;
  keys: string[];
}

export function ShortcutsModal({
  open,
  captureHotkey,
  captureHotkeyAlt,
  ocrHotkey = "Ctrl+Alt+O",
  replaceWinShiftS = false,
  replacePrintScreen = false,
  onClose,
}: ShortcutsModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const modalMount = useAnimatedMount(open, 150);

  useModalFocusTrap(open, dialogRef);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!modalMount.mounted) return null;

  const snapKeys = [
    ...(replaceWinShiftS ? ["Win+Shift+S"] : []),
    ...(captureHotkeyAlt ? [captureHotkeyAlt] : []),
    ...(replacePrintScreen ? ["PrintScreen"] : []),
  ];

  const groups: Array<{ title: string; items: ShortcutEntry[] }> = [
    {
      title: "Capture & Window",
      items: [
        { label: "Scroll capture", keys: [captureHotkey] },
        { label: "Snap capture", keys: snapKeys.length > 0 ? snapKeys : ["Off"] },
        { label: "Quick OCR capture", keys: ocrHotkey ? [ocrHotkey] : ["Off"] },
        { label: "Region / Window / Full", keys: ["1", "2", "3"] },
        { label: "Toggle Scroll/Snap or OCR", keys: ["S", "O"] },
        { label: "Delay 3s / Last / Hex", keys: ["D", "L", "C"] },
        { label: "Auto scroll / Flip dir", keys: ["Alt+A", "Alt+D"] },
        { label: "Add frame / Finish", keys: ["Alt+S", "F10"] },
        { label: "Settings / Shortcuts", keys: ["Ctrl+,", "?"] },
      ],
    },
    {
      title: "Annotation Tools",
      items: [
        { label: "Select / Pan", keys: ["V", "H"] },
        { label: "Crop / OCR region", keys: ["C", "O"] },
        { label: "Blur / Highlight", keys: ["B", "M"] },
        { label: "Pen / Text / Shapes", keys: ["P", "T", "R"] },
        { label: "Eraser / Delete selected", keys: ["E", "Del"] },
        { label: "Undo / Redo", keys: ["Ctrl+Z", "Ctrl+Y"] },
      ],
    },
    {
      title: "Export & Sharing",
      items: [
        { label: "Save composite PNG", keys: ["Ctrl+S"] },
        { label: "Save All raw frames", keys: ["Ctrl+Shift+S"] },
        { label: "Copy composite image", keys: ["Ctrl+C"] },
        { label: "Quick PNG path copy", keys: ["Ctrl+Shift+C"] },
        { label: "Export continuous PDF", keys: ["Ctrl+E"] },
      ],
    },
    {
      title: "Canvas & Utilities",
      items: [
        { label: "Extract full image OCR", keys: ["Ctrl+Shift+T"] },
        { label: "Pin to screen", keys: ["Ctrl+Shift+P"] },
        { label: "Zoom in / Zoom out", keys: ["Ctrl++", "Ctrl+-"] },
        { label: "Fit image to viewport", keys: ["Ctrl+0"] },
        { label: "Hold Space to pan", keys: ["Space"] },
      ],
    },
  ];

  return (
    <div
      className="modal-backdrop"
      data-state={modalMount.state}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="settings-modal shortcuts-modal"
        data-state={modalMount.state}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-modal-title"
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="2" y="5" width="20" height="14" rx="2" />
              <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M10 13h4M18 13h.01M7 16h10" />
            </svg>
            <h2 id="shortcuts-modal-title" className="modal-title">
              Keyboard Shortcuts
            </h2>
          </div>
          <button
            type="button"
            className="toast-close"
            aria-label="Close keyboard shortcuts"
            onClick={onClose}
          >
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="modal-body shortcuts-body">
          <div className="shortcuts-grid">
            {groups.map((grp) => (
              <section key={grp.title} className="shortcuts-group">
                <h3 className="shortcuts-group-title">{grp.title}</h3>
                <div className="shortcut-grid">
                  {grp.items.map((item) => (
                    <div key={item.label} className="shortcut-item">
                      <span>{item.label}</span>
                      <span className="shortcuts-key-cluster">
                        {item.keys.map((k) => (
                          <kbd key={k} className="kbd">
                            {k}
                          </kbd>
                        ))}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </div>

        <div className="modal-foot">
          <button type="button" className="opt-btn pri" onClick={onClose}>
            <span>Close</span>
            <kbd className="kbd kbd-onacc" aria-hidden="true">
              Esc
            </kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
