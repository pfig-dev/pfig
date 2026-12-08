import type { Node } from "reactflow";
import { describe, expect, it } from "vitest";
import { cardAlignmentPositions, keepSelectedCardsTogether } from "./graphCardSelection";

const card = (id: string, x: number, y: number, width: number, parentNode?: string): Node => ({
  id, type: "binding", data: {}, position: { x, y }, width, height: 40, selected: true, parentNode,
  extent: parentNode ? "parent" : undefined,
});
const frame = (id: string, x: number, width: number): Node => ({
  id, type: "sourceGroup", data: {}, position: { x, y: 20 }, width, height: 150,
});

describe("aligning selected cards", () => {
  it("uses the measured widths of selected cards and ignores other cards", () => {
    const nodes = [card("a", 50, 10, 110), card("b", 95, 80, 20), { ...card("c", 10, 150, 300), selected: false }];
    expect(cardAlignmentPositions(nodes, "left")).toEqual(new Map([["a", { x: 50, y: 10 }], ["b", { x: 50, y: 80 }]]));
    expect(cardAlignmentPositions(nodes, "right")).toEqual(new Map([["a", { x: 50, y: 10 }], ["b", { x: 140, y: 80 }]]));
  });

  it("uses the measured heights for top and bottom alignment, preserving horizontal positions", () => {
    const nodes = [card("a", 50, 10, 110), { ...card("b", 95, 80, 20), height: 65 }];
    expect(cardAlignmentPositions(nodes, "top")).toEqual(new Map([["a", { x: 50, y: 10 }], ["b", { x: 95, y: 10 }]]));
    expect(cardAlignmentPositions(nodes, "bottom")).toEqual(new Map([["a", { x: 50, y: 105 }], ["b", { x: 95, y: 80 }]]));
  });

  it("aligns in graph coordinates within the available space in each frame", () => {
    const nodes = [frame("f1", 100, 160), frame("f2", 220, 100), card("a", 20, 10, 30, "f1"), card("b", 60, 80, 20, "f2")];
    expect(cardAlignmentPositions(nodes, "left")).toEqual(new Map([["a", { x: 120, y: 10 }], ["b", { x: 0, y: 80 }]]));
    expect(cardAlignmentPositions(nodes, "right")).toEqual(new Map([["a", { x: 130, y: 10 }], ["b", { x: 20, y: 80 }]]));
    nodes[1].position.x = 270;
    expect(cardAlignmentPositions(nodes, "right")).toBeNull();
  });

  it("respects vertical frame boundaries and disables alignments with no common edge", () => {
    const upper = frame("f1", 100, 160);
    const lower = { ...frame("f2", 220, 100), position: { x: 220, y: 100 } };
    const nodes = [upper, lower, card("a", 20, 10, 30, "f1"), { ...card("b", 60, 70, 20, "f2"), height: 70 }];
    expect(cardAlignmentPositions(nodes, "top")).toEqual(new Map([["a", { x: 20, y: 80 }], ["b", { x: 60, y: 0 }]]));
    expect(cardAlignmentPositions(nodes, "bottom")).toEqual(new Map([["a", { x: 20, y: 110 }], ["b", { x: 60, y: 0 }]]));
    lower.position.y = 170;
    expect(cardAlignmentPositions(nodes, "top")).toBeNull();
    expect(cardAlignmentPositions(nodes, "bottom")).toBeNull();
  });
});

describe("moving selected cards", () => {
  it("gives every selected card the same range of motion inside its frame", () => {
    const nodes = [frame("f", 100, 180), card("a", 20, 10, 80, "f"), card("b", 70, 80, 50, "f")];
    const [, a, b] = keepSelectedCardsTogether(nodes);
    expect(a.extent).toEqual([[0, 0], [160, 80]]);
    expect(b.extent).toEqual([[50, 70], [180, 150]]);
    expect(nodes[1].extent).toBe("parent");
  });
});
