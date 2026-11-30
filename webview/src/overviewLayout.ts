import type { Edge, Node } from "reactflow";

import {
  DEFAULT_GRAPH_SPACING, layoutWithElk, layoutNodeSize, scaleGraphGap, type GraphLayout, type GraphSpacing,
} from "./elkLayout";
import { COLLAPSED_PROVIDER_HEIGHT } from "./graphBindingConstants";

export const OVERVIEW_CARD_WIDTH = 260;
export const OVERVIEW_HEADER_HEIGHT = 76;
export const OVERVIEW_FILE_LAYOUT = {
  estimatedWidth: OVERVIEW_CARD_WIDTH,
  estimatedHeight: OVERVIEW_HEADER_HEIGHT,
  kwargPortIds: ["kw-__binding__"],
};
const GROUP_PADDING = 18;

export const SELECTED_FILE_Z = { panel: 10, binding: 13 };

export function selectedOverviewFile(nodes: Node[]): { id: string; members: Set<string> } | null {
  const selected = nodes.filter(({ selected }) => selected);
  const owner = (node: Node) => node.parentNode ?? node.id;
  if (!selected.length) return null;

  const id = owner(selected[0]);
  if (selected.some((node) => owner(node) !== id)) return null;
  if (!nodes.some((node) => node.parentNode === id)) return null;

  return { id, members: new Set(nodes.filter((node) => owner(node) === id).map((node) => node.id)) };
}

/** Keep independent cards in file order, even when their heights change. */
function layoutIndependentBindings(nodes: Node[], layout: GraphLayout, spacing: GraphSpacing): Node[] {
  if (nodes.length === 0) return nodes;
  const columns = Math.ceil(Math.sqrt(nodes.length / (layout === "vertical" ? 2 : 1)));
  const gap = layout === "horizontal" ? 24 : 16;
  const gapX = scaleGraphGap(gap, spacing.horizontal);
  const gapY = scaleGraphGap(gap, spacing.vertical);
  const columnWidth = Math.max(...nodes.map((node) => layoutNodeSize(node).width));
  let y = 0;
  const positioned: Node[] = [];
  for (let i = 0; i < nodes.length; i += columns) {
    const row = nodes.slice(i, i + columns);
    positioned.push(...row.map((node, col) => ({
      ...node,
      position: {
        x: col * (columnWidth + gapX) + (layout === "vertical" ? 0 : columnWidth - layoutNodeSize(node).width),
        y,
      },
    })));
    y += Math.max(...row.map((node) => layoutNodeSize(node).height)) + gapY;
  }
  return positioned;
}

/** Use topology for card order, then reserve space for each measured height. */
async function layoutConnectedBindings(nodes: Node[], edges: Edge[], spacing: GraphSpacing): Promise<Node[]> {
  const base = nodes.map((node) => ({
    ...node,
    data: { estimatedWidth: layoutNodeSize(node).width, estimatedHeight: COLLAPSED_PROVIDER_HEIGHT },
  }));
  const links = edges.map(({ id, source, target }) => ({ id, source, target }));
  const ordered = await layoutWithElk(base, links, { separateConnectedComponents: false, spacing });
  const originals = new Map(nodes.map((node) => [node.id, node]));
  const bottomByColumn = new Map<number, number>();
  const positions = new Map<string, Node["position"]>();
  for (const { id, position } of [...ordered].sort((a, b) => a.position.y - b.position.y)) {
    const { x } = position;
    const { width, height } = layoutNodeSize(originals.get(id)!);
    const right = x + width;
    const y = Math.max(position.y, bottomByColumn.get(right) ?? 0);
    positions.set(id, { x, y });
    bottomByColumn.set(right, y + height + scaleGraphGap(24, spacing.vertical));
  }
  return nodes.map((node) => ({ ...node, position: positions.get(node.id)! }));
}

