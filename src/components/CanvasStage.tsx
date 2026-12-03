import { useCallback, useEffect, useRef, useState } from "react";
import {
  drawAnnotationOnContext,
  findHitAnnotation,
  getActiveRect,
  getAnnotationBounds,
  newAnnotationId,
  renderFullAnnotatedCanvas,
  takeSnapshot,
} from "../lib/documentModel";
import type {
  AnnotationItem,
  CropRect,
  DocumentSnapshot,
  DocumentState,
  ShapeKind,
  ToolId,
} from "../types/studio";

interface CanvasStageProps {
  doc: DocumentState;
  baseImage: HTMLImageElement;
  tool: ToolId;
  color: string;
  size: number;
  shape: ShapeKind;
  zoom: number;
  showSeams: boolean;
  selectedId: string | null;
  pendingCrop: CropRect | null;
  onSelectId: (id: string | null) => void;
  onPendingCropChange: (crop: CropRect | null) => void;
  onApplyCrop: (crop: CropRect) => void;
  onAddAnnotation: (ann: AnnotationItem) => void;
  onRemoveAnnotation: (id: string) => void;
  onTranslateAnnotation: (id: string, dx: number, dy: number) => void;
  onCommitDragSnapshot: (before: DocumentSnapshot) => void;
  onZoomChange: (nextZoom: number) => void;
  stageRef: React.RefObject<HTMLDivElement | null>;
}

