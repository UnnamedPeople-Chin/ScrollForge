import { useEffect, useRef, useState } from "react";
import { CopyMorphIcon, Icon, type IconName } from "../lib/icons";
import { useAnimatedMount, useSlidingIndicator } from "../lib/motion";
import type {
  AiSlicesCopyMode,
  PdfMode,
  QuickCopyMode,
  QuickExportFormat,
  ShapeKind,
  ToolId,
} from "../types/studio";

interface ToolDockProps {
  hasDoc: boolean;
  exporting?: boolean;
  justCopied?: boolean;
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
  onQuickCopy: (format: QuickExportFormat, mode: QuickCopyMode) => void;
  onCopyAiSlices: (mode: AiSlicesCopyMode) => void;
  onPin: () => void;
  onExportPdf: (mode: PdfMode) => void;
}

const NAV_TOOLS: Array<{ id: ToolId; label: string; key: string }> = [
  { id: "select", label: "Select", key: "V" },
  { id: "pan", label: "Pan", key: "H" },
];

const DRAW_TOOLS: Array<{ id: ToolId; label: string; key: string }> = [
  { id: "blur", label: "Blur", key: "B" },
  { id: "highlight", label: "Highlight", key: "M" },
  { id: "pen", label: "Pen", key: "P" },
  { id: "text", label: "Text", key: "T" },
];

const SHAPES: ShapeKind[] = ["Rectangle", "Ellipse", "Arrow", "Line"];

function handleMenuKeyDown(
  e: React.KeyboardEvent<HTMLDivElement>,
  onClose: () => void,
) {
  const items = Array.from(
    e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemradio"]'),
  );
  if (items.length === 0) return;
  const idx = items.indexOf(document.activeElement as HTMLButtonElement);
  if (e.key === "ArrowDown") {
    e.preventDefault();
    items[(idx + 1) % items.length]?.focus();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    items[(idx - 1 + items.length) % items.length]?.focus();
  } else if (e.key === "Home") {
    e.preventDefault();
    items[0]?.focus();
  } else if (e.key === "End") {
    e.preventDefault();
    items[items.length - 1]?.focus();
  } else if (e.key === "Escape") {
    e.preventDefault();
    onClose();
  }
}

