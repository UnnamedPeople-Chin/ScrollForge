import { Icon } from "../lib/icons";
import type { ShapeKind, ToolId } from "../types/studio";

export const INK_COLORS = [
  "#FF6B5B",
  "#C9F31D",
  "#4DC4FF",
  "#FFC83D",
  "#F6FFD9",
  "#0B0B0B",
];

const TOOL_LABELS: Record<ToolId, string> = {
  select: "Select",
  pan: "Pan",
  crop: "Crop",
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
  onColorChange: (color: string) => void;
  onSizeChange: (size: number) => void;
  onShapeChange: (shape: ShapeKind) => void;
  onDeleteSelected: () => void;
  onCancelCrop: () => void;
  onApplyCrop: () => void;
}

export function OptionsBar({
  hasDoc,
  tool,
  color,
  size,
  shape,
  hasSelection,
  hasPendingCrop,
  onColorChange,
  onSizeChange,
  onShapeChange,
  onDeleteSelected,
  onCancelCrop,
  onApplyCrop,
}: OptionsBarProps) {
  const showSwatches = ["highlight", "text", "pen", "shapes"].includes(tool);
  const showStepper = ["highlight", "text", "pen", "shapes", "blur"].includes(tool);
  const sizeLabel = tool === "text" ? "Font" : tool === "blur" ? "Block" : "Stroke";

  return (
    <div className="opts-bar">
      <span className="font-semibold">{TOOL_LABELS[tool]}</span>
      <i className="divider-v" aria-hidden="true" />

      {!hasDoc ? (
        <span style={{ color: "var(--tx2)" }}>Load or capture an image to start editing</span>
      ) : (
        <>
          {showSwatches && (
            <>
              <div className="flex items-center gap-2" role="radiogroup" aria-label="Ink color">
                {INK_COLORS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    role="radio"
                    aria-checked={color === hex}
                    aria-label={`Ink color ${hex}`}
                    className={`swatch ${color === hex ? "on" : ""}`}
                    style={{ background: hex }}
                    onClick={() => onColorChange(hex)}
                  />
                ))}
              </div>
              <i className="divider-v" aria-hidden="true" />
            </>
          )}

          {showStepper && (
            <div className="flex items-center gap-1" style={{ color: "var(--tx2)" }}>
              <span>{sizeLabel}</span>
              <button
                type="button"
                className="stepper-btn"
                aria-label={`Decrease ${sizeLabel}`}
                onClick={() => onSizeChange(Math.max(1, size - 1))}
              >
                <Icon name="minus" size={12} />
              </button>
              <b className="mono min-w-[44px] text-center font-medium" style={{ color: "var(--tx)" }}>
                {size} px
              </b>
              <button
                type="button"
                className="stepper-btn"
                aria-label={`Increase ${sizeLabel}`}
                onClick={() => onSizeChange(Math.min(32, size + 1))}
              >
                <Icon name="plus" size={12} />
              </button>
            </div>
          )}

          {tool === "shapes" && (
            <>
              <i className="divider-v" aria-hidden="true" />
              <div className="shape-seg" role="radiogroup" aria-label="Active shape">
                {SHAPES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    role="radio"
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
              <span style={{ color: "var(--tx2)" }}>{shape}</span>
            </>
          )}

          {tool === "select" && (
            <span style={{ color: "var(--tx2)" }}>
              {hasSelection ? "1 object selected (drag to move, Del to remove)" : "Click an annotation to select"}
            </span>
          )}
          {tool === "pan" && <span style={{ color: "var(--tx2)" }}>Drag the canvas to move around</span>}
          {tool === "blur" && (
            <span style={{ color: "var(--tx2)" }}>Drag over sensitive text or regions to pixelate</span>
          )}
          {tool === "crop" && (
            <span style={{ color: "var(--tx2)" }}>
              {hasPendingCrop
                ? "Press Enter or Apply Crop to confirm, Esc to cancel"
                : "Drag across canvas to define the crop bounds"}
            </span>
          )}
          {tool === "eraser" && (
            <span style={{ color: "var(--tx2)" }}>Click or drag across annotations to remove them</span>
          )}
          {tool === "highlight" && (
            <span style={{ color: "var(--tx2)" }}>Hold Shift while dragging for a straight horizontal highlight</span>
          )}

          <span className="flex-1" />

          {tool === "select" && hasSelection && (
            <button type="button" className="opt-btn dg" onClick={onDeleteSelected}>
              <Icon name="eraser" size={14} />
              <span>Delete Selected</span>
            </button>
          )}

          {tool === "crop" && hasPendingCrop && (
            <>
              <button type="button" className="opt-btn" onClick={onCancelCrop}>
                Cancel Crop
              </button>
              <button type="button" className="opt-btn pri" onClick={onApplyCrop}>
                Apply Crop
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}
