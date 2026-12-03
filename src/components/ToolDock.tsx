import { useEffect, useRef, useState } from "react";
import { Icon, type IconName } from "../lib/icons";
import type { PdfMode, ShapeKind, ToolId } from "../types/studio";

interface ToolDockProps {
  hasDoc: boolean;
  exporting?: boolean;
  activeTool: ToolId;
  activeShape: ShapeKind;
  canUndo: boolean;
  canRedo: boolean;
  showSeams: boolean;
  hasSeams: boolean;
  onSelectTool: (tool: ToolId) => void;
  onSelectShape: (shape: ShapeKind) => void;
  onUndo: () => void;
  onRedo: () => void;
  onToggleSeams: () => void;
  onSave: () => void;
  onSaveAll: () => void;
  onCopy: () => void;
  onExportPdf: (mode: PdfMode) => void;
}

const EDIT_TOOLS: Array<{ id: ToolId; label: string; tip: string }> = [
  { id: "select", label: "Select", tip: "Select & move annotations (V)" },
  { id: "pan", label: "Pan", tip: "Drag canvas (H)" },
  { id: "crop", label: "Crop", tip: "Crop image area (C)" },
  { id: "blur", label: "Blur", tip: "Pixelate sensitive area (B)" },
];

const ANNOTATE_TOOLS: Array<{ id: ToolId; label: string; tip: string }> = [
  { id: "highlight", label: "Highlight", tip: "Highlighter marker (M)" },
  { id: "text", label: "Text", tip: "Place text note (T)" },
  { id: "pen", label: "Pen", tip: "Freehand pen (P)" },
  { id: "eraser", label: "Eraser", tip: "Erase annotations (E)" },
];

const SHAPES: ShapeKind[] = ["Rectangle", "Ellipse", "Arrow", "Line"];

