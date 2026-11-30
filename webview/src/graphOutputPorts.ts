import type { Edge, Node } from "reactflow";

const PORT_MARGIN = 9;
const PORT_GAP = 12;
const MANUAL_WEIGHT = 64;

export type OutputPort = {
  id: string;
  label: string;
  automaticPosition: number;
  position: number;
};

export type OutputPortPositions = Readonly<Record<string, number>>;

type OutputCardData = {
  outputPorts?: readonly OutputPort[];
  estimatedHeight: number;
  layoutPortYs?: ReadonlyMap<string, number>;
};

export const outputHandleId = (
  target: string, handle: string, kind: string | null, diffStatus: string | undefined,
) => `out-${JSON.stringify([target, handle, kind, diffStatus])}`;

export const isOutputHandle = (id: string) => id === "out" || id.startsWith("out-");

export const outputPortKey = (graph: string, nodeId: string, portId: string) =>
  JSON.stringify([graph, nodeId, portId]);

export function outputPortMinHeight(count: number): number {
  return count > 1 ? PORT_MARGIN * 2 + (count - 1) * PORT_GAP : 0;
}

export function prepareOutputPorts(
  nodes: Node[], edges: Edge[], vertical: boolean,
): { nodes: Node[]; edges: Edge[] } {
  const bindingIds = new Set(vertical ? [] : nodes.filter((node) => node.type === "binding").map(({ id }) => id));
  const byNode = new Map<string, { id: string; label: string }[]>();
  const routed = edges.map((edge) => {
    if (!bindingIds.has(edge.source) || !edge.sourceHandle) return { ...edge, sourceHandle: "out" };
    const ports = byNode.get(edge.source) ?? [];
    ports.push({ id: edge.sourceHandle, label: edge.ariaLabel ?? edge.target });
    byNode.set(edge.source, ports);
    return edge;
  });
  return {
    nodes: nodes.map((node) => {
      const ports = byNode.get(node.id);
      if (!ports) return node;
      const outputPorts = ports.map((port, i) => {
        const position = (i + 1) / (ports.length + 1);
        return { ...port, automaticPosition: position, position };
      });
      return { ...node, data: { ...node.data, outputPorts } };
    }),
    edges: routed,
  };
}

/** Least-squares placement with fixed order, a minimum gap, and room at both ends. */
function fitPositions(desired: readonly { y: number; weight: number }[], height: number): number[] {
  const margin = Math.min(PORT_MARGIN, height / 2);
  const gap = Math.min(PORT_GAP, (height - 2 * margin) / Math.max(1, desired.length - 1));
  const bottom = height - margin - (desired.length - 1) * gap;
  // Removing the gap reduces this to a nondecreasing sequence. Pool adjacent
  // positions whenever their means are out of order, then reinsert the gaps.
  const groups: { start: number; weight: number; sum: number }[] = [];
  for (const [i, { y, weight }] of desired.entries()) {
    const group = { start: i, weight, sum: (y - i * gap) * weight };
    while (groups.length) {
      const prev = groups[groups.length - 1];
      if (prev.sum / prev.weight <= group.sum / group.weight) break;
      group.start = prev.start;
      group.weight += prev.weight;
      group.sum += prev.sum;
      groups.pop();
    }
    groups.push(group);
  }
  const positions: number[] = [];
  for (const [i, group] of groups.entries()) {
    const y = Math.max(margin, Math.min(bottom, group.sum / group.weight));
    const end = groups[i + 1]?.start ?? desired.length;
    for (let j = group.start; j < end; j++) positions.push((y + j * gap) / height);
  }
  return positions;
}

export function applyOutputPortPositions(
  node: Node<OutputCardData>, saved: OutputPortPositions, graph: string,
): Node<OutputCardData> {
  const { outputPorts, estimatedHeight } = node.data;
  if (!outputPorts?.length) return node;
  const height = node.height ?? estimatedHeight;
  const desired = outputPorts.map((port) => {
    const manual = saved[outputPortKey(graph, node.id, port.id)];
    const moved = Number.isFinite(manual);
    return {
      port,
      y: (moved ? Math.min(1, Math.max(0, manual)) : port.automaticPosition) * height,
      weight: moved ? MANUAL_WEIGHT : 1,
    };
  }).sort((a, b) => a.y - b.y || a.port.automaticPosition - b.port.automaticPosition);
  const fitted = fitPositions(desired, height);
  // Return the original element order so moving past another port keeps DOM focus.
  const byId = new Map(desired.map(({ port }, i) => [port.id, fitted[i]]));
  if (outputPorts.every((port) => port.position === byId.get(port.id))) return node;
  const ports = outputPorts.map((port) => ({ ...port, position: byId.get(port.id)! }));
  return { ...node, data: { ...node.data, outputPorts: ports } };
}

export function arrangeOutputPorts(
  nodes: Node<OutputCardData>[], edges: Edge[], saved: OutputPortPositions, graph: string,
): Node<OutputCardData>[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const absoluteY = (node: Node) => node.position.y + (byId.get(node.parentNode ?? "")?.position.y ?? 0);
  const targets = new Map<string, Map<string, number>>();
  for (const { source, sourceHandle, target, targetHandle } of edges) {
    const sourceNode = byId.get(source);
    const targetNode = byId.get(target);
    if (!sourceHandle || !sourceNode?.data.outputPorts || !targetNode) continue;
    const targetY = (targetHandle ? targetNode.data.layoutPortYs?.get(targetHandle) : undefined)
      ?? targetNode.data.estimatedHeight / 2;
    const ys = targets.get(source) ?? new Map<string, number>();
    ys.set(sourceHandle, absoluteY(targetNode) + targetY - absoluteY(sourceNode));
    targets.set(source, ys);
  }
  return nodes.map((node) => {
    const ports = node.data.outputPorts;
    if (!ports) return node;
    if (ports.length === 1) return applyOutputPortPositions({
      ...node, data: { ...node.data, outputPorts: [{ ...ports[0], automaticPosition: 0.5 }] },
    }, saved, graph);
    const height = node.height ?? node.data.estimatedHeight;
    const ys = targets.get(node.id);
    const ordered = ports.map((port) => ({
      port, y: ys?.get(port.id) ?? height / 2, weight: 1,
    })).sort((a, b) => a.y - b.y || a.port.id.localeCompare(b.port.id));
    const fitted = fitPositions(ordered, height);
    const byId = new Map(ordered.map(({ port }, i) => [port.id, fitted[i]]));
    return applyOutputPortPositions({
      ...node,
      data: { ...node.data, outputPorts: ports.map((port) => ({ ...port, automaticPosition: byId.get(port.id)! })) },
    }, saved, graph);
  });
}
