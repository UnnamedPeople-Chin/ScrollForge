import type {
  AnnotationItem,
  BlurAnnotation,
  BlurLook,
  CropRect,
  DocumentSnapshot,
  DocumentState,
  SeamGap,
  ShapeAnnotation,
  StrokeAnnotation,
  TextAnnotation,
} from "../types/studio";

export const MAX_UNDO = 100;
export const MAX_CANVAS_SIDE = 32000;
export const MAX_CANVAS_AREA = 200_000_000;
export const ZOOM_LADDER = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;

export function clampZoom(z: number, activeW = 1, activeH = 1): number {
  const maxByW = MAX_CANVAS_SIDE / Math.max(1, activeW);
  const maxByH = MAX_CANVAS_SIDE / Math.max(1, activeH);
  const maxZ = Math.max(0.05, Math.min(4, maxByW, maxByH));
  return Math.max(0.05, Math.min(maxZ, z));
}

export function zoomStep(current: number, dir: 1 | -1, activeW = 1, activeH = 1): number {
  const eps = 0.005;
  if (dir > 0) {
    const next = ZOOM_LADDER.find((v) => v > current + eps) ?? ZOOM_LADDER[ZOOM_LADDER.length - 1];
    return clampZoom(next, activeW, activeH);
  }
  let prev: number = ZOOM_LADDER[0];
  for (const v of ZOOM_LADDER) {
    if (v < current - eps) prev = v;
  }
  return clampZoom(prev, activeW, activeH);
}

export function newAnnotationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().slice(0, 10);
  }
  return Math.random().toString(36).slice(2, 12);
}

export function createDocument(params: {
  imageBase64?: string;
  width: number;
  height: number;
  filename: string;
  usedFrames?: number;
  seamYs?: number[];
  seamFrames?: number[];
  gaps?: SeamGap[];
}): DocumentState {
  return {
    width: params.width,
    height: params.height,
    filename: params.filename,
    usedFrames: params.usedFrames ?? 1,
    seamYs: params.seamYs ?? [],
    seamFrames: params.seamFrames ?? [],
    gaps: params.gaps ?? [],
    annotations: [],
    cropRect: null,
    undoStack: [],
    redoStack: [],
  };
}