export function ToolDock({
  hasDoc,
  exporting = false,
  activeTool,
  activeShape,
  canUndo,
  canRedo,
  showSeams,
  hasSeams,
  onSelectTool,
  onSelectShape,
  onUndo,
  onRedo,
  onToggleSeams,
  onSave,
  onSaveAll,
  onCopy,
  onExportPdf,
}: ToolDockProps) {
  const [openMenu, setOpenMenu] = useState<"shapes" | "pdf" | null>(null);
  const dockRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (dockRef.current && !dockRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <div className={`dock-row ${hasDoc ? "" : "dimmed"}`} ref={dockRef}>
      <div className="dock-inner">
        <div className="dock-group" role="group" aria-label="Edit">
          {EDIT_TOOLS.map((t) => (
            <button
              key={t.id}
              type="button"
              disabled={!hasDoc}
              className={`dock-btn ${hasDoc && activeTool === t.id ? "on" : ""}`}
              title={t.tip}
              aria-pressed={hasDoc && activeTool === t.id}
              onClick={() => {
                setOpenMenu(null);
                onSelectTool(t.id);
              }}
            >
              <Icon name={t.id as IconName} size={16} />
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        <div className="dock-group" role="group" aria-label="Annotate">
          {ANNOTATE_TOOLS.map((t) => (
            <button
              key={t.id}
              type="button"
              disabled={!hasDoc}
              className={`dock-btn ${hasDoc && activeTool === t.id ? "on" : ""}`}
              title={t.tip}
              aria-pressed={hasDoc && activeTool === t.id}
              onClick={() => {
                setOpenMenu(null);
                onSelectTool(t.id);
              }}
            >
              <Icon name={t.id as IconName} size={16} />
              <span>{t.label}</span>
            </button>
          ))}

          <div className="relative">
            <button
              type="button"
              disabled={!hasDoc}
              className={`dock-btn ${hasDoc && activeTool === "shapes" ? "on" : ""}`}
              title="Draw shape (R)"
              aria-pressed={hasDoc && activeTool === "shapes"}
              aria-expanded={openMenu === "shapes"}
              aria-haspopup="menu"
              onClick={() => {
                onSelectTool("shapes");
                setOpenMenu((prev) => (prev === "shapes" ? null : "shapes"));
              }}
            >
              <Icon name="shapes" size={16} />
              <span>Shapes</span>
              <Icon name="chev" size={12} />
            </button>
            {openMenu === "shapes" && hasDoc && (
              <div className="dock-menu" role="menu" aria-label="Shape options">
                {SHAPES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    role="menuitemradio"
                    aria-checked={activeShape === s}
                    className={`dock-menu-item ${activeShape === s ? "on" : ""}`}
                    onClick={() => {
                      onSelectShape(s);
                      onSelectTool("shapes");
                      setOpenMenu(null);
                    }}
                  >
                    <span>{s}</span>
                    <Icon name={s} size={14} />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="dock-group" role="group" aria-label="History">
          <button
            type="button"
            disabled={!hasDoc || !canUndo}
            className="dock-btn"
            title="Undo (Ctrl+Z)"
            onClick={() => {
              setOpenMenu(null);
              onUndo();
            }}
          >
            <Icon name="undo" size={16} />
            <span>Undo</span>
          </button>
          <button
            type="button"
            disabled={!hasDoc || !canRedo}
            className="dock-btn"
            title="Redo (Ctrl+Y)"
            onClick={() => {
              setOpenMenu(null);
              onRedo();
            }}
          >
            <Icon name="redo" size={16} />
            <span>Redo</span>
          </button>
        </div>

        <div className="dock-group" role="group" aria-label="Review">
          <button
            type="button"
            disabled={!hasDoc || !hasSeams}
            className={`dock-btn ${hasDoc && hasSeams && showSeams ? "on" : ""}`}
            aria-pressed={showSeams}
            title="Toggle stitch seam lines & scroll gap markers"
            onClick={() => {
              setOpenMenu(null);
              onToggleSeams();
            }}
          >
            <Icon name="seams" size={16} />
            <span>Seams</span>
          </button>
        </div>

        <div className="dock-group" role="group" aria-label="Export">
          <button
            type="button"
            disabled={!hasDoc || exporting}
            className="dock-btn"
            title="Save edited image (Ctrl+S)"
            onClick={() => {
              setOpenMenu(null);
              onSave();
            }}
          >
            <Icon name="save" size={16} />
            <span>Save</span>
          </button>
          <button
            type="button"
            disabled={!hasDoc || exporting}
            className="dock-btn"
            title="Save stitched image and raw capture frames (Ctrl+Shift+S)"
            onClick={() => {
              setOpenMenu(null);
              onSaveAll();
            }}
          >
            <Icon name="saveall" size={16} />
            <span>Save All</span>
          </button>
          <button
            type="button"
            disabled={!hasDoc || exporting}
            className="dock-btn"
            title="Copy composite image to clipboard (Ctrl+C)"
            onClick={() => {
              setOpenMenu(null);
              onCopy();
            }}
          >
            <Icon name="copy" size={16} />
            <span>Copy</span>
          </button>

          <div className="relative">
            <button
              type="button"
              disabled={!hasDoc || exporting}
              className="dock-btn"
              title="Export PDF (Ctrl+E)"
              aria-expanded={openMenu === "pdf"}
              aria-haspopup="menu"
              onClick={() => setOpenMenu((prev) => (prev === "pdf" ? null : "pdf"))}
            >
              <Icon name="pdf" size={16} />
              <span>Export PDF</span>
              <Icon name="chev" size={12} />
            </button>
            {openMenu === "pdf" && hasDoc && (
              <div className="dock-menu" role="menu" aria-label="PDF export mode">
                <button
                  type="button"
                  role="menuitem"
                  className="dock-menu-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onExportPdf("continuous");
                  }}
                >
                  <span>Continuous PDF</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="dock-menu-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onExportPdf("paginated");
                  }}
                >
                  <span>Paginated A4</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