export function ToolDock({
  hasDoc,
  exporting = false,
  justCopied = false,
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
  onQuickCopy,
  onCopyAiSlices,
  onPin,
  onExportPdf,
}: ToolDockProps) {
  const [openMenu, setOpenMenu] = useState<"shapes" | "copy" | "pdf" | null>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const shapesTriggerRef = useRef<HTMLButtonElement>(null);
  const copyTriggerRef = useRef<HTMLButtonElement>(null);
  const pdfTriggerRef = useRef<HTMLButtonElement>(null);
  const shapesMenuRef = useRef<HTMLDivElement>(null);
  const copyMenuRef = useRef<HTMLDivElement>(null);
  const pdfMenuRef = useRef<HTMLDivElement>(null);

  const toolPill = useSlidingIndicator(toolsRef, hasDoc ? activeTool : null, hasDoc);
  const shapesMount = useAnimatedMount(openMenu === "shapes" && hasDoc, 140);
  const copyMount = useAnimatedMount(openMenu === "copy" && hasDoc, 140);
  const pdfMount = useAnimatedMount(openMenu === "pdf" && hasDoc, 140);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (dockRef.current && !dockRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenMenu((prev) => {
          if (prev === "shapes") shapesTriggerRef.current?.focus();
          else if (prev === "copy") copyTriggerRef.current?.focus();
          else if (prev === "pdf") pdfTriggerRef.current?.focus();
          return null;
        });
      }
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    const menuEl =
      openMenu === "shapes"
        ? shapesMenuRef.current
        : openMenu === "copy"
          ? copyMenuRef.current
          : openMenu === "pdf"
            ? pdfMenuRef.current
            : null;
    if (!menuEl) return;
    const first = menuEl.querySelector<HTMLButtonElement>('[role="menuitem"], [role="menuitemradio"]');
    first?.focus();
  }, [openMenu]);

  const closeAndReturnFocus = (which: "shapes" | "copy" | "pdf") => {
    setOpenMenu(null);
    if (which === "shapes") shapesTriggerRef.current?.focus();
    else if (which === "copy") copyTriggerRef.current?.focus();
    else pdfTriggerRef.current?.focus();
  };

  const renderToolIcon = (t: { id: ToolId; label: string; key: string }) => (
    <span key={t.id} className="tip-wrap">
      <button
        type="button"
        disabled={!hasDoc}
        data-pill-key={t.id}
        className={`dock-icon-btn ${hasDoc && activeTool === t.id ? "on" : ""}`}
        aria-label={t.label}
        aria-pressed={hasDoc && activeTool === t.id}
        onClick={() => {
          setOpenMenu(null);
          onSelectTool(t.id);
        }}
      >
        <Icon name={t.id as IconName} size={16} />
      </button>
      <span className="tip" role="tooltip">
        <span>{t.label}</span>
        <span className="tip-kbd">{t.key}</span>
      </span>
    </span>
  );

  return (
    <div className="dock-row" ref={dockRef}>
      <div className="dock-inner">
        <div className="dock-cell-left" role="group" aria-label="History and review">
          <span className="tip-wrap">
            <button
              type="button"
              disabled={!hasDoc || !canUndo}
              className="dock-icon-btn"
              aria-label="Undo"
              onClick={() => {
                setOpenMenu(null);
                onUndo();
              }}
            >
              <Icon name="undo" size={16} />
            </button>
            <span className="tip" role="tooltip">
              <span>Undo</span>
              <span className="tip-kbd">Ctrl+Z</span>
            </span>
          </span>

          <span className="tip-wrap">
            <button
              type="button"
              disabled={!hasDoc || !canRedo}
              className="dock-icon-btn"
              aria-label="Redo"
              onClick={() => {
                setOpenMenu(null);
                onRedo();
              }}
            >
              <Icon name="redo" size={16} />
            </button>
            <span className="tip" role="tooltip">
              <span>Redo</span>
              <span className="tip-kbd">Ctrl+Y</span>
            </span>
          </span>

          {hasSeams && (
            <>
              <i className="dock-sep" aria-hidden="true" />
              <button
                type="button"
                disabled={!hasDoc}
                className={`dock-btn ${hasDoc && showSeams ? "on" : ""}`}
                aria-pressed={showSeams}
                title="Toggle stitch seam lines and scroll gap markers"
                onClick={() => {
                  setOpenMenu(null);
                  onToggleSeams();
                }}
              >
                <Icon name="seams" size={16} />
                <span>Seams</span>
              </button>
            </>
          )}
        </div>

        <div
          ref={toolsRef}
          className="dock-tools"
          data-pill-ready={toolPill.ready ? "true" : undefined}
          role="toolbar"
          aria-label="Annotation tools"
        >
          {toolPill.ready && toolPill.style && (
            <span
              className={`sliding-pill ${toolPill.animated ? "is-animated" : ""}`}
              style={toolPill.style}
              aria-hidden="true"
            />
          )}
          {NAV_TOOLS.map(renderToolIcon)}
          <i className="dock-sep" aria-hidden="true" />
          {renderToolIcon({ id: "crop", label: "Crop", key: "C" })}
          {renderToolIcon({ id: "ocr", label: "Extract Text", key: "O" })}
          <i className="dock-sep" aria-hidden="true" />
          {DRAW_TOOLS.map(renderToolIcon)}

          <div className="relative inline-flex">
            <span className="tip-wrap">
              <button
                ref={shapesTriggerRef}
                type="button"
                disabled={!hasDoc}
                data-pill-key="shapes"
                className={`dock-icon-btn with-chev ${hasDoc && activeTool === "shapes" ? "on" : ""}`}
                aria-label="Shapes"
                aria-pressed={hasDoc && activeTool === "shapes"}
                aria-expanded={openMenu === "shapes"}
                aria-haspopup="menu"
                onClick={() => {
                  onSelectTool("shapes");
                  setOpenMenu((prev) => (prev === "shapes" ? null : "shapes"));
                }}
              >
                <Icon name="shapes" size={16} />
                <Icon
                  name="chev"
                  size={11}
                  className={`chev-icon ${openMenu === "shapes" ? "open" : ""}`}
                />
              </button>
              {openMenu !== "shapes" && (
                <span className="tip" role="tooltip">
                  <span>Shapes · {activeShape}</span>
                  <span className="tip-kbd">R</span>
                </span>
              )}
            </span>

            {shapesMount.mounted && (
              <div
                ref={shapesMenuRef}
                className="dock-menu"
                data-state={shapesMount.state}
                role="menu"
                aria-label="Shape options"
                onKeyDown={(e) => handleMenuKeyDown(e, () => closeAndReturnFocus("shapes"))}
              >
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
                      closeAndReturnFocus("shapes");
                    }}
                  >
                    <Icon name={s} size={15} />
                    <span>{s}</span>
                    {activeShape === s && (
                      <span className="dock-menu-check" aria-hidden="true">
                        ✓
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          <i className="dock-sep" aria-hidden="true" />
          {renderToolIcon({ id: "eraser", label: "Eraser", key: "E" })}
        </div>

        <div className="dock-cell-right" role="group" aria-label="Export">
          <span className="tip-wrap">
            <button
              type="button"
              disabled={!hasDoc || exporting}
              className="dock-icon-btn"
              aria-label="Pin to screen"
              onClick={() => {
                setOpenMenu(null);
                onPin();
              }}
            >
              <Icon name="pin" size={16} />
            </button>
            <span className="tip" role="tooltip">
              <span>Pin to screen</span>
              <span className="tip-kbd">Ctrl+Shift+P</span>
            </span>
          </span>

          <div className="relative inline-flex">
            <div className={`dock-split ${!hasDoc || exporting ? "is-disabled" : ""}`}>
              <span className="tip-wrap" style={{ height: "100%" }}>
                <button
                  type="button"
                  disabled={!hasDoc || exporting}
                  className={`dock-split-main ${justCopied ? "is-copied" : ""}`}
                  aria-label="Copy image"
                  onClick={() => {
                    setOpenMenu(null);
                    onCopy();
                  }}
                >
                  <CopyMorphIcon copied={justCopied} size={15} />
                  <span className="dock-action-label">{justCopied ? "Copied" : "Copy"}</span>
                </button>
                {openMenu !== "copy" && (
                  <span className="tip" role="tooltip">
                    <span>Copy image</span>
                    <span className="tip-kbd">Ctrl+C</span>
                  </span>
                )}
              </span>
              <i className="dock-split-sep" aria-hidden="true" />
              <button
                ref={copyTriggerRef}
                type="button"
                disabled={!hasDoc || exporting}
                className={`dock-split-chev ${openMenu === "copy" ? "on" : ""}`}
                aria-label="More copy options"
                aria-expanded={openMenu === "copy"}
                aria-haspopup="menu"
                title="Copy path, file, or AI HD slices"
                onClick={() => setOpenMenu((prev) => (prev === "copy" ? null : "copy"))}
              >
                <Icon
                  name="chev"
                  size={11}
                  className={`chev-icon ${openMenu === "copy" ? "open" : ""}`}
                />
              </button>
            </div>

            {copyMount.mounted && (
              <div
                ref={copyMenuRef}
                className="dock-menu align-right copy-menu"
                data-state={copyMount.state}
                role="menu"
                aria-label="Copy options"
                onKeyDown={(e) => handleMenuKeyDown(e, () => closeAndReturnFocus("copy"))}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="dock-menu-item"
                  onClick={() => {
                    closeAndReturnFocus("copy");
                    onCopy();
                  }}
                >
                  <Icon name="copy" size={15} />
                  <span>Copy image</span>
                  <kbd className="kbd dock-menu-kbd" aria-hidden="true">
                    Ctrl+C
                  </kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="dock-menu-item"
                  onClick={() => {
                    closeAndReturnFocus("copy");
                    onQuickCopy("png", "path");
                  }}
                >
                  <Icon name="path" size={15} />
                  <span>Copy PNG path</span>
                  <kbd className="kbd dock-menu-kbd" aria-hidden="true">
                    Ctrl+Shift+C
                  </kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="dock-menu-item"
                  onClick={() => {
                    closeAndReturnFocus("copy");
                    onQuickCopy("png", "file");
                  }}
                >
                  <Icon name="file" size={15} />
                  <span>Copy PNG as file</span>
                </button>
                <div className="recent-menu-sep" />
                <div className="dock-menu-section">AI &amp; tall captures</div>
                <button
                  type="button"
                  role="menuitem"
                  className="dock-menu-item"
                  onClick={() => {
                    closeAndReturnFocus("copy");
                    onQuickCopy("pdf_paginated", "path");
                  }}
                >
                  <Icon name="pdf" size={15} />
                  <span>Copy Paginated PDF path</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="dock-menu-item"
                  onClick={() => {
                    closeAndReturnFocus("copy");
                    onCopyAiSlices("paths");
                  }}
                >
                  <Icon name="slices" size={15} />
                  <span>Copy HD slices (paths)</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="dock-menu-item"
                  onClick={() => {
                    closeAndReturnFocus("copy");
                    onCopyAiSlices("files");
                  }}
                >
                  <Icon name="slices" size={15} />
                  <span>Copy HD slices (files)</span>
                </button>
              </div>
            )}
          </div>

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
            {exporting ? (
              <span className="btn-spinner" aria-hidden="true" />
            ) : (
              <Icon name="save" size={16} />
            )}
            <span className="dock-action-label">Save</span>
          </button>

          <button
            type="button"
            disabled={!hasDoc || exporting}
            className="dock-btn"
            title="Save stitched image and raw frames (Ctrl+Shift+S)"
            onClick={() => {
              setOpenMenu(null);
              onSaveAll();
            }}
          >
            <Icon name="saveall" size={16} />
            <span className="dock-action-label">Save All</span>
          </button>

          <div className="relative inline-flex">
            <button
              ref={pdfTriggerRef}
              type="button"
              disabled={!hasDoc || exporting}
              className="dock-btn"
              title="Export PDF (Ctrl+E)"
              aria-expanded={openMenu === "pdf"}
              aria-haspopup="menu"
              onClick={() => setOpenMenu((prev) => (prev === "pdf" ? null : "pdf"))}
            >
              <Icon name="pdf" size={16} />
              <span className="dock-action-label">Export PDF</span>
              <Icon
                name="chev"
                size={11}
                className={`chev-icon ${openMenu === "pdf" ? "open" : ""}`}
              />
            </button>
            {pdfMount.mounted && (
              <div
                ref={pdfMenuRef}
                className="dock-menu align-right"
                data-state={pdfMount.state}
                role="menu"
                aria-label="PDF export mode"
                onKeyDown={(e) => handleMenuKeyDown(e, () => closeAndReturnFocus("pdf"))}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="dock-menu-item"
                  onClick={() => {
                    closeAndReturnFocus("pdf");
                    onExportPdf("continuous");
                  }}
                >
                  <Icon name="pdf" size={15} />
                  <span>Continuous PDF</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="dock-menu-item"
                  onClick={() => {
                    closeAndReturnFocus("pdf");
                    onExportPdf("paginated");
                  }}
                >
                  <Icon name="pdf" size={15} />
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