/** Lay out each file's bindings, then place whole files without changing the rendered edges. */
export async function layoutOverview(
  nodes: Node[], edges: Edge[], fitNodeWidths = false, layout: GraphLayout = "horizontal",
  spacing = DEFAULT_GRAPH_SPACING,
): Promise<Node[]> {
  const padding = layout === "horizontal" ? GROUP_PADDING : 12;
  const paddingX = scaleGraphGap(padding, spacing.horizontal);
  const paddingY = scaleGraphGap(padding, spacing.vertical);
  const roots: Node[] = [];
  const childrenByRoot = new Map<string, Node[]>();
  const rootByNode = new Map<string, string>();
  for (const node of nodes) {
    rootByNode.set(node.id, node.parentNode ?? node.id);
    if (!node.parentNode) {
      roots.push(node);
      continue;
    }
    const children = childrenByRoot.get(node.parentNode) ?? [];
    children.push(node);
    childrenByRoot.set(node.parentNode, children);
  }

  const internalEdges = new Map<string, Edge[]>();
  const fileEdges = new Map<string, Edge>();
  for (const edge of edges) {
    const source = rootByNode.get(edge.source);
    const target = rootByNode.get(edge.target);
    if (!source || !target) continue;
    if (source === target) {
      const local = internalEdges.get(source) ?? [];
      local.push(edge);
      internalEdges.set(source, local);
    } else {
      const id = JSON.stringify([source, target]);
      fileEdges.set(id, { id, source, target, sourceHandle: "out", targetHandle: "kw-__binding__" });
    }
  }

  const positionedChildren = new Map<string, Node[]>();
  const sizedRoots = await Promise.all(roots.map(async (root) => {
    const children = childrenByRoot.get(root.id);
    if (!children) return root;

    const links = internalEdges.get(root.id);
    const laid = !links?.length ? layoutIndependentBindings(children, layout, spacing)
      : fitNodeWidths || layout !== "horizontal"
        ? await layoutWithElk(children, links, { separateConnectedComponents: false, layout, spacing })
        : await layoutConnectedBindings(children, links, spacing);
    const left = Math.min(...laid.map(({ position }) => position.x));
    const top = Math.min(...laid.map(({ position }) => position.y));
    const header = fitNodeWidths ? layoutNodeSize(root) : { width: OVERVIEW_CARD_WIDTH, height: OVERVIEW_HEADER_HEIGHT };
    let { width, height } = header;
    const placed = laid.map((child) => {
      const pos = {
        x: child.position.x - left + paddingX,
        y: child.position.y - top + header.height + paddingY,
      };
      const size = layoutNodeSize(child);
      width = Math.max(width, pos.x + size.width + paddingX);
      height = Math.max(height, pos.y + size.height + paddingY);
      return { ...child, position: pos };
    });
    positionedChildren.set(root.id, placed);
    return { ...root, data: { ...root.data, estimatedWidth: width, estimatedHeight: height } };
  }));

  const positionedRoots = fileEdges.size
    ? await layoutWithElk(sizedRoots, [...fileEdges.values()], { layout, spacing })
    : layoutIndependentBindings(sizedRoots, layout, spacing);
  // React Flow requires parents to appear before their children.
  return [...positionedRoots, ...positionedRoots.flatMap(({ id }) => positionedChildren.get(id) ?? [])];
}

/** Place bindings as in expanded Overview, but return only absolute binding positions. */
export async function layoutBindingsOnly(
  bindings: Node[], edges: Edge[], fileParents: ReadonlyMap<string, string>,
  fitNodeWidths = false, layout: GraphLayout = "horizontal",
  spacing = DEFAULT_GRAPH_SPACING,
): Promise<Node[]> {
  if (layout !== "horizontal") {
    return edges.length
      ? layoutWithElk(bindings, edges, { layout, spacing })
      : layoutIndependentBindings(bindings, layout, spacing);
  }
  const files: Node[] = [...new Set(fileParents.values())].map((id) => ({
    id,
    position: { x: 0, y: 0 },
    data: OVERVIEW_FILE_LAYOUT,
  }));
  const grouped = bindings.map((node) => ({ ...node, parentNode: fileParents.get(node.id) }));
  const laid = await layoutOverview([...files, ...grouped], edges, fitNodeWidths, layout, spacing);
  const positions = new Map(laid.map(({ id, position }) => [id, position]));
  return bindings.map((node) => {
    const file = positions.get(fileParents.get(node.id)!)!;
    const child = positions.get(node.id)!;
    return { ...node, position: { x: file.x + child.x, y: file.y + child.y } };
  });
}