/** Moves the edits of `prev` onto a re-stitched, possibly shorter, version of the same capture. */
export function carryEdits(next: DocumentState, prev: DocumentState): DocumentState {
  const fit = <T extends DocumentSnapshot>(snap: T): T => {
    const crop = snap.cropRect;
    if (!crop || crop.y + crop.h <= next.height) return snap;
    const h = next.height - crop.y;
    return { ...snap, cropRect: h > 0 ? { ...crop, h } : null };
  };
  const { annotations, cropRect } = fit(prev);
  return {
    ...next,
    annotations,
    cropRect,
    undoStack: prev.undoStack.map(fit),
    redoStack: prev.redoStack.map(fit),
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
    undoStack: [...doc.undoStack, snap ?? takeSnapshot(doc)].slice(-MAX_UNDO),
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

export function removeAnnotations(
  doc: DocumentState,
  ids: string[],
  recordHistory = true,
): DocumentState {
  const idSet = new Set(ids);
  if (!doc.annotations.some((a) => idSet.has(a.id))) {
    return doc;
  }
  const base = recordHistory ? pushSnapshot(doc) : doc;
  return {
    ...base,
    annotations: base.annotations.filter((a) => !idSet.has(a.id)),
  };
}

export function removeAnnotationsBatch(
  doc: DocumentState,
  ids: string[],
  before: DocumentSnapshot,
): DocumentState {
  const idSet = new Set(ids);
  if (!doc.annotations.some((a) => idSet.has(a.id))) {
    return doc;
  }
  const withSnap = pushSnapshot(doc, before);
  return {
    ...withSnap,
    annotations: withSnap.annotations.filter((a) => !idSet.has(a.id)),
  };
}

export function updateBlur(
  doc: DocumentState,
  annId: string,
  patch: Partial<BlurLook & { blockSize: number }>,
): DocumentState {
  if (!doc.annotations.some((a) => a.id === annId && a.type === "blur")) return doc;
  const base = pushSnapshot(doc);
  return {
    ...base,
    annotations: base.annotations.map((a) =>
      a.id === annId && a.type === "blur" ? { ...a, ...patch } : a,
    ),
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
  return changed ? { ...doc, annotations, redoStack: [] } : doc;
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
    undoStack: [...doc.undoStack, takeSnapshot(doc)].slice(-MAX_UNDO),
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
  sourceImage?: HTMLImageElement | HTMLCanvasElement,
): void {
  if (ann.type === "blur") {
    drawBlur(ctx, ann, sourceImage);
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

/** Seeded, so the exported grain is the same one shown on screen. */
function buildGrain(): HTMLCanvasElement {
  const side = 128;
  const grain = document.createElement("canvas");
  grain.width = side;
  grain.height = side;
  const gctx = grain.getContext("2d");
  if (!gctx) return grain;
  let seed = 7;
  for (let i = 0; i < side * side; i++) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const v = seed / 2147483648;
    gctx.fillStyle = v < 0.5 ? `rgba(0, 0, 0, ${v * 0.14})` : `rgba(255, 255, 255, ${(v - 0.5) * 0.4})`;
    gctx.fillRect(i % side, Math.floor(i / side), 1, 1);
  }
  return grain;
}

export function buildBlurTile(
  sourceImage: HTMLImageElement | HTMLCanvasElement,
  ann: BlurAnnotation,
  docWidth: number,
  docHeight: number,
): { canvas: HTMLCanvasElement; x: number; y: number; w: number; h: number } | null {
  const x = Math.max(0, Math.round(Math.min(ann.x, ann.x + ann.w)));
  const y = Math.max(0, Math.round(Math.min(ann.y, ann.y + ann.h)));
  const w = Math.min(docWidth - x, Math.round(Math.abs(ann.w)));
  const h = Math.min(docHeight - y, Math.round(Math.abs(ann.h)));
  if (w < 2 || h < 2) return null;

  const tile = document.createElement("canvas");
  tile.width = w;
  tile.height = h;
  const tctx = tile.getContext("2d");
  if (!tctx) return null;
  if (ann.round) {
    tctx.beginPath();
    tctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    tctx.clip();
  }
  if (ann.style === "Solid") {
    tctx.fillStyle = ann.color;
    tctx.fillRect(0, 0, w, h);
    return { canvas: tile, x, y, w, h };
  }

  const block = Math.max(12, ann.blockSize);
  const smallW = Math.max(1, Math.floor(w / block));
  const smallH = Math.max(1, Math.floor(h / block));

  const small = document.createElement("canvas");
  small.width = smallW;
  small.height = smallH;
  const sctx = small.getContext("2d");
  if (!sctx) return null;
  sctx.imageSmoothingEnabled = true;
  // The default quality picks single pixels, which tints blurred text and skips whole lines.
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(sourceImage, x, y, w, h, 0, 0, smallW, smallH);

  // Every style starts from the reduced copy, so none keeps more detail than Pixelate.
  tctx.imageSmoothingEnabled = ann.style !== "Pixelate";
  tctx.drawImage(small, 0, 0, smallW, smallH, 0, 0, w, h);
  if (ann.style !== "Pixelate") {
    tctx.filter = `blur(${block / 2}px)`;
    tctx.drawImage(small, 0, 0, smallW, smallH, 0, 0, w, h);
    tctx.filter = "none";
  }
  if (ann.style === "Frosted") {
    tctx.fillStyle = "rgba(255, 255, 255, 0.2)";
    tctx.fillRect(0, 0, w, h);
    const grain = tctx.createPattern(buildGrain(), "repeat");
    if (grain) {
      tctx.fillStyle = grain;
      tctx.fillRect(0, 0, w, h);
    }
  }
  return { canvas: tile, x, y, w, h };
}

function drawBlur(
  ctx: CanvasRenderingContext2D,
  ann: BlurAnnotation,
  sourceImage?: HTMLImageElement | HTMLCanvasElement,
): void {
  if (!sourceImage) return;
  const srcW = sourceImage instanceof HTMLImageElement ? sourceImage.naturalWidth || sourceImage.width : sourceImage.width;
  const srcH = sourceImage instanceof HTMLImageElement ? sourceImage.naturalHeight || sourceImage.height : sourceImage.height;
  const built = buildBlurTile(sourceImage, ann, srcW, srcH);
  if (!built) return;
  ctx.save();
  ctx.imageSmoothingEnabled = ann.style !== "Pixelate";
  ctx.drawImage(built.canvas, built.x, built.y, built.w, built.h);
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
  if (ann.kind === "highlight") {
    ctx.globalAlpha = 0.36;
    ctx.globalCompositeOperation = "multiply";
  } else {
    ctx.globalAlpha = 1.0;
  }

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
    drawAnnotationOnContext(ctx, ann, baseImage);
  }
  return full;
}

export function exportCompositePngBase64(
  baseImage: HTMLImageElement,
  doc: DocumentState,
): string {
  const active = getActiveRect(doc);
  if (
    active.w > MAX_CANVAS_SIDE ||
    active.h > MAX_CANVAS_SIDE ||
    active.w * active.h > MAX_CANVAS_AREA
  ) {
    throw new Error("Image too large to export");
  }
  const full = renderFullAnnotatedCanvas(baseImage, doc);
  const out = document.createElement("canvas");
  out.width = active.w;
  out.height = active.h;
  const octx = out.getContext("2d");
  if (octx) {
    octx.drawImage(full, active.x, active.y, active.w, active.h, 0, 0, active.w, active.h);
  }
  const dataUrl = out.toDataURL("image/png");
  if (!dataUrl || dataUrl === "data:,") {
    throw new Error("Image too large to export");
  }
  return dataUrl.replace(/^data:image\/png;base64,/, "");
}

export function exportRegionPngBase64(
  baseImage: HTMLImageElement,
  doc: DocumentState,
  region: CropRect,
): string {
  const active = getActiveRect(doc);
  const left = Math.max(active.x, Math.round(Math.min(region.x, region.x + region.w)));
  const top = Math.max(active.y, Math.round(Math.min(region.y, region.y + region.h)));
  const right = Math.min(
    active.x + active.w,
    Math.round(Math.max(region.x, region.x + region.w)),
  );
  const bottom = Math.min(
    active.y + active.h,
    Math.round(Math.max(region.y, region.y + region.h)),
  );
  const w = right - left;
  const h = bottom - top;
  if (w < 4 || h < 4) {
    throw new Error("Select a larger area (at least 4x4 px) to extract text");
  }

  const full = renderFullAnnotatedCanvas(baseImage, doc);
  const slice = document.createElement("canvas");
  slice.width = w;
  slice.height = h;
  const sctx = slice.getContext("2d");
  if (sctx) {
    sctx.drawImage(full, left, top, w, h, 0, 0, w, h);
  }
  const dataUrl = slice.toDataURL("image/png");
  if (!dataUrl || dataUrl === "data:,") {
    throw new Error("Selected region is too large to process");
  }
  return dataUrl.replace(/^data:image\/png;base64,/, "");
}
