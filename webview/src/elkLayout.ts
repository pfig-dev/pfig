import ELK from "elkjs/lib/elk.bundled.js";
import type { Edge, Node } from "reactflow";

import { BINDING_NODE_WIDTH } from "./graphBindingConstants";
import type { GraphNodeVM } from "./types";
import { graphInputPorts } from "./graphPlanDiff";
import { isOutputHandle } from "./graphOutputPorts";

const elk = new ELK();
const COMPACT_LAYER_GAP = 32;
const STACK_CLEARANCE = 8;

export type GraphLayout = "horizontal" | "compact" | "vertical";
export type GraphSpacing = Readonly<{ horizontal: number; vertical: number }>;
export const DEFAULT_GRAPH_SPACING: GraphSpacing = { horizontal: 100, vertical: 100 };

export function scaleGraphGap(gap: number, percent: number): number {
  return Math.max(1, gap * percent / 100);
}

function elkPortId(nodeId: string, handleId: string): string {
  return JSON.stringify([nodeId, handleId]);
}

/** West-side target handles for ELK (same order as BindingNode). */
export function collectKwargPortIds(n: GraphNodeVM): string[] {
  return [...graphInputPorts(n)].map((port) => `kw-${port}`);
}

export function layoutNodeSize(n: Node): { width: number; height: number } {
  const d = n.data as { estimatedWidth?: number; estimatedHeight?: number };
  return {
    width: d?.estimatedWidth ?? BINDING_NODE_WIDTH,
    height: d?.estimatedHeight ?? 120,
  };
}

/** Keep nearby inputs to the same consumer aligned when the column has room. */
function alignCompactStacks(nodes: Node[], edges: Edge[], spacing: GraphSpacing): Node[] {
  const snapDistance = scaleGraphGap(COMPACT_LAYER_GAP, spacing.horizontal);
  const clearanceX = scaleGraphGap(STACK_CLEARANCE, spacing.horizontal);
  const clearanceY = scaleGraphGap(STACK_CLEARANCE, spacing.vertical);
  const boxes = new Map(nodes.map((node) => [node.id, { ...node.position, ...layoutNodeSize(node) }]));
  const occupied = [...boxes.values()];
  const targets = new Map<string, string | null>();
  for (const { source, target } of edges) {
    const existing = targets.get(source);
    targets.set(source, existing === undefined || existing === target ? target : null);
  }

  type CardBox = { x: number; y: number; width: number; height: number };
  const stacks = new Map<string, CardBox[]>();
  for (const [source, target] of targets) {
    if (target === null) continue;
    const box = boxes.get(source);
    const consumer = boxes.get(target);
    if (!box || !consumer || box.x + box.width > consumer.x) continue;
    const stack = stacks.get(target) ?? [];
    stack.push(box);
    stacks.set(target, stack);
  }

  for (const stack of stacks.values()) {
    let columnRight = Infinity;
    for (const box of stack.sort((a, b) => (b.x + b.width) - (a.x + a.width))) {
      const right = box.x + box.width;
      const shift = columnRight - right;
      if (shift > snapDistance) {
        columnRight = right;
        continue;
      }
      if (shift <= 0) continue;
      // Check the full area the card would move through, including clearance.
      const obstructed = occupied.some((other) => other !== box &&
        other.x < columnRight + clearanceX && other.x + other.width > box.x - clearanceX &&
        other.y < box.y + box.height + clearanceY && other.y + other.height > box.y - clearanceY
      );
      if (!obstructed) box.x += shift;
    }
  }

  return nodes.map((node) => {
    const x = boxes.get(node.id)!.x;
    return x === node.position.x ? node : { ...node, position: { ...node.position, x } };
  });
}