export function CanvasStage({
  doc,
  baseImage,
  tool,
  color,
  size,
  shape,
  zoom,
  showSeams,
  selectedId,
  pendingCrop,
  onSelectId,
  onPendingCropChange,
  onApplyCrop,
  onAddAnnotation,
  onRemoveAnnotation,
  onTranslateAnnotation,
  onCommitDragSnapshot,
  onZoomChange,
  stageRef,
}: CanvasStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fullAnnotatedRef = useRef<HTMLCanvasElement | null>(null);
  const [draftAnn, setDraftAnn] = useState<AnnotationItem | null>(null);
  const [textInput, setTextInput] = useState<{
    screenX: number;
    screenY: number;
    docX: number;
    docY: number;
    value: string;
  } | null>(null);

  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
  const dragLastRef = useRef<{ x: number; y: number } | null>(null);
  const beforeSnapRef = useRef<DocumentSnapshot | null>(null);
  const panningRef = useRef<{ active: boolean; lastX: number; lastY: number }>({
    active: false,
    lastX: 0,
    lastY: 0,
  });

  const activeRect = getActiveRect(doc);
  const displayW = Math.max(1, Math.round(activeRect.w * zoom));
  const displayH = Math.max(1, Math.round(activeRect.h * zoom));

  useEffect(() => {
    fullAnnotatedRef.current = renderFullAnnotatedCanvas(baseImage, doc);
  }, [baseImage, doc]);

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    const full = fullAnnotatedRef.current;
    if (!canvas || !full) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.scale(zoom, zoom);
    ctx.translate(-activeRect.x, -activeRect.y);

    ctx.drawImage(
      full,
      activeRect.x,
      activeRect.y,
      activeRect.w,
      activeRect.h,
      activeRect.x,
      activeRect.y,
      activeRect.w,
      activeRect.h,
    );

    if (draftAnn) {
      if (draftAnn.type === "blur") {
        ctx.save();
        ctx.strokeStyle = "#C9F31D";
        ctx.lineWidth = 2 / zoom;
        ctx.setLineDash([6 / zoom, 4 / zoom]);
        ctx.fillStyle = "rgba(201, 243, 29, 0.14)";
        ctx.fillRect(draftAnn.x, draftAnn.y, draftAnn.w, draftAnn.h);
        ctx.strokeRect(draftAnn.x, draftAnn.y, draftAnn.w, draftAnn.h);
        ctx.restore();
      } else {
        drawAnnotationOnContext(ctx, draftAnn);
      }
    }

    if (selectedId) {
      const sel = doc.annotations.find((a) => a.id === selectedId);
      if (sel) {
        const b = getAnnotationBounds(sel);
        ctx.save();
        ctx.strokeStyle = "#1AA3E8";
        ctx.lineWidth = 2 / zoom;
        ctx.setLineDash([5 / zoom, 4 / zoom]);
        ctx.strokeRect(b.x, b.y, b.w, b.h);
        ctx.restore();
      }
    }

    if (showSeams && doc.seamYs.length > 0) {
      const gapMap = new Map(doc.gaps.map((g) => [g.y_position, g]));
      doc.seamYs.forEach((sy, idx) => {
        const isGap = gapMap.has(sy);
        ctx.save();
        ctx.strokeStyle = isGap ? "#FF6B5B" : "#1AA3E8";
        ctx.lineWidth = 2 / zoom;
        ctx.setLineDash([8 / zoom, 6 / zoom]);
        ctx.beginPath();
        ctx.moveTo(activeRect.x, sy);
        ctx.lineTo(activeRect.x + activeRect.w, sy);
        ctx.stroke();

        const label = isGap ? `Gap ${idx + 1} · low overlap` : `Seam ${idx + 1} · matched`;
        const fontSize = Math.max(10, Math.round(12 / zoom));
        ctx.font = `500 ${fontSize}px "JetBrains Mono", Consolas, monospace`;
        const tw = ctx.measureText(label).width + 14 / zoom;
        const th = 22 / zoom;
        const bx = activeRect.x + 12 / zoom;
        const by = sy - th - 4 / zoom;
        ctx.fillStyle = isGap ? "#B3261E" : "#0B0B0B";
        ctx.fillRect(bx, by, tw, th);
        ctx.fillStyle = isGap ? "#FFFFFF" : "#C9F31D";
        ctx.textBaseline = "middle";
        ctx.fillText(label, bx + 7 / zoom, by + th / 2);
        ctx.restore();
      });
    }

    if (tool === "crop" && pendingCrop) {
      const cx = Math.max(activeRect.x, Math.min(pendingCrop.x, pendingCrop.x + pendingCrop.w));
      const cy = Math.max(activeRect.y, Math.min(pendingCrop.y, pendingCrop.y + pendingCrop.h));
      const cw = Math.min(activeRect.x + activeRect.w - cx, Math.abs(pendingCrop.w));
      const ch = Math.min(activeRect.y + activeRect.h - cy, Math.abs(pendingCrop.h));

      ctx.save();
      ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
      ctx.fillRect(activeRect.x, activeRect.y, activeRect.w, cy - activeRect.y);
      ctx.fillRect(activeRect.x, cy + ch, activeRect.w, activeRect.y + activeRect.h - (cy + ch));
      ctx.fillRect(activeRect.x, cy, cx - activeRect.x, ch);
      ctx.fillRect(cx + cw, cy, activeRect.x + activeRect.w - (cx + cw), ch);
      ctx.strokeStyle = "#C9F31D";
      ctx.lineWidth = 2 / zoom;
      ctx.strokeRect(cx, cy, cw, ch);
      ctx.restore();
    }

    ctx.restore();
  }, [activeRect, doc, draftAnn, pendingCrop, selectedId, showSeams, tool, zoom]);

  useEffect(() => {
    paint();
  }, [paint]);

  const toDocCoords = (e: React.MouseEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (e.clientX - rect.left) / zoom + activeRect.x,
      y: (e.clientY - rect.top) / zoom + activeRect.y,
    };
  };

  const commitText = () => {
    if (!textInput) return;
    const trimmed = textInput.value.trim();
    if (trimmed) {
      onAddAnnotation({
        id: newAnnotationId(),
        type: "text",
        x: textInput.docX,
        y: textInput.docY,
        text: trimmed,
        color,
        fontSize: Math.max(12, size + 10),
      });
    }
    setTextInput(null);
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button === 1 || (e.button === 0 && tool === "pan")) {
      panningRef.current = { active: true, lastX: e.clientX, lastY: e.clientY };
      return;
    }
    if (e.button !== 0) return;

    if (textInput) {
      commitText();
    }

    const pt = toDocCoords(e);
    dragOriginRef.current = pt;
    dragLastRef.current = pt;

    if (tool === "text") {
      e.preventDefault();
      const rect = canvasRef.current?.getBoundingClientRect();
      setTextInput({
        screenX: rect ? e.clientX - rect.left : 20,
        screenY: rect ? e.clientY - rect.top : 20,
        docX: pt.x,
        docY: pt.y,
        value: "",
      });
      return;
    }

    if (tool === "select") {
      const hit = findHitAnnotation(doc, pt.x, pt.y);
      onSelectId(hit ? hit.id : null);
      if (hit) {
        beforeSnapRef.current = takeSnapshot(doc);
      }
      return;
    }

    if (tool === "eraser") {
      const hit = findHitAnnotation(doc, pt.x, pt.y);
      if (hit) onRemoveAnnotation(hit.id);
      return;
    }

    if (tool === "crop") {
      onPendingCropChange({ x: pt.x, y: pt.y, w: 1, h: 1 });
      return;
    }

    if (tool === "pen" || tool === "highlight") {
      const width = tool === "highlight" ? Math.max(16, size * 4.5) : size;
      setDraftAnn({
        id: newAnnotationId(),
        type: "stroke",
        kind: tool,
        points: [pt],
        color,
        width,
      });
      return;
    }

    if (tool === "blur") {
      setDraftAnn({
        id: newAnnotationId(),
        type: "blur",
        x: pt.x,
        y: pt.y,
        w: 1,
        h: 1,
        blockSize: Math.max(6, size * 2),
      });
      return;
    }

    if (tool === "shapes") {
      setDraftAnn({
        id: newAnnotationId(),
        type: "shape",
        kind: shape,
        x1: pt.x,
        y1: pt.y,
        x2: pt.x,
        y2: pt.y,
        color,
        width: size,
      });
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (panningRef.current.active && stageRef.current) {
      const dx = e.clientX - panningRef.current.lastX;
      const dy = e.clientY - panningRef.current.lastY;
      panningRef.current.lastX = e.clientX;
      panningRef.current.lastY = e.clientY;
      stageRef.current.scrollLeft -= dx;
      stageRef.current.scrollTop -= dy;
      return;
    }

    const origin = dragOriginRef.current;
    if (!origin) return;
    const pt = toDocCoords(e);

    if (tool === "select" && selectedId && dragLastRef.current) {
      const dx = pt.x - dragLastRef.current.x;
      const dy = pt.y - dragLastRef.current.y;
      dragLastRef.current = pt;
      onTranslateAnnotation(selectedId, dx, dy);
      return;
    }

    if (tool === "eraser") {
      const hit = findHitAnnotation(doc, pt.x, pt.y);
      if (hit) onRemoveAnnotation(hit.id);
      return;
    }

    if (tool === "crop" && pendingCrop) {
      onPendingCropChange({
        x: Math.min(origin.x, pt.x),
        y: Math.min(origin.y, pt.y),
        w: Math.abs(pt.x - origin.x),
        h: Math.abs(pt.y - origin.y),
      });
      return;
    }

    if (draftAnn?.type === "stroke") {
      const nextPoints =
        tool === "highlight" && e.shiftKey
          ? [origin, { x: pt.x, y: origin.y }]
          : [...draftAnn.points, pt];
      setDraftAnn({ ...draftAnn, points: nextPoints });
      return;
    }

    if (draftAnn?.type === "blur") {
      setDraftAnn({
        ...draftAnn,
        x: Math.min(origin.x, pt.x),
        y: Math.min(origin.y, pt.y),
        w: Math.abs(pt.x - origin.x),
        h: Math.abs(pt.y - origin.y),
      });
      return;
    }

    if (draftAnn?.type === "shape") {
      setDraftAnn({ ...draftAnn, x2: pt.x, y2: pt.y });
    }
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (panningRef.current.active) {
      panningRef.current.active = false;
      return;
    }

    if (tool === "select" && beforeSnapRef.current && dragOriginRef.current) {
      const end = toDocCoords(e);
      if (Math.hypot(end.x - dragOriginRef.current.x, end.y - dragOriginRef.current.y) > 1.5) {
        onCommitDragSnapshot(beforeSnapRef.current);
      }
      beforeSnapRef.current = null;
    }

    if (draftAnn) {
      let valid = true;
      if (draftAnn.type === "blur") {
        valid = draftAnn.w >= 6 && draftAnn.h >= 6;
      } else if (draftAnn.type === "shape") {
        valid = Math.abs(draftAnn.x2 - draftAnn.x1) >= 4 || Math.abs(draftAnn.y2 - draftAnn.y1) >= 4;
      }
      if (valid) {
        onAddAnnotation(draftAnn);
      }
      setDraftAnn(null);
    }

    dragOriginRef.current = null;
    dragLastRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey) {
      e.preventDefault();
      onZoomChange(zoom + (e.deltaY < 0 ? 0.1 : -0.1));
    }
  };

  const cursorStyle =
    tool === "pan"
      ? "grab"
      : tool === "select"
        ? "default"
        : tool === "text"
          ? "text"
          : "crosshair";

  return (
    <div
      ref={stageRef}
      className="stage-area"
      onWheel={handleWheel}
    >
      <div
        className="relative m-auto flex-none"
        style={{
          width: displayW,
          height: displayH,
          boxShadow: "0 0 0 1px var(--bd)",
          background: "#FFFFFF",
        }}
      >
        <canvas
          ref={canvasRef}
          width={displayW}
          height={displayH}
          style={{ width: displayW, height: displayH, display: "block", cursor: cursorStyle }}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onDoubleClick={() => {
            if (tool === "crop" && pendingCrop) {
              onApplyCrop(pendingCrop);
            }
          }}
        />
        {textInput && (
          <input
            type="text"
            autoFocus
            value={textInput.value}
            placeholder="Type note and press Enter"
            onChange={(ev) => setTextInput({ ...textInput, value: ev.target.value })}
            onKeyDown={(ev) => {
              if (ev.key === "Enter") {
                ev.preventDefault();
                commitText();
              } else if (ev.key === "Escape") {
                ev.preventDefault();
                setTextInput(null);
              }
            }}
            onBlur={commitText}
            style={{
              position: "absolute",
              left: Math.max(4, Math.min(displayW - 210, textInput.screenX)),
              top: Math.max(4, Math.min(displayH - 34, textInput.screenY)),
              width: 204,
              background: "var(--surf)",
              color,
              border: "2px solid var(--acc)",
              borderRadius: 6,
              padding: "4px 8px",
              fontWeight: 600,
              fontSize: Math.max(12, size + 10),
            }}
          />
        )}
      </div>
    </div>
  );
}
