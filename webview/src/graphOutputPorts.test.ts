import type { Edge, Node } from "reactflow";
import { describe, expect, it } from "vitest";
import {
  applyOutputPortPositions, arrangeOutputPorts, outputHandleId, outputPortKey, outputPortMinHeight, prepareOutputPorts,
} from "./graphOutputPorts";

const card = (id: string, y: number, height: number, parentNode?: string): Node => ({
  id, type: "binding", position: { x: 0, y }, parentNode, data: {
    estimatedHeight: height,
    layoutPortYs: new Map([["kw-input", 10]]),
  },
});
const edge = (target: string): Edge => ({
  id: target, source: "source", target, targetHandle: "kw-input",
  sourceHandle: outputHandleId(target, "kw-input", "shared", undefined),
});
const portYs = (node: Node): number[] => node.data.outputPorts.map(({ position }: { position: number }) => position);

describe("output ports", () => {
  it("aligns separate wires with their measured input heights across file groups", () => {
    const root = { ...card("root", 100, 200), type: "sourceGroup" };
    const { nodes, edges } = prepareOutputPorts([
      card("source", 15, 100, "root"), root, card("lower", 180, 40), card("upper", 35, 40, "root"),
    ], [edge("lower"), edge("upper")], false);
    expect(portYs(arrangeOutputPorts(nodes, edges, {}, "")[0])).toEqual([0.75, 0.3]);
  });

  it("fits densely connected cards without overlapping or clipping ports", () => {
    const count = 12;
    const height = outputPortMinHeight(count);
    const targets = Array.from({ length: count }, (_, i) => card(`t${i}`, 30, 40));
    const { nodes, edges } = prepareOutputPorts([card("source", 0, height), ...targets],
      targets.map(({ id }) => edge(id)), false);
    const source = arrangeOutputPorts(nodes, edges, {}, "")[0];
    const pixels = portYs(source).map((y) => y * height).sort((a, b) => a - b);
    expect(pixels[0]).toBeCloseTo(9);
    expect(pixels.at(-1)).toBeCloseTo(height - 9);
    for (let i = 1; i < pixels.length; i++) expect(pixels[i] - pixels[i - 1]).toBeCloseTo(12);
  });

  it("moves one wire past another and can restore the automatic positions", () => {
    const { nodes, edges } = prepareOutputPorts([
      card("source", 0, 100), card("upper", 10, 40), card("lower", 60, 40),
    ], [edge("upper"), edge("lower")], false);
    const [source] = arrangeOutputPorts(nodes, edges, {}, "file");
    const key = outputPortKey("file", source.id, edges[0].sourceHandle!);
    const moved = applyOutputPortPositions(source, { [key]: 0.85 }, "file");
    expect(portYs(source)).toEqual([0.2, 0.7]);
    expect(portYs(moved)).toEqual([0.85, 0.7]);
    expect(portYs(applyOutputPortPositions(moved, {}, "file"))).toEqual(portYs(source));
  });

  it("keeps a single wire centered and preserves bottom outputs in the vertical layout", () => {
    const nodes = [card("source", 0, 100), card("upper", 0, 40)];
    const edges = [edge("upper")];
    const horizontal = prepareOutputPorts(nodes, edges, false);
    expect(portYs(arrangeOutputPorts(horizontal.nodes, horizontal.edges, {}, "")[0])).toEqual([0.5]);
    const vertical = prepareOutputPorts(nodes, edges, true);
    expect(vertical.edges[0].sourceHandle).toBe("out");
    expect(vertical.nodes[0].data.outputPorts).toBeUndefined();
  });
});
