import {
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { toCanvas, toSvg } from "html-to-image";
import { useReactFlow, type Node } from "reactflow";

import { EXPORT_LEGEND_NODE_ID } from "./graphBindingConstants";
import { waitNextPaint } from "./graphDomMeasure";
import { encloseExportRects, exportLegendPosition, measureExportContent } from "./graphExportBounds";
import { resolveNodePalette } from "./graphNodeTheme";
import type { ExportLegendData } from "./LegendExportNode";
import type { GraphViewModel } from "./types";

export type GraphExportColorMode = "dark" | "light";
export type GraphExportFormat = "png" | "svg";

export type GraphExportOptions = { colorMode: GraphExportColorMode } & (
  | { format: "png"; exportDpi: number; exportMaxEdgePx: number }
  | { format: "svg" }
);

type VscodeApi = { postMessage: (msg: unknown) => void };

const CSS_PX_PER_INCH = 96;
const CAPTURE_PADDING = 8;
const DIFF_CAPTURE_PADDING = 16;

const ALPHA_CROP_THRESHOLD = 8;
const CROP_PADDING_PX = 2;

/** Trim the capture padding down to a small transparent margin. */
function cropCanvasToOpaqueBounds(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const { width: w, height: h } = canvas;
  if (w < 1 || h < 1) return canvas;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  let imageData: ImageData;
  try {
    imageData = ctx.getImageData(0, 0, w, h);
  } catch {
    return canvas;
  }

  const d = imageData.data;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (d[row + x * 4 + 3] > ALPHA_CROP_THRESHOLD) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return canvas;
  }

  minX = Math.max(0, minX - CROP_PADDING_PX);
  minY = Math.max(0, minY - CROP_PADDING_PX);
  maxX = Math.min(w - 1, maxX + CROP_PADDING_PX);
  maxY = Math.min(h - 1, maxY + CROP_PADDING_PX);

  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const out = document.createElement("canvas");
  out.width = cw;
  out.height = ch;
  const octx = out.getContext("2d");
  if (!octx) {
    return canvas;
  }
  octx.drawImage(canvas, minX, minY, cw, ch, 0, 0, cw, ch);
  return out;
}

type Props = {
  runExportRef: MutableRefObject<((opts: GraphExportOptions) => Promise<void>) | null>;
  setNodes: Dispatch<SetStateAction<Node[]>>;
  vmRef: MutableRefObject<GraphViewModel | null>;
  vscode: VscodeApi;
  clearHighlights: () => void;
  setExportingImage: (v: boolean) => void;
  setCaptureColorMode: (m: GraphExportColorMode | null) => void;
  exportLockRef: MutableRefObject<boolean>;
  overview: boolean;
};

/**
 * Registers graph image export under ReactFlow.
 */
