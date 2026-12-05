import { useEffect, useRef, useState } from "react";
import { CopyMorphIcon, Icon } from "../lib/icons";
import { useAnimatedMount, useModalFocusTrap } from "../lib/motion";
import type { OcrExtractResult } from "../types/studio";

export interface OcrModalState {
  open: boolean;
  loading: boolean;
  sourceLabel: string;
  result: OcrExtractResult | null;
  error: string | null;
  autoCopied: boolean;
}

interface OcrModalProps {
  state: OcrModalState;
  onClose: () => void;
  onCopyText: (text: string) => Promise<void> | void;
}

export function OcrModal({ state, onClose, onCopyText }: OcrModalProps) {
  const [textDraft, setTextDraft] = useState<string>("");
  const [copiedJustNow, setCopiedJustNow] = useState<boolean>(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const modalMount = useAnimatedMount(state.open, 150);

  useModalFocusTrap(state.open, dialogRef);

  useEffect(() => {
    setTextDraft(state.result?.text ?? "");
    setCopiedJustNow(false);
  }, [state.result, state.open]);

  useEffect(() => {
    if (!state.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [state.open, onClose]);

  if (!modalMount.mounted) return null;

  const hasText = Boolean(state.result && textDraft.trim().length > 0);

  const handleCopy = async () => {
    if (!textDraft.trim()) return;
    await onCopyText(textDraft);
    setCopiedJustNow(true);
    window.setTimeout(() => setCopiedJustNow(false), 1600);
  };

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
        className="settings-modal ocr-modal"
        data-state={modalMount.state}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ocr-modal-title"
      >
        <div className="modal-head">
          <div className="modal-title-row">
            <Icon name="ocr" size={16} />
            <h2 id="ocr-modal-title" className="modal-title">
              Extracted Text
            </h2>
            <span className="mono text-[11px]" style={{ color: "var(--tx2)" }}>
              {state.sourceLabel}
            </span>
          </div>
          <button
            type="button"
            className="toast-close"
            aria-label="Close extracted text dialog"
            onClick={onClose}
          >
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="modal-body">
          {state.loading ? (
            <div className="ocr-state-box">
              <div className="setting-label">Extracting text with Windows OCR...</div>
              <div className="setting-desc">
                Processing happens locally on your device without sending image data online.
              </div>
            </div>
          ) : state.error ? (
            <div className="ocr-state-box is-error" role="alert">
              <div className="setting-label">Could not extract text</div>
              <div className="setting-desc">{state.error}</div>
            </div>
          ) : !state.result || state.result.lines === 0 ? (
            <div className="ocr-state-box">
              <div className="setting-label">No readable text found in this area.</div>
              <div className="setting-desc">
                Try selecting a tighter text region or zooming in before running OCR.
              </div>
            </div>
          ) : (
            <>
              <div className="ocr-meta-bar">
                <span className="mono text-[11px]" style={{ color: "var(--tx2)" }}>
                  {state.result.lines} line(s) · {textDraft.length} chars · {state.result.language}
                </span>
                {(state.autoCopied || copiedJustNow) && (
                  <span className="ocr-copied-note">
                    <Icon name="check" size={12} />
                    <span>{copiedJustNow ? "Copied" : "Auto-copied to clipboard"}</span>
                  </span>
                )}
              </div>
              <label htmlFor="ocr-extracted-textarea" className="sr-only">
                Extracted text
              </label>
              <textarea
                id="ocr-extracted-textarea"
                aria-label="Extracted text"
                className="ocr-textarea mono"
                rows={10}
                value={textDraft}
                onChange={(e) => setTextDraft(e.target.value)}
              />
            </>
          )}
        </div>

        <div className="modal-foot">
          <button type="button" className="opt-btn" onClick={onClose}>
            <span>Close</span>
            <kbd className="kbd" aria-hidden="true">
              Esc
            </kbd>
          </button>
          {hasText && (
            <button
              type="button"
              className="opt-btn pri"
              onClick={() => void handleCopy()}
            >
              <CopyMorphIcon copied={copiedJustNow} size={14} />
              <span>{copiedJustNow ? "Copied" : "Copy text"}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
