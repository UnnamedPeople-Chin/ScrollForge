import { describe, expect, it } from "vitest";
import {
  addAnnotation,
  applyCrop,
  carryEdits,
  createDocument,
  findHitAnnotation,
  getOutputSize,
  MAX_UNDO,
  pushSnapshot,
  redoDocument,
  removeAnnotations,
  removeAnnotationsBatch,
  takeSnapshot,
  translateAnnotation,
  undoDocument,
  updateBlur,
  zoomStep,
} from "../lib/documentModel";

describe("documentModel", () => {
  it("supports adding, removing, undoing, and redoing annotations", () => {
    let doc = createDocument({
      imageBase64: "",
      width: 400,
      height: 600,
      filename: "sample.png",
    });

    doc = addAnnotation(doc, {
      id: "p1",
      type: "stroke",
      kind: "pen",
      points: [
        { x: 10, y: 10 },
        { x: 80, y: 40 },
      ],
      color: "#C9F31D",
      width: 4,
    });
    doc = addAnnotation(doc, {
      id: "r1",
      type: "shape",
      kind: "Rectangle",
      x1: 20,
      y1: 20,
      x2: 140,
      y2: 100,
      color: "#FF6B5B",
      width: 3,
    });

    expect(doc.annotations).toHaveLength(2);
    expect(doc.undoStack).toHaveLength(2);

    doc = undoDocument(doc);
    expect(doc.annotations).toHaveLength(1);
    expect(doc.redoStack).toHaveLength(1);

    doc = redoDocument(doc);
    expect(doc.annotations).toHaveLength(2);

    doc = removeAnnotations(doc, ["p1"]);
    expect(doc.annotations.map((a) => a.id)).toEqual(["r1"]);

    doc = undoDocument(doc);
    expect(doc.annotations.map((a) => a.id)).toEqual(["p1", "r1"]);
  });

  it("performs non-destructive crop with undo support", () => {
    let doc = createDocument({
      imageBase64: "",
      width: 500,
      height: 800,
      filename: "crop.png",
    });
    expect(getOutputSize(doc)).toEqual({ width: 500, height: 800 });

    doc = applyCrop(doc, { x: 40, y: 60, w: 220, h: 300 });
    expect(getOutputSize(doc)).toEqual({ width: 220, height: 300 });

    doc = undoDocument(doc);
    expect(getOutputSize(doc)).toEqual({ width: 500, height: 800 });
  });

  it("hits and translates blur and text annotations cleanly", () => {
    let doc = createDocument({
      imageBase64: "",
      width: 400,
      height: 400,
      filename: "hit.png",
    });
    doc = addAnnotation(doc, {
      id: "t1",
      type: "text",
      x: 50,
      y: 70,
      text: "Check seam",
      color: "#C9F31D",
      fontSize: 16,
    });
    doc = addAnnotation(doc, {
      id: "b1",
      type: "blur",
      style: "Pixelate",
      round: false,
      color: "#0B0B0B",
      x: 180,
      y: 180,
      w: 90,
      h: 40,
      blockSize: 10,
    });

    expect(findHitAnnotation(doc, 65, 80)?.id).toBe("t1");
    expect(findHitAnnotation(doc, 210, 195)?.id).toBe("b1");

    const before = takeSnapshot(doc);
    doc = translateAnnotation(doc, "t1", 40, 30);
    doc = pushSnapshot(doc, before);
    expect(findHitAnnotation(doc, 105, 110)?.id).toBe("t1");

    doc = undoDocument(doc);
    expect(findHitAnnotation(doc, 65, 80)?.id).toBe("t1");
  });

  it("restyles a placed blur, and undo brings the old one back", () => {
    let doc = createDocument({ width: 400, height: 400, filename: "b.png" });
    doc = addAnnotation(doc, {
      id: "b1", type: "blur", style: "Pixelate", round: false, color: "#0B0B0B",
      x: 10, y: 10, w: 90, h: 40, blockSize: 14,
    });
    doc = updateBlur(doc, "b1", { style: "Solid", blockSize: 30 });
    expect(doc.annotations[0]).toMatchObject({ style: "Solid", blockSize: 30, x: 10, w: 90 });
    expect(undoDocument(doc).annotations[0]).toMatchObject({ style: "Pixelate", blockSize: 14 });
    expect(updateBlur(doc, "missing", { style: "Smooth" })).toBe(doc);
  });

  it("keeps drawings, crop and undo when a seam edit makes the image shorter", () => {
    let prev = createDocument({ width: 400, height: 1000, filename: "a.png" });
    prev = addAnnotation(prev, {
      id: "t1", type: "text", x: 50, y: 70, text: "Note", color: "#C9F31D", fontSize: 16,
    });
    prev = applyCrop(prev, { x: 0, y: 100, w: 400, h: 900 });
    const next = carryEdits(createDocument({ width: 400, height: 960, filename: "a.png" }), prev);
    expect(next.height).toBe(960);
    expect(next.annotations.map((a) => a.id)).toEqual(["t1"]);
    expect(next.cropRect).toEqual({ x: 0, y: 100, w: 400, h: 860 });
    expect(undoDocument(undoDocument(next)).annotations).toEqual([]);
  });

  it("caps undo history at 100 snapshots", () => {
    let doc = createDocument({ width: 200, height: 200, filename: "cap.png" });
    for (let i = 0; i < MAX_UNDO + 25; i++) {
      doc = addAnnotation(doc, {
        id: `a${i}`,
        type: "text",
        x: 10,
        y: 10,
        text: `n${i}`,
        color: "#C9F31D",
        fontSize: 16,
      });
    }
    expect(doc.undoStack).toHaveLength(MAX_UNDO);
  });

  it("erases multiple annotations in one batch as a single undo step", () => {
    let doc = createDocument({ width: 300, height: 300, filename: "erase.png" });
    doc = addAnnotation(doc, {
      id: "e1",
      type: "text",
      x: 10,
      y: 10,
      text: "one",
      color: "#C9F31D",
      fontSize: 16,
    });
    doc = addAnnotation(doc, {
      id: "e2",
      type: "text",
      x: 50,
      y: 50,
      text: "two",
      color: "#C9F31D",
      fontSize: 16,
    });
    const undoBefore = doc.undoStack.length;
    const before = takeSnapshot(doc);
    doc = removeAnnotationsBatch(doc, ["e1", "e2"], before);

    expect(doc.annotations).toHaveLength(0);
    expect(doc.undoStack).toHaveLength(undoBefore + 1);

    doc = undoDocument(doc);
    expect(doc.annotations.map((a) => a.id)).toEqual(["e1", "e2"]);
  });

  it("steps through the zoom preset ladder cleanly", () => {
    expect(zoomStep(1.0, 1, 800, 1000)).toBe(1.25);
    expect(zoomStep(1.25, 1, 800, 1000)).toBe(1.5);
    expect(zoomStep(1.0, -1, 800, 1000)).toBe(0.75);
    expect(zoomStep(0.1, -1, 800, 1000)).toBe(0.1);
    expect(zoomStep(4.0, 1, 800, 1000)).toBe(4.0);
  });
});
