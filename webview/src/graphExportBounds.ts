export type ExportRect = { left: number; top: number; right: number; bottom: number };

const LEGEND_GAP = 10;

export function encloseExportRects(rects: readonly ExportRect[]): ExportRect | null {
  if (rects.length === 0) return null;
  return rects.slice(1).reduce((bounds, rect) => ({
    left: Math.min(bounds.left, rect.left), top: Math.min(bounds.top, rect.top),
    right: Math.max(bounds.right, rect.right), bottom: Math.max(bounds.bottom, rect.bottom),
  }), rects[0]);
}

export function exportLegendPosition(
  bounds: ExportRect, content: readonly ExportRect[], legend: { width: number; height: number },
  entrypointBottom?: number,
): { x: number; y: number } {
  const x = Math.max(bounds.left, bounds.right - legend.width);
  let y = Math.max(bounds.bottom - legend.height, (entrypointBottom ?? bounds.bottom) + LEGEND_GAP);
  // Test only the areas in the legend's column. Keep the legend within the existing
  // height when the area below the entrypoint is free, and move it down if occupied.
  const obstacles = content.filter((rect) => rect.right + LEGEND_GAP > x && rect.left - LEGEND_GAP < x + legend.width);
  obstacles.sort((a, b) => a.top - b.top);
  for (const rect of obstacles) {
    if (rect.bottom + LEGEND_GAP > y && rect.top - LEGEND_GAP < y + legend.height) {
      y = rect.bottom + LEGEND_GAP;
    }
  }
  return { x, y };
}

/** Measure cards, handles, wires, arrowheads, and labels in graph coordinates. */
export function measureExportContent(viewport: HTMLElement, zoom: number): ExportRect[] {
  const origin = viewport.getBoundingClientRect();
  const rects: ExportRect[] = [];
  const elements = viewport.querySelectorAll(
    ".react-flow__node, .react-flow__handle, .react-flow__edge-path, .react-flow__edge-textwrapper",
  );
  for (const element of elements) {
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    const stroke = element instanceof SVGPathElement ? Number.parseFloat(getComputedStyle(element).strokeWidth) || 0 : 0;
    rects.push({
      left: (rect.left - origin.left) / zoom - stroke / 2,
      top: (rect.top - origin.top) / zoom - stroke / 2,
      right: (rect.right - origin.left) / zoom + stroke / 2,
      bottom: (rect.bottom - origin.top) / zoom + stroke / 2,
    });
    if (!(element instanceof SVGPathElement)) continue;

    for (const side of ["start", "end"] as const) {
      const markerId = element.getAttribute(`marker-${side}`)?.match(/^url\(['"]?#(.+?)['"]?\)$/)?.[1];
      const marker = markerId && element.ownerSVGElement?.querySelector<SVGMarkerElement>(`#${CSS.escape(markerId)}`);
      const shape = marker && marker.querySelector<SVGGraphicsElement>("polyline");
      if (!marker || !shape) continue;
      const transform = element.getScreenCTM();
      if (!transform) continue;
      const box = shape.getBBox();
      const viewBox = marker.viewBox.baseVal;
      if (viewBox.width <= 0 || viewBox.height <= 0) continue;
      const scale = Math.min(marker.markerWidth.baseVal.value / viewBox.width, marker.markerHeight.baseVal.value / viewBox.height)
        * (marker.getAttribute("markerUnits") === "userSpaceOnUse" ? 1 : stroke);
      const x = box.x - marker.refX.baseVal.value;
      const y = box.y - marker.refY.baseVal.value;
      const radius = (Math.hypot(Math.max(Math.abs(x), Math.abs(x + box.width)), Math.max(Math.abs(y), Math.abs(y + box.height)))
        + (Number.parseFloat(getComputedStyle(shape).strokeWidth) || 0) / 2) * scale;
      const endpoint = element.getPointAtLength(side === "start" ? 0 : element.getTotalLength()).matrixTransform(transform);
      const cx = (endpoint.x - origin.left) / zoom;
      const cy = (endpoint.y - origin.top) / zoom;
      rects.push({ left: cx - radius, top: cy - radius, right: cx + radius, bottom: cy + radius });
    }
  }
  return rects;
}