export function GraphExportController({
  runExportRef,
  setNodes,
  vmRef,
  vscode,
  clearHighlights,
  setExportingImage,
  setCaptureColorMode,
  exportLockRef,
  overview,
}: Props) {
  const { getEdges, getNode, getNodes, getZoom } = useReactFlow();
  const busyRef = useRef(false);

  useEffect(() => {
    runExportRef.current = async (options: GraphExportOptions) => {
      if (busyRef.current) {
        return;
      }
      busyRef.current = true;
      exportLockRef.current = true;

      const postErr = (message: string) => {
        vscode.postMessage({ type: options.format === "svg" ? "exportSvgError" : "exportPngError", message });
      };

      try {
        const vm = vmRef.current;
        if (!vm?.ok) {
          postErr("Graph has errors; fix them or refresh before exporting.");
          return;
        }
        const graphNodes = getNodes().filter((n) => !n.hidden && n.id !== EXPORT_LEGEND_NODE_ID);
        if (graphNodes.length === 0) {
          postErr("Graph is empty.");
          return;
        }

        clearHighlights();
        setCaptureColorMode(options.colorMode);
        setExportingImage(true);
        await waitNextPaint();

        const viewportEl = document.querySelector(".react-flow__viewport") as HTMLElement | null;
        if (!viewportEl || viewportEl.clientWidth < 8 || viewportEl.clientHeight < 8) {
          postErr("Graph viewport is too small. Resize the graph panel and try again.");
          return;
        }

        const zoom = getZoom();
        const content = measureExportContent(viewportEl, zoom);
        const bounds = encloseExportRects(content);
        if (!bounds || bounds.right - bounds.left < 4 || bounds.bottom - bounds.top < 4) {
          postErr("Graph bounds are invalid; try refreshing the layout.");
          return;
        }
        const legendData: ExportLegendData = {
          maxWidth: Math.min(220, Math.max(120, bounds.right - bounds.left)),
          overview,
          nodeKinds: new Set(graphNodes.filter((node) => node.type === "binding")
            .map((node) => resolveNodePalette(node.data).visualKind)),
          edgeStrokes: new Set(getEdges().filter((edge) => !edge.hidden)
            .map((edge) => String(edge.style?.stroke ?? ""))),
        };

        setNodes((prev) => {
          const base = prev.filter((n) => n.id !== EXPORT_LEGEND_NODE_ID);
          return [
            ...base,
            {
              id: EXPORT_LEGEND_NODE_ID,
              type: "legend",
              position: { x: bounds.right, y: bounds.bottom },
              draggable: false,
              selectable: false,
              focusable: false,
              data: legendData,
            },
          ];
        });
        await waitNextPaint();
        const legend = getNode(EXPORT_LEGEND_NODE_ID);
        if (!legend?.width || !legend.height) {
          throw new Error("Could not measure the export legend. Try exporting again.");
        }

        const entrypoint = graphNodes.find((node) => node.type === "binding" && node.data.flags?.isEntrypoint);
        const entryCard = entrypoint && viewportEl.querySelector(`.react-flow__node[data-id="${CSS.escape(entrypoint.id)}"]`);
        const entrypointBottom = entryCard
          ? (entryCard.getBoundingClientRect().bottom - viewportEl.getBoundingClientRect().top) / zoom
          : undefined;
        const position = exportLegendPosition(bounds, content, { width: legend.width, height: legend.height }, entrypointBottom);
        setNodes((prev) => prev.map((node) => node.id === EXPORT_LEGEND_NODE_ID ? { ...node, position } : node));
        await waitNextPaint();

        const exportBounds = encloseExportRects(measureExportContent(viewportEl, getZoom()));
        if (!exportBounds) throw new Error("Could not measure the graph for export.");
        const padding = vm.diff ? DIFF_CAPTURE_PADDING : CAPTURE_PADDING;
        const width = Math.ceil(exportBounds.right - exportBounds.left + 2 * padding);
        const height = Math.ceil(exportBounds.bottom - exportBounds.top + 2 * padding);
        // Translate the capture clone to the image origin without moving the editor viewport.
        const captureOptions = {
          width,
          height,
          style: {
            position: "relative",
            transform: `translate(${padding - exportBounds.left}px, ${padding - exportBounds.top}px)`,
          },
          cacheBust: true,
        };

        if (options.format === "svg") {
          const dataUrl = await toSvg(viewportEl, captureOptions);
          vscode.postMessage({ type: "exportSvgResult", dataUrl });
          return;
        }

        const canvas = await toCanvas(viewportEl, {
          ...captureOptions,
          pixelRatio: Math.min(
            options.exportDpi / CSS_PX_PER_INCH, options.exportMaxEdgePx / Math.max(width, height),
          ),
        });

        const base64 = cropCanvasToOpaqueBounds(canvas).toDataURL("image/png").split(",")[1];
        vscode.postMessage({ type: "exportPngResult", base64 });
      } catch (e) {
        postErr(e instanceof Error ? e.message : String(e));
      } finally {
        setNodes((prev) => prev.filter((n) => n.id !== EXPORT_LEGEND_NODE_ID));
        setCaptureColorMode(null);
        setExportingImage(false);
        busyRef.current = false;
        exportLockRef.current = false;
      }
    };

    return () => {
      runExportRef.current = null;
    };
  }, [
    clearHighlights,
    exportLockRef,
    getEdges,
    getNode,
    getNodes,
    getZoom,
    overview,
    runExportRef,
    setNodes,
    setCaptureColorMode,
    setExportingImage,
    vmRef,
    vscode,
  ]);

  return null;
}
