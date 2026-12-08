import type { Node, XYPosition } from "reactflow";

import type { GraphLayout, GraphSpacing } from "./elkLayout";
import type { GraphExportColorMode } from "./graphImageExport";
import type { OutputPortPositions } from "./graphOutputPorts";

export type GraphLayoutFile = {
  version: 1;
  mode: "reachable" | "all";
  view: "overview" | "bindings";
  layout: GraphLayout;
  spacing: GraphSpacing;
  fitNodeWidths: boolean;
  cardOpacity: number;
  cardBorderWidth?: number;
  connectorWidth?: number;
  theme: GraphExportColorMode | null;
  showValueNodes: boolean;
  kwargsMode: "collapsed" | "expanded";
  kwargOverrides: string[];
  expandedGroups: string[];
  positions: Record<string, XYPosition>;
  outputPortPositions: OutputPortPositions;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

export function parseGraphLayoutFile(text: string): GraphLayoutFile {
  const file: unknown = JSON.parse(text);
  if (!isRecord(file) || file.version !== 1 ||
      (file.mode !== "reachable" && file.mode !== "all") ||
      (file.view !== "overview" && file.view !== "bindings") ||
      (file.layout !== "horizontal" && file.layout !== "compact" && file.layout !== "vertical") ||
      (file.theme !== null && file.theme !== "dark" && file.theme !== "light") ||
      (file.kwargsMode !== "collapsed" && file.kwargsMode !== "expanded") ||
      typeof file.fitNodeWidths !== "boolean" || typeof file.showValueNodes !== "boolean" ||
      !isNumber(file.cardOpacity) || file.cardOpacity < 0 || file.cardOpacity > 100 ||
      (file.cardBorderWidth !== undefined && !isNumber(file.cardBorderWidth)) ||
      (file.connectorWidth !== undefined && !isNumber(file.connectorWidth)) ||
      !isRecord(file.spacing) || !isNumber(file.spacing.horizontal) || !isNumber(file.spacing.vertical) ||
      !isStringList(file.kwargOverrides) || !isStringList(file.expandedGroups) ||
      !isRecord(file.positions) || !Object.values(file.positions).every((position) =>
        isRecord(position) && isNumber(position.x) && isNumber(position.y)) ||
      !isRecord(file.outputPortPositions) || !Object.values(file.outputPortPositions).every((position) =>
        isNumber(position) && position >= 0 && position <= 1)) {
    throw new Error("This file is not a supported Pfig graph layout.");
  }
  return file as GraphLayoutFile;
}

export function applyGraphLayoutPositions(nodes: Node[], positions: GraphLayoutFile["positions"]): Node[] {
  return nodes.map((node) => Object.hasOwn(positions, node.id)
    ? { ...node, position: positions[node.id] }
    : node);
}

/** Remap the leading graph URI only; embedded file group IDs still contain absolute paths. */
export function remapLayoutOutputPorts(positions: OutputPortPositions, from: string, to: string): OutputPortPositions {
  const prefix = `[${JSON.stringify(from)},`;
  const replacement = `[${JSON.stringify(to)},`;
  return Object.fromEntries(Object.entries(positions)
    .filter(([key]) => key.startsWith(prefix))
    .map(([key, value]) => [replacement + key.slice(prefix.length), value]));
}
