import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  buildBlurTile,
  clampZoom,
  drawAnnotationOnContext,
  findHitAnnotation,
  getAnnotationBounds,
  MAX_CANVAS_SIDE,
  newAnnotationId,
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
  docKey?: number;
  baseImage: HTMLImageElement;
  tool: ToolId;
  color: string;
  size: number;
  shape: ShapeKind;
  zoom: number;
  showSeams: boolean;
  selectedId: string | null;
  pendingCrop: CropRect | null;
  spacePanning: boolean;
  onSelectId: (id: string | null) => void;
  onPendingCropChange: (crop: CropRect | null) => void;
  onApplyCrop: (crop: CropRect) => void;
  onOcrRegion?: (region: CropRect) => void;
  onAddAnnotation: (ann: AnnotationItem) => void;
  onRemoveAnnotationsBatch: (ids: string[], before: DocumentSnapshot) => void;
  onCommitTranslate: (id: string, dx: number, dy: number, before: DocumentSnapshot) => void;
  onZoomChange: (nextZoom: number) => void;
  stageRef: React.RefObject<HTMLDivElement | null>;
}

function clampToRect(pt: { x: number; y: number }, r: CropRect): { x: number; y: number } {
  return {
    x: Math.max(r.x, Math.min(r.x + r.w, pt.x)),
    y: Math.max(r.y, Math.min(r.y + r.h, pt.y)),
  };
}

function isPointInRect(pt: { x: number; y: number }, r: CropRect): boolean {
  const x0 = Math.min(r.x, r.x + r.w);
  const y0 = Math.min(r.y, r.y + r.h);
  const x1 = Math.max(r.x, r.x + r.w);
  const y1 = Math.max(r.y, r.y + r.h);
  return pt.x >= x0 && pt.x <= x1 && pt.y >= y0 && pt.y <= y1;
}

