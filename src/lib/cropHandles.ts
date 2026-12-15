import type { CropRect } from "../types/studio";

export type CropResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export type CropHandle = CropResizeHandle | "move" | "draw";

export const MIN_CROP_SIZE = 8;

function normalizeRect(r: CropRect): CropRect {
  const x = Math.min(r.x, r.x + r.w);
  const y = Math.min(r.y, r.y + r.h);
  return {
    x,
    y,
    w: Math.abs(r.w),
    h: Math.abs(r.h),
  };
}

export function isFullRect(rect: CropRect, bounds: CropRect): boolean {
  const r = normalizeRect(rect);
  return (
    Math.abs(r.x - bounds.x) < 1 &&
    Math.abs(r.y - bounds.y) < 1 &&
    Math.abs(r.w - bounds.w) < 1 &&
    Math.abs(r.h - bounds.h) < 1
  );
}

export function hitTestCropHandle(
  pt: { x: number; y: number },
  crop: CropRect,
  bounds: CropRect,
  zoom: number,
): CropHandle {
  const r = normalizeRect(crop);
  const safeZoom = Math.max(0.05, zoom);
  const cornerTol = 14 / safeZoom;
  const edgeTol = 10 / safeZoom;

  const left = r.x;
  const right = r.x + r.w;
  const top = r.y;
  const bottom = r.y + r.h;

  const nearLeft = Math.abs(pt.x - left) <= cornerTol;
  const nearRight = Math.abs(pt.x - right) <= cornerTol;
  const nearTop = Math.abs(pt.y - top) <= cornerTol;
  const nearBottom = Math.abs(pt.y - bottom) <= cornerTol;

  if (nearLeft && nearTop) return "nw";
  if (nearRight && nearTop) return "ne";
  if (nearRight && nearBottom) return "se";
  if (nearLeft && nearBottom) return "sw";

  const withinX = pt.x >= left - edgeTol && pt.x <= right + edgeTol;
  const withinY = pt.y >= top - edgeTol && pt.y <= bottom + edgeTol;

  if (withinX && Math.abs(pt.y - top) <= edgeTol) return "n";
  if (withinX && Math.abs(pt.y - bottom) <= edgeTol) return "s";
  if (withinY && Math.abs(pt.x - left) <= edgeTol) return "w";
  if (withinY && Math.abs(pt.x - right) <= edgeTol) return "e";

  const inside = pt.x >= left && pt.x <= right && pt.y >= top && pt.y <= bottom;
  if (inside) {
    return isFullRect(r, bounds) ? "draw" : "move";
  }
  return "draw";
}

export function resizeCropRect(
  start: CropRect,
  handle: CropResizeHandle,
  dx: number,
  dy: number,
  bounds: CropRect,
  minSize = MIN_CROP_SIZE,
): CropRect {
  const s = normalizeRect(start);
  const bRight = bounds.x + bounds.w;
  const bBottom = bounds.y + bounds.h;
  const minW = Math.min(minSize, bounds.w);
  const minH = Math.min(minSize, bounds.h);

  let left = s.x;
  let right = s.x + s.w;
  let top = s.y;
  let bottom = s.y + s.h;

  if (handle.includes("w")) {
    left = Math.max(bounds.x, Math.min(right - minW, s.x + dx));
  }
  if (handle.includes("e")) {
    right = Math.min(bRight, Math.max(left + minW, s.x + s.w + dx));
  }
  if (handle.includes("n")) {
    top = Math.max(bounds.y, Math.min(bottom - minH, s.y + dy));
  }
  if (handle.includes("s")) {
    bottom = Math.min(bBottom, Math.max(top + minH, s.y + s.h + dy));
  }

  return {
    x: left,
    y: top,
    w: right - left,
    h: bottom - top,
  };
}

export function moveCropRect(
  start: CropRect,
  dx: number,
  dy: number,
  bounds: CropRect,
): CropRect {
  const s = normalizeRect(start);
  const maxX = Math.max(bounds.x, bounds.x + bounds.w - s.w);
  const maxY = Math.max(bounds.y, bounds.y + bounds.h - s.h);
  return {
    x: Math.max(bounds.x, Math.min(maxX, s.x + dx)),
    y: Math.max(bounds.y, Math.min(maxY, s.y + dy)),
    w: s.w,
    h: s.h,
  };
}

export function cursorForCropHandle(handle: CropHandle | null): string {
  switch (handle) {
    case "nw":
    case "se":
      return "nwse-resize";
    case "ne":
    case "sw":
      return "nesw-resize";
    case "n":
    case "s":
      return "ns-resize";
    case "e":
    case "w":
      return "ew-resize";
    case "move":
      return "move";
    case "draw":
    case null:
      return "crosshair";
  }
}
