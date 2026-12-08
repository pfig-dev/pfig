import type { CoordinateExtent, Node, XYPosition } from "reactflow";
import { layoutNodeSize } from "./elkLayout";

export const CARD_ALIGNMENTS = ["left", "right", "top", "bottom"] as const;
export type CardAlignment = typeof CARD_ALIGNMENTS[number];

export function isSelectedBindingCard(node: Node): boolean {
  return node.type === "binding" && Boolean(node.selected) && !node.hidden;
}

function measuredSize(node: Node) {
  const estimated = layoutNodeSize(node);
  return { width: node.width ?? estimated.width, height: node.height ?? estimated.height };
}

function selectedCardGeometry(nodes: Node[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return nodes.filter(isSelectedBindingCard).map((node) => ({
    node,
    ...measuredSize(node),
    frame: node.parentNode ? byId.get(node.parentNode) : undefined,
  }));
}

/** Compute the common edge in graph coordinates, then return parent-relative positions. */
export function cardAlignmentPositions(nodes: Node[], side: CardAlignment): Map<string, XYPosition> | null {
  const cards = selectedCardGeometry(nodes);
  if (cards.length < 2) return null;
  const horizontal = side === "left" || side === "right";
  const axis = horizontal ? "x" : "y";
  const dimension = horizontal ? "width" : "height";
  const farEdge = side === "right" || side === "bottom";
  let preferred = farEdge ? -Infinity : Infinity;
  let minimum = -Infinity;
  let maximum = Infinity;
  for (const { node, frame, [dimension]: size } of cards) {
    const origin = frame?.position[axis] ?? 0;
    const edge = origin + node.position[axis] + (farEdge ? size : 0);
    preferred = farEdge ? Math.max(preferred, edge) : Math.min(preferred, edge);
    if (frame) {
      minimum = Math.max(minimum, origin + (farEdge ? size : 0));
      maximum = Math.min(maximum, origin + measuredSize(frame)[dimension] - (farEdge ? 0 : size));
    }
  }
  if (minimum > maximum) return null;
  const aligned = Math.max(minimum, Math.min(maximum, preferred));
  return new Map(cards.map(({ node, frame, [dimension]: size }) => [
    node.id, { ...node.position, [axis]: aligned - (frame?.position[axis] ?? 0) - (farEdge ? size : 0) },
  ]));
}

/** Use the same range of motion for the whole selection at file-frame boundaries. */
export function keepSelectedCardsTogether(nodes: Node[]): Node[] {
  const cards = selectedCardGeometry(nodes);
  if (cards.length < 2 || !cards.some(({ frame }) => frame)) return nodes;

  let minX = -Infinity;
  let minY = -Infinity;
  let maxX = Infinity;
  let maxY = Infinity;
  for (const { node, width, height, frame } of cards) {
    if (!frame) continue;
    const size = measuredSize(frame);
    const { x, y } = node.position;
    minX = Math.max(minX, -x);
    minY = Math.max(minY, -y);
    maxX = Math.min(maxX, Math.max(0, size.width - width - x));
    maxY = Math.min(maxY, Math.max(0, size.height - height - y));
  }

  // React Flow captures each extent at the start of a drag and subtracts the card size from its far corner.
  const extents = new Map(cards.map(({ node, width, height }) => {
    const { x, y } = node.position;
    const extent: CoordinateExtent = [[x + minX, y + minY], [x + maxX + width, y + maxY + height]];
    return [node.id, extent];
  }));
  return nodes.map((node) => {
    const extent = extents.get(node.id);
    return extent ? { ...node, extent } : node;
  });
}