/** Build ELK graph with per-kwarg target ports on provider nodes and `out` on all nodes. */
export async function layoutWithElk(
  nodes: Node[],
  edges: Edge[],
  options: { separateConnectedComponents?: boolean; layout?: GraphLayout; spacing?: GraphSpacing } = {},
): Promise<Node[]> {
  if (nodes.length === 0) return nodes;
  const vertical = options.layout === "vertical";
  const compactHorizontal = options.layout === "compact";
  const compact = vertical || compactHorizontal;
  const spacing = options.spacing ?? DEFAULT_GRAPH_SPACING;
  const along = vertical ? spacing.vertical : spacing.horizontal;
  const across = vertical ? spacing.horizontal : spacing.vertical;
  const fixedPorts = new Set<string>();

  const children = nodes.map((n) => {
    const { width, height } = layoutNodeSize(n);
    const pdata = n.data as GraphNodeVM & {
      kwargPortIds?: string[];
      layoutPortYs?: ReadonlyMap<string, number>;
    };
    if (compactHorizontal) {
      const ports = [...(pdata?.layoutPortYs ?? [])].map(([handleId, y]) => {
        const id = elkPortId(n.id, handleId);
        const output = isOutputHandle(handleId);
        fixedPorts.add(id);
        return {
          id, x: output ? width : 0, y, width: 0, height: 0,
          layoutOptions: { "elk.port.side": output ? "EAST" : "WEST" },
        };
      });
      return {
        id: n.id,
        width,
        height,
        layoutOptions: { "elk.alignment": "RIGHT", "elk.portConstraints": "FIXED_POS" },
        ports,
      };
    }
    const kwPorts = pdata?.kwargPortIds ?? [];
    const kwCount = kwPorts.length;
    const ports = [{ id: "out", layoutOptions: {
      "elk.port.side": vertical ? "SOUTH" : "EAST",
      "elk.port.index": String(vertical ? kwCount : 0),
    } }];
    // ELK counts clockwise: north ports go left to right and west ports go bottom to top.
    for (let i = 0; i < kwCount; i++) {
      const pid = kwPorts[i];
      ports.push({
        id: pid,
        layoutOptions: {
          "elk.port.side": vertical ? "NORTH" : "WEST",
          "elk.port.index": String(vertical ? i : kwCount - i),
        },
      });
    }
    return {
      id: n.id,
      width,
      height,
      layoutOptions: {
        "elk.portConstraints": "FIXED_ORDER",
        ...(!vertical ? { "elk.alignment": "RIGHT" } : {}),
      },
      ports,
    };
  });

  const endpoint = (nodeId: string, handleId: string | null | undefined) => {
    if (!handleId || !compactHorizontal) return nodeId;
    const id = elkPortId(nodeId, handleId);
    return fixedPorts.has(id) ? id : nodeId;
  };
  const elkEdges = edges.map((e) => ({
    id: e.id,
    sources: [endpoint(e.source, e.sourceHandle)],
    targets: [endpoint(e.target, e.targetHandle)],
  }));

  const graph = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": vertical ? "DOWN" : "RIGHT",
      ...(options.separateConnectedComponents === false ? { "elk.separateConnectedComponents": "false" } : {}),
      // More room between nodes and layers so edge bundles from RF have space to spread.
      "elk.spacing.nodeNode": String(scaleGraphGap(compact ? 18 : 28, across)),
      "elk.layered.spacing.nodeNodeBetweenLayers": String(scaleGraphGap(compactHorizontal ? COMPACT_LAYER_GAP : vertical ? 52 : 120, along)),
      "elk.layered.spacing.edgeNodeBetweenLayers": String(scaleGraphGap(compactHorizontal ? 12 : vertical ? 18 : 36, along)),
      "elk.spacing.edgeEdge": String(scaleGraphGap(compactHorizontal ? 10 : vertical ? 14 : 28, across)),
      "elk.spacing.componentComponent": String(scaleGraphGap(20, Math.sqrt(along * across))),
      "elk.padding": compact ? "[12,12,12,12]" : "[24,24,24,24]",
      // Improve placement / crossing reduction for dense provider graphs.
      "elk.layered.nodePlacement.strategy": compactHorizontal ? "LINEAR_SEGMENTS" : "NETWORK_SIMPLEX",
      ...(compactHorizontal ? { "elk.layered.compaction.postCompaction.strategy": "RIGHT" } : {}),
      "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
      // 0 = always run greedy-switch post-process (helps uncross edges on larger graphs).
      "elk.layered.crossingMinimization.greedySwitch.activationThreshold": "0",
      "elk.layered.layering.strategy": "NETWORK_SIMPLEX",
      // Default layered: west-side input ports are ordered by incoming edges, not JSON port order,
      // which fights our BindingNode kw row order (signature order from the LSP). Prefer model order.
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      "elk.layered.considerModelOrder.portModelOrder": "true",
    },
    children,
    edges: elkEdges,
  };

  const layouted = await elk.layout(graph);

  const posById = new Map<string, { x: number; y: number }>();
  for (const ch of layouted.children ?? []) {
    if (ch.id && ch.x != null && ch.y != null) {
      posById.set(ch.id, { x: ch.x, y: ch.y });
    }
  }

  const positioned = nodes.map((n) => {
    const p = posById.get(n.id);
    if (!p) return n;
    return {
      ...n,
      position: { x: p.x, y: p.y },
    };
  });
  return compactHorizontal ? alignCompactStacks(positioned, edges, spacing) : positioned;
}
