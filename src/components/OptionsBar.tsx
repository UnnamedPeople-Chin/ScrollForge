import { useRef } from "react";
import { Icon, type IconName } from "../lib/icons";
import { useSlidingIndicator } from "../lib/motion";
import type { ShapeKind, ToolId } from "../types/studio";

export const INK_SWATCHES: Array<{ hex: string; name: string }> = [
  { hex: "#FF6B5B", name: "Coral" },
  { hex: "#C9F31D", name: "Lime" },
  { hex: "#4DC4FF", name: "Sky" },
  { hex: "#FFC83D", name: "Amber" },
  { hex: "#F6FFD9", name: "Paper" },
  { hex: "#0B0B0B", name: "Carbon" },
];

export const INK_COLORS = INK_SWATCHES.map((s) => s.hex);

const TOOL_LABELS: Record<ToolId, string> = {
  select: "Select",
  pan: "Pan",
  crop: "Crop",
  ocr: "Extract Text",
  blur: "Blur",
  highlight: "Highlight",
  text: "Text",
  pen: "Pen",
  eraser: "Eraser",
  shapes: "Shapes",
};

const SHAPES: ShapeKind[] = ["Rectangle", "Ellipse", "Arrow", "Line"];

interface OptionsBarProps {
  hasDoc: boolean;
  tool: ToolId;
  color: string;
  size: number;
  shape: ShapeKind;
  hasSelection: boolean;
  hasPendingCrop: boolean;
  canResetCrop?: boolean;
  ocrBusy?: boolean;
  onColorChange: (color: string) => void;
  onSizeChange: (size: number) => void;
  onShapeChange: (shape: ShapeKind) => void;
  onDeleteSelected: () => void;
  onResetCrop?: () => void;
  onCancelCrop: () => void;
  onApplyCrop: () => void;
  onExtractFullText?: () => void;
}

