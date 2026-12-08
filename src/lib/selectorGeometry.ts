import type {
  CaptureMonitorInfo,
  CaptureWindowInfo,
  LogicalRect,
  SelectionPayload,
  VirtualBounds,
} from "../types/studio";

export interface Point2D {
  x: number;
  y: number;
}

export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function rectToViewport(
  rect: LogicalRect,
  bounds: VirtualBounds,
  vw: number,
  vh: number,
): ViewportRect {
  const safeBoundsW = Math.max(1, bounds.width);
  const safeBoundsH = Math.max(1, bounds.height);
  const safeVw = Math.max(1, vw);
  const safeVh = Math.max(1, vh);
  return {
    x: Math.round(((rect.x - bounds.x) / safeBoundsW) * safeVw),
    y: Math.round(((rect.y - bounds.y) / safeBoundsH) * safeVh),
    width: Math.max(1, Math.round((rect.width / safeBoundsW) * safeVw)),
    height: Math.max(1, Math.round((rect.height / safeBoundsH) * safeVh)),
  };
}

export function viewportPointToPhysical(
  clientX: number,
  clientY: number,
  bounds: VirtualBounds,
  vw: number,
  vh: number,
): Point2D {
  const safeVw = Math.max(1, vw);
  const safeVh = Math.max(1, vh);
  const clampedX = Math.max(0, Math.min(safeVw, clientX));
  const clampedY = Math.max(0, Math.min(safeVh, clientY));
  return {
    x: bounds.x + Math.round((clampedX / safeVw) * bounds.width),
    y: bounds.y + Math.round((clampedY / safeVh) * bounds.height),
  };
}

export function viewportRectToPhysical(
  rect: ViewportRect,
  bounds: VirtualBounds,
  vw: number,
  vh: number,
): LogicalRect {
  const safeVw = Math.max(1, vw);
  const safeVh = Math.max(1, vh);
  return {
    x: bounds.x + Math.round((rect.x / safeVw) * bounds.width),
    y: bounds.y + Math.round((rect.y / safeVh) * bounds.height),
    width: Math.max(1, Math.round((rect.width / safeVw) * bounds.width)),
    height: Math.max(1, Math.round((rect.height / safeVh) * bounds.height)),
  };
}

export function findHoveredWindow(
  windows: CaptureWindowInfo[],
  physX: number,
  physY: number,
): CaptureWindowInfo | null {
  for (const win of windows) {
    const { x, y, width, height } = win.rect;
    if (physX >= x && physX < x + width && physY >= y && physY < y + height) {
      return win;
    }
  }
  return null;
}

export function findHoveredMonitor(
  monitors: CaptureMonitorInfo[],
  physX: number,
  physY: number,
): CaptureMonitorInfo | null {
  for (const mon of monitors) {
    const { x, y, width, height } = mon.rect;
    if (physX >= x && physX < x + width && physY >= y && physY < y + height) {
      return mon;
    }
  }
  return monitors.find((m) => m.is_primary) ?? monitors[0] ?? null;
}

export function buildSelectionPayloadFromViewport(
  rect: ViewportRect,
  bounds: VirtualBounds,
  vw: number,
  vh: number,
  screenOffsetX: number,
  screenOffsetY: number,
): SelectionPayload {
  const safeVw = Math.max(1, vw);
  const safeVh = Math.max(1, vh);
  return {
    rel_x: rect.x / safeVw,
    rel_y: rect.y / safeVh,
    rel_w: rect.width / safeVw,
    rel_h: rect.height / safeVh,
    logical_x: Math.round(screenOffsetX + rect.x),
    logical_y: Math.round(screenOffsetY + rect.y),
    logical_w: Math.round(rect.width),
    logical_h: Math.round(rect.height),
    phys_rect: viewportRectToPhysical(rect, bounds, safeVw, safeVh),
    target_hwnd: null,
  };
}

