import { describe, expect, it } from "vitest";

import { encloseExportRects, exportLegendPosition, type ExportRect } from "./graphExportBounds";

describe("export legend position", () => {
  const bounds = { left: 0, top: 0, right: 500, bottom: 300 };
  const legend = { width: 100, height: 80 };

  it("uses the open space below the entrypoint at the lower right", () => {
    expect(exportLegendPosition(bounds, [
      { left: 0, top: 40, right: 150, bottom: 300 },
      { left: 380, top: 80, right: 500, bottom: 180 },
    ], legend, 180)).toEqual({ x: 400, y: 220 });
  });

  it("leaves room for other cards, strokes, and labels in the right column", () => {
    expect(exportLegendPosition(bounds, [
      { left: 450, top: 210, right: 470, bottom: 245 },
      { left: 395, top: 270, right: 440, bottom: 290 },
    ], legend, 180)).toEqual({ x: 400, y: 300 });
  });

  it("can extend a narrow graph without a visible entrypoint", () => {
    const card: ExportRect = { left: 10, top: 5, right: 65, bottom: 75 };
    const { x, y } = exportLegendPosition(card, [card], legend);
    expect(encloseExportRects([card, {
      left: x, top: y, right: x + legend.width, bottom: y + legend.height,
    }])).toEqual({ left: 10, top: 5, right: 110, bottom: 165 });
  });
});
