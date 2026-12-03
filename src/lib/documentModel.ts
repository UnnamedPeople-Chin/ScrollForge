import type {
  AnnotationItem,
  BlurAnnotation,
  CropRect,
  DocumentSnapshot,
  DocumentState,
  SeamGap,
  ShapeAnnotation,
  StrokeAnnotation,
  TextAnnotation,
} from "../types/studio";

export function newAnnotationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().slice(0, 10);
  }
  return Math.random().toString(36).slice(2, 12);
}

export function createDocument(params: {
  imageBase64: string;
  width: number;
  height: number;
  filename: string;
  usedFrames?: number;
  seamYs?: number[];
  gaps?: SeamGap[];
}): DocumentState {
  return {
    imageBase64: params.imageBase64,
    width: params.width,
    height: params.height,
    filename: params.filename,
    usedFrames: params.usedFrames ?? 1,
    seamYs: params.seamYs ?? [],
    gaps: params.gaps ?? [],
    annotations: [],
    cropRect: null,
    undoStack: [],
    redoStack: [],
  };
}

function cloneAnnotation(ann: AnnotationItem): AnnotationItem {
  if (ann.type === "stroke") {
    return { ...ann, points: ann.points.map((p) => ({ ...p })) };
  }
  return { ...ann };
}

export function takeSnapshot(doc: DocumentState): DocumentSnapshot {
  return {
    annotations: doc.annotations.map(cloneAnnotation),
    cropRect: doc.cropRect ? { ...doc.cropRect } : null,
  };
}

export function pushSnapshot(doc: DocumentState, snap?: DocumentSnapshot): DocumentState {
  return {
    ...doc,
    undoStack: [...doc.undoStack, snap ?? takeSnapshot(doc)],
    redoStack: [],
  };
}

export function addAnnotation(doc: DocumentState, ann: AnnotationItem): DocumentState {
  const withSnap = pushSnapshot(doc);
  return {
    ...withSnap,
    annotations: [...withSnap.annotations, cloneAnnotation(ann)],
  };
}

export function removeAnnotations(doc: DocumentState, ids: string[]): DocumentState {
  const idSet = new Set(ids);
  if (!doc.annotations.some((a) => idSet.has(a.id))) {
    return doc;
  }
  const withSnap = pushSnapshot(doc);
  return {
    ...withSnap,
    annotations: withSnap.annotations.filter((a) => !idSet.has(a.id)),
  };
}

export function translateAnnotation(
  doc: DocumentState,
  annId: string,
  dx: number,
  dy: number,
): DocumentState {
  let changed = false;
  const annotations = doc.annotations.map((ann) => {
    if (ann.id !== annId) return ann;
    changed = true;
    if (ann.type === "stroke") {
      return {
        ...ann,
        points: ann.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
      };
    }
    if (ann.type === "shape") {
      return {
        ...ann,
        x1: ann.x1 + dx,
        y1: ann.y1 + dy,
        x2: ann.x2 + dx,
        y2: ann.y2 + dy,
      };
    }
    return { ...ann, x: ann.x + dx, y: ann.y + dy };
  });
  return changed ? { ...doc, annotations } : doc;
}

export function applyCrop(doc: DocumentState, rect: CropRect): DocumentState {
  const base = getActiveRect(doc);
  const left = Math.max(base.x, Math.round(Math.min(rect.x, rect.x + rect.w)));
  const top = Math.max(base.y, Math.round(Math.min(rect.y, rect.y + rect.h)));
  const right = Math.min(base.x + base.w, Math.round(Math.max(rect.x, rect.x + rect.w)));
  const bottom = Math.min(base.y + base.h, Math.round(Math.max(rect.y, rect.y + rect.h)));
  const w = right - left;
  const h = bottom - top;
  if (w < 8 || h < 8) {
    throw new Error("Crop region must be at least 8x8 pixels");
  }
  const withSnap = pushSnapshot(doc);
  return {
    ...withSnap,
    cropRect: { x: left, y: top, w, h },
  };
}

export function undoDocument(doc: DocumentState): DocumentState {
  if (doc.undoStack.length === 0) return doc;
  const prev = doc.undoStack[doc.undoStack.length - 1];
  return {
    ...doc,
    annotations: prev.annotations.map(cloneAnnotation),
    cropRect: prev.cropRect ? { ...prev.cropRect } : null,
    undoStack: doc.undoStack.slice(0, -1),
    redoStack: [...doc.redoStack, takeSnapshot(doc)],
  };
}

export function redoDocument(doc: DocumentState): DocumentState {
  if (doc.redoStack.length === 0) return doc;
  const next = doc.redoStack[doc.redoStack.length - 1];
  return {
    ...doc,
    annotations: next.annotations.map(cloneAnnotation),
    cropRect: next.cropRect ? { ...next.cropRect } : null,
    undoStack: [...doc.undoStack, takeSnapshot(doc)],
    redoStack: doc.redoStack.slice(0, -1),
  };
}

