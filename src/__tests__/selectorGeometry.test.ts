import { describe, expect, it } from "vitest";
import {
  buildSelectionPayloadFromPhysical,
  buildSelectionPayloadFromViewport,
  clampBarCustomPosition,
  classifyBarProximity,
  computeDragRect,
  computeLoupePosition,
  findHoveredMonitor,
  findHoveredWindow,
  rectToViewport,
  rgbToHex,
  shouldAutoFlipBar,
  viewportPointToPhysical,
  viewportRectToPhysical,
} from "../lib/selectorGeometry";
import type { CaptureMonitorInfo, CaptureWindowInfo, VirtualBounds } from "../types/studio";

describe("selectorGeometry helpers", () => {
  const bounds: VirtualBounds = { x: -1920, y: 0, width: 3840, height: 1080 };

  it("maps coordinates accurately across multi-monitor virtual bounds", () => {
    expect(viewportPointToPhysical(0, 0, bounds, 3840, 1080)).toEqual({ x: -1920, y: 0 });
    expect(viewportPointToPhysical(1920, 540, bounds, 3840, 1080)).toEqual({ x: 0, y: 540 });

    // Scaled viewport (e.g. 125% DPI where 3840x1080 physical fits into 3072x864 CSS px)
    const physRect = { x: 100, y: 80, width: 1200, height: 800 };
    const vp = rectToViewport(physRect, bounds, 3072, 864);
    expect(vp).toEqual({ x: 1616, y: 64, width: 960, height: 640 });

    const backToPhys = viewportRectToPhysical(vp, bounds, 3072, 864);
    expect(backToPhys).toEqual({ x: 100, y: 80, width: 1200, height: 800 });
  });

  it("hit-tests windows in front-to-back Z-order", () => {
    const windows: CaptureWindowInfo[] = [
      { hwnd: 1, title: "Front Modal", rect: { x: 200, y: 150, width: 400, height: 300 } },
      { hwnd: 2, title: "Main Window", rect: { x: 0, y: 0, width: 1920, height: 1040 } },
    ];
    expect(findHoveredWindow(windows, 350, 250)?.hwnd).toBe(1);
    expect(findHoveredWindow(windows, 900, 500)?.hwnd).toBe(2);
    expect(findHoveredWindow(windows, 1920, 500)).toBeNull();
  });

  it("picks hovered monitor or falls back to primary monitor", () => {
    const monitors: CaptureMonitorInfo[] = [
      {
        index: 1,
        name: "Display 1",
        is_primary: false,
        rect: { x: -1920, y: 0, width: 1920, height: 1080 },
        scale_factor: 1,
      },
      {
        index: 2,
        name: "Display 2",
        is_primary: true,
        rect: { x: 0, y: 0, width: 1920, height: 1080 },
        scale_factor: 1.25,
      },
    ];
    expect(findHoveredMonitor(monitors, -500, 300)?.index).toBe(1);
    expect(findHoveredMonitor(monitors, 500, 300)?.index).toBe(2);
    expect(findHoveredMonitor(monitors, 9999, 9999)?.index).toBe(2);
  });

  it("builds selection payloads for both viewport drag and physical target captures", () => {
    const fromDrag = buildSelectionPayloadFromViewport(
      { x: 100, y: 50, width: 500, height: 400 },
      { x: 0, y: 0, width: 1920, height: 1080 },
      1920,
      1080,
      0,
      0,
    );
    expect(fromDrag.phys_rect).toEqual({ x: 100, y: 50, width: 500, height: 400 });
    expect(fromDrag.target_hwnd).toBeNull();

    const fromWin = buildSelectionPayloadFromPhysical(
      { x: 0, y: 0, width: 1200, height: 900 },
      bounds,
      1920,
      540,
      777,
    );
    expect(fromWin.rel_x).toBeCloseTo(0.5);
    expect(fromWin.target_hwnd).toBe(777);
    expect(fromWin.phys_rect).toEqual({ x: 0, y: 0, width: 1200, height: 900 });
  });

  it("computes freeform and Shift square-locked drag rectangles safely inside bounds", () => {
    expect(computeDragRect({ x: 200, y: 200 }, { x: 100, y: 50 }, true, 1920, 1080)).toEqual({
      x: 50,
      y: 50,
      width: 150,
      height: 150,
    });
    expect(computeDragRect({ x: 1800, y: 900 }, { x: 1920, y: 1200 }, true, 1920, 1080)).toEqual({
      x: 1800,
      y: 900,
      width: 120,
      height: 120,
    });
  });

  it("flips magnifier loupe away from screen edges and formats RGB hex cleanly", () => {
    expect(computeLoupePosition(100, 100, 1920, 1080, 128, 160)).toEqual({ left: 118, top: 118 });
    expect(computeLoupePosition(1900, 1060, 1920, 1080, 128, 160)).toEqual({
      left: 1754,
      top: 882,
    });
    expect(rgbToHex(201, 243, 29)).toBe("#C9F31D");
    expect(rgbToHex(0, 15, 255)).toBe("#000FFF");
  });

  it("classifies toolbar proximity as inside, near, or far", () => {
    const bar = { left: 400, top: 14, right: 900, bottom: 54 };
    expect(classifyBarProximity(600, 34, bar, 56)).toBe("inside");
    expect(classifyBarProximity(600, 80, bar, 56)).toBe("near");
    expect(classifyBarProximity(355, 34, bar, 56)).toBe("near");
    expect(classifyBarProximity(600, 120, bar, 56)).toBe("far");
    expect(classifyBarProximity(200, 34, bar, 56)).toBe("far");
  });

  it("detects edge auto-flip band cleanly for top and bottom docks", () => {
    const topBar = { left: 400, top: 14, right: 900, bottom: 54 };
    expect(shouldAutoFlipBar(600, 5, topBar, "top", 1080)).toBe(true);
    expect(shouldAutoFlipBar(200, 5, topBar, "top", 1080)).toBe(false);
    expect(shouldAutoFlipBar(600, 14, topBar, "top", 1080)).toBe(false);

    const botBar = { left: 400, top: 1026, right: 900, bottom: 1066 };
    expect(shouldAutoFlipBar(600, 1075, botBar, "bottom", 1080)).toBe(true);
    expect(shouldAutoFlipBar(200, 1075, botBar, "bottom", 1080)).toBe(false);
    expect(shouldAutoFlipBar(600, 1060, botBar, "bottom", 1080)).toBe(false);
  });

  it("clamps custom dragged toolbar coordinates inside viewport padding", () => {
    expect(clampBarCustomPosition(-20, -10, 520, 40, 1280, 720)).toEqual({ x: 8, y: 8 });
    expect(clampBarCustomPosition(1100, 700, 520, 40, 1280, 720)).toEqual({ x: 752, y: 672 });
    expect(clampBarCustomPosition(120, 90, 520, 40, 1280, 720)).toEqual({ x: 120, y: 90 });
  });
});