function offsetAnnotation(ann: AnnotationItem, dx: number, dy: number): AnnotationItem {
  if (ann.type === "stroke") {
    return { ...ann, points: ann.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
  }
  if (ann.type === "shape") {
    return { ...ann, x1: ann.x1 + dx, y1: ann.y1 + dy, x2: ann.x2 + dx, y2: ann.y2 + dy };
  }
  return { ...ann, x: ann.x + dx, y: ann.y + dy };
}

export function CanvasStage({
  doc,
  docKey = 0,
  baseImage,
  tool,
  color,
  size,
  shape,
  zoom,
  showSeams,
  selectedId,
  pendingCrop,
  spacePanning,
  onSelectId,
  onPendingCropChange,
  onApplyCrop,
  onOcrRegion,
  onAddAnnotation,
  onRemoveAnnotationsBatch,
  onCommitTranslate,
  onZoomChange,
  stageRef,
}: CanvasStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const blurCacheRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const [dpr, setDpr] = useState<number>(() =>
    typeof window !== "undefined" ? Math.min(3, window.devicePixelRatio || 1) : 1,
  );
  const [draftAnn, setDraftAnn] = useState<AnnotationItem | null>(null);
  const [draftOcr, setDraftOcr] = useState<CropRect | null>(null);
  const [dragOffset, setDragOffset] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const [erasingIds, setErasingIds] = useState<Set<string>>(() => new Set());
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const [hoverMove, setHoverMove] = useState<boolean>(false);
  const [textInput, setTextInput] = useState<{
    docX: number;
    docY: number;
    value: string;
  } | null>(null);

  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
  const beforeSnapRef = useRef<DocumentSnapshot | null>(null);
  const erasingIdsRef = useRef<Set<string>>(new Set());
  const committedTextRef = useRef<boolean>(false);
  const panningRef = useRef<{ active: boolean; lastX: number; lastY: number }>({
    active: false,
    lastX: 0,
    lastY: 0,
  });
  const wheelAnchorRef = useRef<{
    docX: number;
    docY: number;
    prevZoom: number;
    nextZoom: number;
  } | null>(null);

  const activeRect = useMemo(
    () => doc.cropRect ?? { x: 0, y: 0, w: doc.width, h: doc.height },
    [doc.cropRect, doc.width, doc.height],
  );
  const displayW = Math.max(1, Math.round(activeRect.w * zoom));
  const displayH = Math.max(1, Math.round(activeRect.h * zoom));

  const effectiveDpr = useMemo(() => {
    const maxDprW = MAX_CANVAS_SIDE / Math.max(1, displayW);
    const maxDprH = MAX_CANVAS_SIDE / Math.max(1, displayH);
    return Math.max(1, Math.min(dpr, maxDprW, maxDprH));
  }, [dpr, displayW, displayH]);

  const backingW = Math.max(1, Math.round(displayW * effectiveDpr));
  const backingH = Math.max(1, Math.round(displayH * effectiveDpr));

  // Clear blur cache when base image changes.
  useEffect(() => {
    blurCacheRef.current.clear();
  }, [baseImage]);

  // Track monitor DPR changes.
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(`(resolution: ${dpr}dppx)`);
    const onChange = () => setDpr(Math.min(3, window.devicePixelRatio || 1));
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, [dpr]);

  // Apply cursor-anchored scroll adjustment right after zoom commit.
  useLayoutEffect(() => {
    const anchor = wheelAnchorRef.current;
    const stage = stageRef.current;
    if (!anchor || !stage) return;
    if (Math.abs(zoom - anchor.nextZoom) < 0.001) {
      stage.scrollLeft += anchor.docX * (anchor.nextZoom - anchor.prevZoom);
      stage.scrollTop += anchor.docY * (anchor.nextZoom - anchor.prevZoom);
      wheelAnchorRef.current = null;
    }
  }, [zoom, stageRef]);

  // Non-passive wheel listener for smooth cursor-anchored Ctrl+wheel zoom.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0015);
      const next = Math.round(clampZoom(zoom * factor, activeRect.w, activeRect.h) * 1000) / 1000;
      if (Math.abs(next - zoom) < 0.001) return;
      const canvasRect = canvasRef.current?.getBoundingClientRect();
      if (canvasRect) {
        wheelAnchorRef.current = {
          docX: (e.clientX - canvasRect.left) / zoom,
          docY: (e.clientY - canvasRect.top) / zoom,
          prevZoom: zoom,
          nextZoom: next,
        };
      }
      onZoomChange(next);
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [stageRef, zoom, activeRect.w, activeRect.h, onZoomChange]);

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const scaleX = backingW / displayW;
    const scaleY = backingH / displayH;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, backingW, backingH);

    ctx.save();
    ctx.setTransform(scaleX * zoom, 0, 0, scaleY * zoom, -activeRect.x * scaleX * zoom, -activeRect.y * scaleY * zoom);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = zoom < 1 ? "high" : "medium";

    ctx.drawImage(
      baseImage,
      activeRect.x,
      activeRect.y,
      activeRect.w,
      activeRect.h,
      activeRect.x,
      activeRect.y,
      activeRect.w,
      activeRect.h,
    );

    const cache = blurCacheRef.current;
    for (const rawAnn of doc.annotations) {
      if (erasingIds.has(rawAnn.id)) continue;
      const ann =
        dragOffset && dragOffset.id === rawAnn.id
          ? offsetAnnotation(rawAnn, dragOffset.dx, dragOffset.dy)
          : rawAnn;

      if (ann.type === "blur") {
        const key = `${ann.id}:${Math.round(ann.x)},${Math.round(ann.y)},${Math.round(ann.w)},${Math.round(ann.h)},${ann.blockSize}`;
        let tile = cache.get(key);
        if (!tile) {
          const built = buildBlurTile(baseImage, ann, doc.width, doc.height);
          if (built) {
            tile = built.canvas;
            cache.set(key, tile);
          }
        }
        if (tile) {
          const bx = Math.max(0, Math.round(Math.min(ann.x, ann.x + ann.w)));
          const by = Math.max(0, Math.round(Math.min(ann.y, ann.y + ann.h)));
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(tile, bx, by, tile.width, tile.height);
          ctx.restore();
        }
      } else {
        drawAnnotationOnContext(ctx, ann, baseImage);
      }
    }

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
        drawAnnotationOnContext(ctx, draftAnn, baseImage);
      }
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

    if (tool === "ocr" && draftOcr) {
      const ox = Math.max(activeRect.x, Math.min(draftOcr.x, draftOcr.x + draftOcr.w));
      const oy = Math.max(activeRect.y, Math.min(draftOcr.y, draftOcr.y + draftOcr.h));
      const ow = Math.min(activeRect.x + activeRect.w - ox, Math.abs(draftOcr.w));
      const oh = Math.min(activeRect.y + activeRect.h - oy, Math.abs(draftOcr.h));

      ctx.save();
      ctx.fillStyle = "rgba(201, 243, 29, 0.12)";
      ctx.fillRect(ox, oy, ow, oh);
      ctx.strokeStyle = "#C9F31D";
      ctx.lineWidth = 2 / zoom;
      ctx.setLineDash([6 / zoom, 4 / zoom]);
      ctx.strokeRect(ox, oy, ow, oh);
      ctx.restore();
    }

    ctx.restore();

    // Screen-space overlays (selection outline + handles, seam lines + crisp 11px labels)
    ctx.save();
    ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);

    if (selectedId && !erasingIds.has(selectedId)) {
      const selRaw = doc.annotations.find((a) => a.id === selectedId);
      if (selRaw) {
        const sel =
          dragOffset && dragOffset.id === selRaw.id
            ? offsetAnnotation(selRaw, dragOffset.dx, dragOffset.dy)
            : selRaw;
        const b = getAnnotationBounds(sel);
        const sx = (b.x - activeRect.x) * zoom;
        const sy = (b.y - activeRect.y) * zoom;
        const sw = b.w * zoom;
        const sh = b.h * zoom;
        ctx.save();
        ctx.strokeStyle = "#C9F31D";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(sx, sy, sw, sh);
        ctx.fillStyle = "#C9F31D";
        const hs = 6;
        const corners = [
          [sx - hs / 2, sy - hs / 2],
          [sx + sw - hs / 2, sy - hs / 2],
          [sx - hs / 2, sy + sh - hs / 2],
          [sx + sw - hs / 2, sy + sh - hs / 2],
        ];
        for (const [cx, cy] of corners) {
          ctx.fillRect(cx, cy, hs, hs);
        }
        ctx.restore();
      }
    }

    if (showSeams && doc.seamYs.length > 0) {
      const gapMap = new Map(doc.gaps.map((g) => [g.y_position, g]));
      doc.seamYs.forEach((sy, idx) => {
        if (sy < activeRect.y || sy > activeRect.y + activeRect.h) return;
        const screenY = (sy - activeRect.y) * zoom;
        const isGap = gapMap.has(sy);
        ctx.save();
        ctx.strokeStyle = isGap ? "#FF6B5B" : "#1AA3E8";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([7, 5]);
        ctx.beginPath();
        ctx.moveTo(0, screenY);
        ctx.lineTo(displayW, screenY);
        ctx.stroke();

        const label = isGap ? `Gap ${idx + 1} · low overlap` : `Seam ${idx + 1} · matched`;
        ctx.font = '500 11px "JetBrains Mono", Consolas, monospace';
        const tw = ctx.measureText(label).width + 14;
        const th = 20;
        const bx = 10;
        const by = Math.max(4, screenY - th - 4);
        ctx.fillStyle = isGap ? "#B3261E" : "#0B0B0B";
        ctx.fillRect(bx, by, tw, th);
        ctx.fillStyle = isGap ? "#FFFFFF" : "#C9F31D";
        ctx.textBaseline = "middle";
        ctx.fillText(label, bx + 7, by + th / 2);
        ctx.restore();
      });
    }

    if (tool === "ocr" && draftOcr && draftOcr.w >= 4 && draftOcr.h >= 4) {
      const sx = (draftOcr.x - activeRect.x) * zoom;
      const sy = (draftOcr.y - activeRect.y) * zoom;
      const pill = `OCR ${Math.round(draftOcr.w)}x${Math.round(draftOcr.h)} px`;
      ctx.save();
      ctx.font = '500 11px "JetBrains Mono", Consolas, monospace';
      const tw = ctx.measureText(pill).width + 12;
      const th = 20;
      const bx = Math.max(4, Math.min(displayW - tw - 4, sx));
      const by = sy > 26 ? sy - 24 : sy + 4;
      ctx.fillStyle = "#0B0B0B";
      ctx.fillRect(bx, by, tw, th);
      ctx.fillStyle = "#C9F31D";
      ctx.textBaseline = "middle";
      ctx.fillText(pill, bx + 6, by + th / 2);
      ctx.restore();
    }

    ctx.restore();
  }, [
    activeRect,
    backingH,
    backingW,
    baseImage,
    displayH,
    displayW,
    doc,
    draftAnn,
    draftOcr,
    dragOffset,
    erasingIds,
    pendingCrop,
    selectedId,
    showSeams,
    tool,
    zoom,
  ]);

  useLayoutEffect(() => {
    paint();
  }, [paint]);

  const toDocCoords = (clientX: number, clientY: number): { x: number; y: number } => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left) / zoom + activeRect.x,
      y: (clientY - rect.top) / zoom + activeRect.y,
    };
  };

  const commitText = () => {
    if (!textInput || committedTextRef.current) return;
    committedTextRef.current = true;
    const trimmed = textInput.value.trim();
    if (trimmed) {
      onAddAnnotation({
        id: newAnnotationId(),
        type: "text",
        x: textInput.docX,
        y: textInput.docY,
        text: trimmed,
        color,
        fontSize: Math.max(12, size),
      });
    }
    setTextInput(null);
  };

  const finishGesture = (clientX: number, clientY: number) => {
    if (panningRef.current.active) {
      panningRef.current.active = false;
      setIsPanning(false);
    }

    if (tool === "select" && beforeSnapRef.current && dragOriginRef.current && dragOffset) {
      const dist = Math.hypot(dragOffset.dx, dragOffset.dy);
      if (dist > 1.5 / zoom) {
        onCommitTranslate(dragOffset.id, dragOffset.dx, dragOffset.dy, beforeSnapRef.current);
      }
      setDragOffset(null);
      beforeSnapRef.current = null;
    }

    if (tool === "eraser" && beforeSnapRef.current) {
      if (erasingIdsRef.current.size > 0) {
        onRemoveAnnotationsBatch(Array.from(erasingIdsRef.current), beforeSnapRef.current);
      }
      erasingIdsRef.current = new Set();
      setErasingIds(new Set());
      beforeSnapRef.current = null;
    }

    if (draftAnn) {
      const threshBlur = 6 / zoom;
      const threshShape = 4 / zoom;
      let valid = true;
      if (draftAnn.type === "blur") {
        valid = draftAnn.w >= threshBlur && draftAnn.h >= threshBlur;
      } else if (draftAnn.type === "shape") {
        const dx = Math.abs(draftAnn.x2 - draftAnn.x1);
        const dy = Math.abs(draftAnn.y2 - draftAnn.y1);
        valid =
          draftAnn.kind === "Line" || draftAnn.kind === "Arrow"
            ? Math.hypot(dx, dy) >= threshShape
            : dx >= threshShape && dy >= threshShape;
      }
      if (valid) {
        onAddAnnotation(draftAnn);
      }
      setDraftAnn(null);
    }

    if (draftOcr) {
      const thresh = Math.max(6, 8 / zoom);
      if (draftOcr.w >= thresh && draftOcr.h >= thresh) {
        onOcrRegion?.(draftOcr);
      }
      setDraftOcr(null);
    }

    // Consume clientX/clientY to satisfy lint if unused in branches above.
    void clientX;
    void clientY;
    dragOriginRef.current = null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 1 || (e.button === 0 && (tool === "pan" || spacePanning))) {
      e.currentTarget.setPointerCapture(e.pointerId);
      panningRef.current = { active: true, lastX: e.clientX, lastY: e.clientY };
      setIsPanning(true);
      return;
    }
    if (e.button !== 0) return;

    if (textInput) {
      commitText();
      return;
    }

    const rawPt = toDocCoords(e.clientX, e.clientY);
    const pt = clampToRect(rawPt, activeRect);

    if (tool === "crop") {
      if (e.detail >= 2) return;
      if (pendingCrop && isPointInRect(pt, pendingCrop)) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      dragOriginRef.current = pt;
      onPendingCropChange({ x: pt.x, y: pt.y, w: 1, h: 1 });
      return;
    }

    if (tool === "ocr") {
      e.currentTarget.setPointerCapture(e.pointerId);
      dragOriginRef.current = pt;
      setDraftOcr({ x: pt.x, y: pt.y, w: 1, h: 1 });
      return;
    }

    if (tool === "text") {
      e.preventDefault();
      committedTextRef.current = false;
      setTextInput({
        docX: pt.x,
        docY: pt.y,
        value: "",
      });
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    dragOriginRef.current = pt;

    if (tool === "select") {
      const hit = findHitAnnotation(doc, rawPt.x, rawPt.y);
      onSelectId(hit ? hit.id : null);
      if (hit) {
        beforeSnapRef.current = takeSnapshot(doc);
        setDragOffset({ id: hit.id, dx: 0, dy: 0 });
      }
      return;
    }

    if (tool === "eraser") {
      beforeSnapRef.current = takeSnapshot(doc);
      erasingIdsRef.current = new Set();
      const hit = findHitAnnotation(doc, rawPt.x, rawPt.y);
      if (hit) {
        erasingIdsRef.current.add(hit.id);
        setErasingIds(new Set(erasingIdsRef.current));
      }
      return;
    }

    if (tool === "pen" || tool === "highlight") {
      setDraftAnn({
        id: newAnnotationId(),
        type: "stroke",
        kind: tool,
        points: [rawPt],
        color,
        width: size,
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
        blockSize: Math.max(12, size),
      });
      return;
    }

    if (tool === "shapes") {
      setDraftAnn({
        id: newAnnotationId(),
        type: "shape",
        kind: shape,
        x1: rawPt.x,
        y1: rawPt.y,
        x2: rawPt.x,
        y2: rawPt.y,
        color,
        width: size,
      });
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const activeGesture =
      panningRef.current.active ||
      dragOriginRef.current !== null ||
      draftAnn !== null ||
      draftOcr !== null ||
      beforeSnapRef.current !== null;

    if (activeGesture && e.buttons === 0) {
      finishGesture(e.clientX, e.clientY);
      return;
    }

    if (panningRef.current.active && stageRef.current) {
      const dx = e.clientX - panningRef.current.lastX;
      const dy = e.clientY - panningRef.current.lastY;
      panningRef.current.lastX = e.clientX;
      panningRef.current.lastY = e.clientY;
      stageRef.current.scrollLeft -= dx;
      stageRef.current.scrollTop -= dy;
      return;
    }

    const rawPt = toDocCoords(e.clientX, e.clientY);

    if (!dragOriginRef.current) {
      if (tool === "select" && !spacePanning) {
        const hit = findHitAnnotation(doc, rawPt.x, rawPt.y);
        setHoverMove(Boolean(hit));
      } else if (hoverMove) {
        setHoverMove(false);
      }
      return;
    }

    const origin = dragOriginRef.current;
    const clamped = clampToRect(rawPt, activeRect);

    if (tool === "select" && dragOffset) {
      setDragOffset({
        id: dragOffset.id,
        dx: rawPt.x - origin.x,
        dy: rawPt.y - origin.y,
      });
      return;
    }

    if (tool === "eraser") {
      const hit = findHitAnnotation(doc, rawPt.x, rawPt.y);
      if (hit && !erasingIdsRef.current.has(hit.id)) {
        erasingIdsRef.current.add(hit.id);
        setErasingIds(new Set(erasingIdsRef.current));
      }
      return;
    }

    if (tool === "crop" && pendingCrop) {
      onPendingCropChange({
        x: Math.min(origin.x, clamped.x),
        y: Math.min(origin.y, clamped.y),
        w: Math.abs(clamped.x - origin.x),
        h: Math.abs(clamped.y - origin.y),
      });
      return;
    }

    if (tool === "ocr" && draftOcr) {
      setDraftOcr({
        x: Math.min(origin.x, clamped.x),
        y: Math.min(origin.y, clamped.y),
        w: Math.abs(clamped.x - origin.x),
        h: Math.abs(clamped.y - origin.y),
      });
      return;
    }

    if (draftAnn?.type === "stroke") {
      const nextPoints =
        tool === "highlight" && e.shiftKey
          ? [origin, { x: rawPt.x, y: origin.y }]
          : [...draftAnn.points, rawPt];
      setDraftAnn({ ...draftAnn, points: nextPoints });
      return;
    }

    if (draftAnn?.type === "blur") {
      setDraftAnn({
        ...draftAnn,
        x: Math.min(origin.x, clamped.x),
        y: Math.min(origin.y, clamped.y),
        w: Math.abs(clamped.x - origin.x),
        h: Math.abs(clamped.y - origin.y),
      });
      return;
    }

    if (draftAnn?.type === "shape") {
      setDraftAnn({ ...draftAnn, x2: rawPt.x, y2: rawPt.y });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    finishGesture(e.clientX, e.clientY);
  };

  const cursorStyle = isPanning
    ? "grabbing"
    : tool === "pan" || spacePanning
      ? "grab"
      : tool === "select"
        ? dragOffset || hoverMove
          ? "move"
          : "default"
        : tool === "text"
          ? "text"
          : "crosshair";

  return (
    <div ref={stageRef} className="stage-area">
      <div
        key={docKey}
        className="canvas-frame relative m-auto flex-none"
        style={{ width: displayW, height: displayH }}
      >
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={`${doc.filename}, ${activeRect.w} by ${activeRect.h} pixels`}
          width={backingW}
          height={backingH}
          style={{ width: displayW, height: displayH, display: "block", cursor: cursorStyle, touchAction: "none" }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onDoubleClick={() => {
            if (tool === "crop" && pendingCrop) {
              onApplyCrop(pendingCrop);
            }
          }}
        />
        {textInput && (
          <textarea
            aria-label="Text annotation"
            autoFocus
            rows={1}
            value={textInput.value}
            placeholder="Type note · Enter to place"
            onChange={(ev) => setTextInput({ ...textInput, value: ev.target.value })}
            onKeyDown={(ev) => {
              if (ev.key === "Enter" && !ev.shiftKey) {
                ev.preventDefault();
                commitText();
              } else if (ev.key === "Escape") {
                ev.preventDefault();
                committedTextRef.current = true;
                setTextInput(null);
              }
            }}
            onBlur={commitText}
            style={{
              position: "absolute",
              left: (textInput.docX - activeRect.x) * zoom,
              top: (textInput.docY - activeRect.y) * zoom,
              minWidth: Math.max(120, 180 * zoom),
              background: "transparent",
              color,
              border: "1px dashed var(--acc)",
              borderRadius: 4,
              padding: `${4 * zoom}px ${6 * zoom}px`,
              fontWeight: 600,
              fontFamily: '"Segoe UI", Inter, sans-serif',
              fontSize: Math.max(12, size) * zoom,
              lineHeight: 1.3,
              outline: "none",
              resize: "none",
              overflow: "hidden",
            }}
          />
        )}
      </div>
    </div>
  );
}