export function getActiveRect(doc: DocumentState): CropRect {
  return doc.cropRect ?? { x: 0, y: 0, w: doc.width, h: doc.height };
}

export function getOutputSize(doc: DocumentState): { width: number; height: number } {
  const r = getActiveRect(doc);
  return { width: r.w, height: r.h };
}

export function getAnnotationBounds(ann: AnnotationItem): CropRect {
  if (ann.type === "stroke") {
    if (ann.points.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
    const xs = ann.points.map((p) => p.x);
    const ys = ann.points.map((p) => p.y);
    const pad = Math.max(6, ann.width * 0.6);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    return {
      x: minX - pad,
      y: minY - pad,
      w: Math.max(...xs) - minX + pad * 2,
      h: Math.max(...ys) - minY + pad * 2,
    };
  }
  if (ann.type === "shape") {
    const pad = Math.max(6, ann.width);
    const minX = Math.min(ann.x1, ann.x2);
    const minY = Math.min(ann.y1, ann.y2);
    return {
      x: minX - pad,
      y: minY - pad,
      w: Math.abs(ann.x2 - ann.x1) + pad * 2,
      h: Math.abs(ann.y2 - ann.y1) + pad * 2,
    };
  }
  if (ann.type === "text") {
    const lines = ann.text.split("\n");
    const maxChars = Math.max(1, ...lines.map((l) => l.length));
    const width = Math.max(28, maxChars * ann.fontSize * 0.62 + 14);
    const height = Math.max(24, lines.length * ann.fontSize * 1.35 + 10);
    return { x: ann.x, y: ann.y, w: width, h: height };
  }
  return {
    x: Math.min(ann.x, ann.x + ann.w),
    y: Math.min(ann.y, ann.y + ann.h),
    w: Math.abs(ann.w),
    h: Math.abs(ann.h),
  };
}

function distToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function hitTestAnnotation(ann: AnnotationItem, x: number, y: number, tolerance = 8): boolean {
  if (ann.type === "stroke") {
    const thresh = Math.max(tolerance, ann.width * 0.6);
    if (ann.points.length === 1) {
      return Math.hypot(x - ann.points[0].x, y - ann.points[0].y) <= thresh;
    }
    for (let i = 0; i < ann.points.length - 1; i++) {
      const a = ann.points[i];
      const b = ann.points[i + 1];
      if (distToSegment(x, y, a.x, a.y, b.x, b.y) <= thresh) return true;
    }
    return false;
  }
  if (ann.type === "shape") {
    if (ann.kind === "Arrow" || ann.kind === "Line") {
      return distToSegment(x, y, ann.x1, ann.y1, ann.x2, ann.y2) <= Math.max(tolerance, ann.width);
    }
    const rx = Math.min(ann.x1, ann.x2);
    const ry = Math.min(ann.y1, ann.y2);
    const rw = Math.abs(ann.x2 - ann.x1);
    const rh = Math.abs(ann.y2 - ann.y1);
    const insideOuter =
      x >= rx - tolerance && x <= rx + rw + tolerance && y >= ry - tolerance && y <= ry + rh + tolerance;
    if (!insideOuter) return false;
    const insideInner =
      x >= rx + tolerance && x <= rx + rw - tolerance && y >= ry + tolerance && y <= ry + rh - tolerance;
    if (insideInner) {
      return rw < 48 || rh < 48;
    }
    return true;
  }
  const b = getAnnotationBounds(ann);
  return x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4;
}

export function findHitAnnotation(doc: DocumentState, x: number, y: number): AnnotationItem | null {
  for (let i = doc.annotations.length - 1; i >= 0; i--) {
    const ann = doc.annotations[i];
    if (hitTestAnnotation(ann, x, y)) {
      return ann;
    }
  }
  return null;
}

export function drawAnnotationOnContext(
  ctx: CanvasRenderingContext2D,
  ann: AnnotationItem,
  sourceCanvas?: HTMLCanvasElement,
): void {
  if (ann.type === "blur") {
    drawBlur(ctx, ann, sourceCanvas);
    return;
  }
  if (ann.type === "stroke") {
    drawStroke(ctx, ann);
    return;
  }
  if (ann.type === "shape") {
    drawShape(ctx, ann);
    return;
  }
  drawText(ctx, ann);
}

function drawBlur(
  ctx: CanvasRenderingContext2D,
  ann: BlurAnnotation,
  sourceCanvas?: HTMLCanvasElement,
): void {
  if (!sourceCanvas) return;
  const x = Math.max(0, Math.round(Math.min(ann.x, ann.x + ann.w)));
  const y = Math.max(0, Math.round(Math.min(ann.y, ann.y + ann.h)));
  const w = Math.min(sourceCanvas.width - x, Math.round(Math.abs(ann.w)));
  const h = Math.min(sourceCanvas.height - y, Math.round(Math.abs(ann.h)));
  if (w < 2 || h < 2) return;

  const block = Math.max(4, ann.blockSize);
  const smallW = Math.max(1, Math.floor(w / block));
  const smallH = Math.max(1, Math.floor(h / block));

  const tmp = document.createElement("canvas");
  tmp.width = smallW;
  tmp.height = smallH;
  const tctx = tmp.getContext("2d");
  if (!tctx) return;
  tctx.imageSmoothingEnabled = true;
  tctx.drawImage(sourceCanvas, x, y, w, h, 0, 0, smallW, smallH);

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tmp, 0, 0, smallW, smallH, x, y, w, h);
  ctx.restore();
}