export function buildSelectionPayloadFromPhysical(
  physRect: LogicalRect,
  bounds: VirtualBounds,
  vw: number,
  vh: number,
  targetHwnd?: number | null,
): SelectionPayload {
  const safeBoundsW = Math.max(1, bounds.width);
  const safeBoundsH = Math.max(1, bounds.height);
  const vp = rectToViewport(physRect, bounds, vw, vh);
  return {
    rel_x: (physRect.x - bounds.x) / safeBoundsW,
    rel_y: (physRect.y - bounds.y) / safeBoundsH,
    rel_w: physRect.width / safeBoundsW,
    rel_h: physRect.height / safeBoundsH,
    logical_x: vp.x,
    logical_y: vp.y,
    logical_w: Math.max(24, vp.width),
    logical_h: Math.max(24, vp.height),
    phys_rect: physRect,
    target_hwnd: targetHwnd ?? null,
  };
}

export function computeDragRect(
  origin: Point2D,
  curr: Point2D,
  lockSquare: boolean,
  vw: number,
  vh: number,
): ViewportRect {
  const ox = Math.max(0, Math.min(vw, origin.x));
  const oy = Math.max(0, Math.min(vh, origin.y));
  const cx = Math.max(0, Math.min(vw, curr.x));
  const cy = Math.max(0, Math.min(vh, curr.y));

  if (!lockSquare) {
    const x1 = Math.min(ox, cx);
    const y1 = Math.min(oy, cy);
    const x2 = Math.max(ox, cx);
    const y2 = Math.max(oy, cy);
    return {
      x: Math.round(x1),
      y: Math.round(y1),
      width: Math.round(x2 - x1),
      height: Math.round(y2 - y1),
    };
  }

  const dx = cx - ox;
  const dy = cy - oy;
  const dirX = dx >= 0 ? 1 : -1;
  const dirY = dy >= 0 ? 1 : -1;
  const availW = dirX > 0 ? vw - ox : ox;
  const availH = dirY > 0 ? vh - oy : oy;
  const side = Math.min(Math.max(Math.abs(dx), Math.abs(dy)), availW, availH);
  const x = dirX > 0 ? ox : ox - side;
  const y = dirY > 0 ? oy : oy - side;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(side),
    height: Math.round(side),
  };
}

export function computeLoupePosition(
  cursorX: number,
  cursorY: number,
  vw: number,
  vh: number,
  loupeW: number,
  loupeH: number,
): { left: number; top: number } {
  const offset = 18;
  const pad = 8;
  let left = cursorX + offset;
  let top = cursorY + offset;
  if (left + loupeW > vw - pad) {
    left = cursorX - loupeW - offset;
  }
  if (top + loupeH > vh - pad) {
    top = cursorY - loupeH - offset;
  }
  left = Math.max(pad, Math.min(vw - loupeW - pad, left));
  top = Math.max(pad, Math.min(vh - loupeH - pad, top));
  return { left: Math.round(left), top: Math.round(top) };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const hex = (val: number) =>
    Math.max(0, Math.min(255, Math.round(val)))
      .toString(16)
      .padStart(2, "0")
      .toUpperCase();
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

export interface BarBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type BarDock = "top" | "bottom";
export type BarProximity = "inside" | "near" | "far";

export function classifyBarProximity(
  px: number,
  py: number,
  rect: BarBounds,
  margin = 56,
): BarProximity {
  if (px >= rect.left && px <= rect.right && py >= rect.top && py <= rect.bottom) {
    return "inside";
  }
  if (
    px >= rect.left - margin &&
    px <= rect.right + margin &&
    py >= rect.top - margin &&
    py <= rect.bottom + margin
  ) {
    return "near";
  }
  return "far";
}

export function shouldAutoFlipBar(
  px: number,
  py: number,
  rect: BarBounds,
  dock: BarDock,
  vh: number,
): boolean {
  const withinHorizontalBand = px >= rect.left - 24 && px <= rect.right + 24;
  if (!withinHorizontalBand) return false;
  if (dock === "top") return py <= 10;
  return py >= vh - 10;
}

export function clampBarCustomPosition(
  x: number,
  y: number,
  barW: number,
  barH: number,
  vw: number,
  vh: number,
): { x: number; y: number } {
  const maxX = Math.max(8, vw - barW - 8);
  const maxY = Math.max(8, vh - barH - 8);
  return {
    x: Math.round(Math.max(8, Math.min(maxX, x))),
    y: Math.round(Math.max(8, Math.min(maxY, y))),
  };
}
