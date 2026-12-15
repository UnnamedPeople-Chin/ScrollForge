import { describe, expect, it } from "vitest";
import {
  cursorForCropHandle,
  hitTestCropHandle,
  isFullRect,
  MIN_CROP_SIZE,
  moveCropRect,
  resizeCropRect,
} from "../lib/cropHandles";
import type { CropRect } from "../types/studio";

const BOUNDS: CropRect = { x: 0, y: 0, w: 1000, h: 800 };

describe("cropHandles", () => {
  it("detects when a crop rect matches full bounds", () => {
    expect(isFullRect({ x: 0, y: 0, w: 1000, h: 800 }, BOUNDS)).toBe(true);
    expect(isFullRect({ x: 0.4, y: 0.4, w: 999.4, h: 799.5 }, BOUNDS)).toBe(true);
    expect(isFullRect({ x: 10, y: 0, w: 990, h: 800 }, BOUNDS)).toBe(false);
    expect(isFullRect({ x: 0, y: 0, w: 990, h: 800 }, BOUNDS)).toBe(false);
  });

  it("prioritizes corners, then edges, and distinguishes full-rect draw vs trimmed move", () => {
    // Full rect: corners & edges resize, interior starts a fresh mouse draw
    expect(hitTestCropHandle({ x: 2, y: 2 }, BOUNDS, BOUNDS, 1)).toBe("nw");
    expect(hitTestCropHandle({ x: 998, y: 2 }, BOUNDS, BOUNDS, 1)).toBe("ne");
    expect(hitTestCropHandle({ x: 998, y: 798 }, BOUNDS, BOUNDS, 1)).toBe("se");
    expect(hitTestCropHandle({ x: 2, y: 798 }, BOUNDS, BOUNDS, 1)).toBe("sw");
    expect(hitTestCropHandle({ x: 500, y: 3 }, BOUNDS, BOUNDS, 1)).toBe("n");
    expect(hitTestCropHandle({ x: 500, y: 797 }, BOUNDS, BOUNDS, 1)).toBe("s");
    expect(hitTestCropHandle({ x: 3, y: 400 }, BOUNDS, BOUNDS, 1)).toBe("w");
    expect(hitTestCropHandle({ x: 997, y: 400 }, BOUNDS, BOUNDS, 1)).toBe("e");
    expect(hitTestCropHandle({ x: 500, y: 400 }, BOUNDS, BOUNDS, 1)).toBe("draw");

    // Trimmed rect: interior moves, exterior draws a new region
    const trimmed: CropRect = { x: 100, y: 100, w: 400, h: 300 };
    expect(hitTestCropHandle({ x: 100, y: 100 }, trimmed, BOUNDS, 1)).toBe("nw");
    expect(hitTestCropHandle({ x: 300, y: 100 }, trimmed, BOUNDS, 1)).toBe("n");
    expect(hitTestCropHandle({ x: 300, y: 250 }, trimmed, BOUNDS, 1)).toBe("move");
    expect(hitTestCropHandle({ x: 50, y: 50 }, trimmed, BOUNDS, 1)).toBe("draw");
    expect(hitTestCropHandle({ x: 700, y: 600 }, trimmed, BOUNDS, 1)).toBe("draw");
  });

  it("scales hit radius inversely with zoom so handles stay easy to grab when zoomed out", () => {
    const trimmed: CropRect = { x: 100, y: 100, w: 400, h: 300 };
    // At zoom 0.25, 24 doc px is only 6 screen px, so corner should still hit
    expect(hitTestCropHandle({ x: 124, y: 124 }, trimmed, BOUNDS, 0.25)).toBe("nw");
    // At zoom 2.0, 24 doc px is 48 screen px, so it is well inside -> move
    expect(hitTestCropHandle({ x: 124, y: 124 }, trimmed, BOUNDS, 2)).toBe("move");
  });

  it("resizes from corners and edges while clamping to bounds and minimum size", () => {
    const start: CropRect = { x: 100, y: 100, w: 400, h: 300 };

    expect(resizeCropRect(start, "nw", 40, 20, BOUNDS)).toEqual({
      x: 140,
      y: 120,
      w: 360,
      h: 280,
    });
    expect(resizeCropRect(start, "se", -50, 60, BOUNDS)).toEqual({
      x: 100,
      y: 100,
      w: 350,
      h: 360,
    });
    expect(resizeCropRect(start, "e", 900, 0, BOUNDS)).toEqual({
      x: 100,
      y: 100,
      w: 900,
      h: 300,
    });
    expect(resizeCropRect(start, "n", 0, -250, BOUNDS)).toEqual({
      x: 100,
      y: 0,
      w: 400,
      h: 400,
    });

    // Never collapses below MIN_CROP_SIZE
    const collapsed = resizeCropRect(start, "nw", 999, 999, BOUNDS);
    expect(collapsed.w).toBe(MIN_CROP_SIZE);
    expect(collapsed.h).toBe(MIN_CROP_SIZE);
    expect(collapsed.x).toBe(start.x + start.w - MIN_CROP_SIZE);
    expect(collapsed.y).toBe(start.y + start.h - MIN_CROP_SIZE);
  });

  it("moves a trimmed crop box without shrinking at canvas edges", () => {
    const start: CropRect = { x: 100, y: 100, w: 400, h: 300 };
    expect(moveCropRect(start, 50, -30, BOUNDS)).toEqual({
      x: 150,
      y: 70,
      w: 400,
      h: 300,
    });
    expect(moveCropRect(start, -300, 900, BOUNDS)).toEqual({
      x: 0,
      y: 500,
      w: 400,
      h: 300,
    });
  });

  it("maps handles to expected CSS cursors", () => {
    expect(cursorForCropHandle("nw")).toBe("nwse-resize");
    expect(cursorForCropHandle("se")).toBe("nwse-resize");
    expect(cursorForCropHandle("ne")).toBe("nesw-resize");
    expect(cursorForCropHandle("sw")).toBe("nesw-resize");
    expect(cursorForCropHandle("n")).toBe("ns-resize");
    expect(cursorForCropHandle("s")).toBe("ns-resize");
    expect(cursorForCropHandle("e")).toBe("ew-resize");
    expect(cursorForCropHandle("w")).toBe("ew-resize");
    expect(cursorForCropHandle("move")).toBe("move");
    expect(cursorForCropHandle("draw")).toBe("crosshair");
    expect(cursorForCropHandle(null)).toBe("crosshair");
  });
});