export function OptionsBar({
  hasDoc,
  tool,
  color,
  size,
  shape,
  hasSelection,
  hasPendingCrop,
  canResetCrop = false,
  ocrBusy = false,
  onColorChange,
  onSizeChange,
  onShapeChange,
  onDeleteSelected,
  onResetCrop,
  onCancelCrop,
  onApplyCrop,
  onExtractFullText,
}: OptionsBarProps) {
  const shapeSegRef = useRef<HTMLDivElement>(null);
  const shapePill = useSlidingIndicator(
    shapeSegRef,
    tool === "shapes" ? shape : null,
    hasDoc && tool === "shapes",
  );

  const showSwatches = ["highlight", "text", "pen", "shapes"].includes(tool);
  const showStepper = ["highlight", "text", "pen", "shapes", "blur"].includes(tool);
  const sizeLabel = tool === "text" ? "Font" : tool === "blur" ? "Block" : "Stroke";
  const minSize = tool === "blur" || tool === "text" ? 12 : tool === "highlight" ? 6 : 1;
  const maxSize = tool === "text" || tool === "highlight" ? 64 : 36;
  const stepSize = tool === "blur" || tool === "text" || tool === "highlight" ? 2 : 1;

  return (
    <div className="opts-bar">
      <span className="opts-tool-title">
        <Icon name={tool as IconName} size={16} />
        <span>{TOOL_LABELS[tool]}</span>
      </span>
      <i className="divider-v" aria-hidden="true" />

      {!hasDoc ? (
        <span className="hint">Load or capture an image to start editing</span>
      ) : (
        <div key={tool} className="opts-content">
          {showSwatches && (
            <>
              <div className="flex items-center gap-1" role="radiogroup" aria-label="Ink color">
                {INK_SWATCHES.map((sw) => (
                  <button
                    key={sw.hex}
                    type="button"
                    role="radio"
                    aria-checked={color === sw.hex}
                    aria-label={sw.name}
                    title={sw.name}
                    className={`swatch ${color === sw.hex ? "on" : ""}`}
                    onClick={() => onColorChange(sw.hex)}
                  >
                    <span className="swatch-dot" style={{ background: sw.hex }} />
                  </button>
                ))}
              </div>
              <i className="divider-v" aria-hidden="true" />
            </>
          )}

          {showStepper && (
            <div className="flex flex-none items-center gap-2">
              <span className="text-[12px]" style={{ color: "var(--tx2)" }}>
                {sizeLabel}
              </span>
              <div className="stepper-seg">
                <button
                  type="button"
                  className="stepper-btn"
                  aria-label={`Decrease ${sizeLabel}`}
                  onClick={() => onSizeChange(Math.max(minSize, size - stepSize))}
                >
                  <Icon name="minus" size={12} />
                </button>
                <b className="mono stepper-val">{size} px</b>
                <button
                  type="button"
                  className="stepper-btn"
                  aria-label={`Increase ${sizeLabel}`}
                  onClick={() => onSizeChange(Math.min(maxSize, size + stepSize))}
                >
                  <Icon name="plus" size={12} />
                </button>
              </div>
            </div>
          )}

          {tool === "shapes" && (
            <>
              <i className="divider-v" aria-hidden="true" />
              <div
                ref={shapeSegRef}
                className="shape-seg"
                data-pill-ready={shapePill.ready ? "true" : undefined}
                role="radiogroup"
                aria-label="Active shape"
              >
                {shapePill.ready && shapePill.style && (
                  <span
                    className={`sliding-pill ${shapePill.animated ? "is-animated" : ""}`}
                    style={shapePill.style}
                    aria-hidden="true"
                  />
                )}
                {SHAPES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    role="radio"
                    data-pill-key={s}
                    aria-checked={shape === s}
                    aria-label={s}
                    title={s}
                    className={shape === s ? "on" : ""}
                    onClick={() => onShapeChange(s)}
                  >
                    <Icon name={s} size={14} />
                  </button>
                ))}
              </div>
              <span className="hint">{shape}</span>
            </>
          )}

          {tool === "select" && (
            <span className="hint">
              {hasSelection ? "1 object selected · drag to move, Del to remove" : "Click an annotation to select"}
            </span>
          )}
          {tool === "pan" && <span className="hint">Drag the canvas or hold Space to pan</span>}
          {tool === "blur" && (
            <span className="hint">Drag over sensitive text or regions to pixelate</span>
          )}
          {tool === "crop" && (
            <span className="hint">
              {hasPendingCrop
                ? "Drag corners or edges to adjust, drag inside to move, Enter to apply"
                : "Drag corners or edges to trim, or drag across canvas to draw a region"}
            </span>
          )}
          {tool === "ocr" && (
            <span className="hint">
              Drag an area to copy its text, or extract text from the full image
            </span>
          )}
          {tool === "eraser" && (
            <span className="hint">Click or drag across annotations to remove them</span>
          )}
          {tool === "highlight" && (
            <span className="hint">Hold Shift while dragging for a straight horizontal highlight</span>
          )}
          {tool === "pen" && <span className="hint">Drag to draw freehand</span>}
          {tool === "text" && <span className="hint">Click to place a note · Shift+Enter for new line</span>}

          {tool === "select" && hasSelection && (
            <button type="button" className="opt-btn dg" onClick={onDeleteSelected}>
              <Icon name="eraser" size={14} />
              <span>Delete</span>
            </button>
          )}

          {tool === "crop" && (
            <>
              {canResetCrop && onResetCrop && (
                <button type="button" className="opt-btn" onClick={onResetCrop}>
                  <span>Reset</span>
                </button>
              )}
              <button type="button" className="opt-btn" onClick={onCancelCrop}>
                <span>Cancel</span>
                <kbd className="kbd" aria-hidden="true">
                  Esc
                </kbd>
              </button>
              <button
                type="button"
                className="opt-btn pri"
                disabled={!hasPendingCrop}
                onClick={onApplyCrop}
              >
                <span>Apply Crop</span>
                <kbd className="kbd kbd-onacc" aria-hidden="true">
                  ↵
                </kbd>
              </button>
            </>
          )}
          {tool === "ocr" && onExtractFullText && (
            <button
              type="button"
              className="opt-btn pri"
              disabled={ocrBusy}
              onClick={onExtractFullText}
            >
              <Icon name="ocr" size={14} />
              <span>{ocrBusy ? "Extracting..." : "Extract full image"}</span>
              <kbd className="kbd kbd-onacc" aria-hidden="true">
                Ctrl+Shift+T
              </kbd>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