function drawStroke(ctx: CanvasRenderingContext2D, ann: StrokeAnnotation): void {
  if (ann.points.length === 0) return;
  ctx.save();
  ctx.strokeStyle = ann.color;
  ctx.fillStyle = ann.color;
  ctx.lineWidth = ann.width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.globalAlpha = ann.kind === "highlight" ? 0.36 : 1.0;

  if (ann.points.length === 1) {
    ctx.beginPath();
    ctx.arc(ann.points[0].x, ann.points[0].y, ann.width / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(ann.points[0].x, ann.points[0].y);
    for (let i = 1; i < ann.points.length; i++) {
      ctx.lineTo(ann.points[i].x, ann.points[i].y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawShape(ctx: CanvasRenderingContext2D, ann: ShapeAnnotation): void {
  ctx.save();
  ctx.strokeStyle = ann.color;
  ctx.fillStyle = ann.color;
  ctx.lineWidth = ann.width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const left = Math.min(ann.x1, ann.x2);
  const top = Math.min(ann.y1, ann.y2);
  const w = Math.abs(ann.x2 - ann.x1);
  const h = Math.abs(ann.y2 - ann.y1);

  if (ann.kind === "Rectangle") {
    ctx.strokeRect(left, top, w, h);
  } else if (ann.kind === "Ellipse") {
    ctx.beginPath();
    ctx.ellipse(left + w / 2, top + h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (ann.kind === "Line") {
    ctx.beginPath();
    ctx.moveTo(ann.x1, ann.y1);
    ctx.lineTo(ann.x2, ann.y2);
    ctx.stroke();
  } else if (ann.kind === "Arrow") {
    const dx = ann.x2 - ann.x1;
    const dy = ann.y2 - ann.y1;
    const len = Math.hypot(dx, dy);
    if (len > 1) {
      const ux = dx / len;
      const uy = dy / len;
      const headLen = Math.min(len * 0.45, Math.max(12, ann.width * 3.8));
      const headW = headLen * 0.55;
      const bx = ann.x2 - ux * headLen;
      const by = ann.y2 - uy * headLen;

      ctx.beginPath();
      ctx.moveTo(ann.x1, ann.y1);
      ctx.lineTo(bx, by);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(ann.x2, ann.y2);
      ctx.lineTo(bx - uy * headW, by + ux * headW);
      ctx.lineTo(bx + uy * headW, by - ux * headW);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawText(ctx: CanvasRenderingContext2D, ann: TextAnnotation): void {
  ctx.save();
  ctx.fillStyle = ann.color;
  ctx.font = `600 ${ann.fontSize}px "Segoe UI", Inter, sans-serif`;
  ctx.textBaseline = "top";
  const lines = ann.text.split("\n");
  lines.forEach((line, idx) => {
    ctx.fillText(line, ann.x + 6, ann.y + 4 + idx * ann.fontSize * 1.3);
  });
  ctx.restore();
}

export function renderFullAnnotatedCanvas(
  baseImage: HTMLImageElement,
  doc: DocumentState,
): HTMLCanvasElement {
  const full = document.createElement("canvas");
  full.width = doc.width;
  full.height = doc.height;
  const ctx = full.getContext("2d");
  if (!ctx) return full;

  ctx.drawImage(baseImage, 0, 0, doc.width, doc.height);
  for (const ann of doc.annotations) {
    drawAnnotationOnContext(ctx, ann, full);
  }
  return full;
}

export function exportCompositePngBase64(
  baseImage: HTMLImageElement,
  doc: DocumentState,
): string {
  const full = renderFullAnnotatedCanvas(baseImage, doc);
  const active = getActiveRect(doc);
  const out = document.createElement("canvas");
  out.width = active.w;
  out.height = active.h;
  const octx = out.getContext("2d");
  if (octx) {
    octx.drawImage(full, active.x, active.y, active.w, active.h, 0, 0, active.w, active.h);
  }
  return out.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
}
