import type { Edge, Node } from "reactflow";
import { describe, expect, it } from "vitest";

import { layoutNodeSize } from "./elkLayout";
import { layoutBindingsOnly, layoutOverview, OVERVIEW_FILE_LAYOUT, OVERVIEW_HEADER_HEIGHT, selectedOverviewFile } from "./overviewLayout";

function node(id: string, width: number, height: number, parentNode?: string): Node {
  return {
    id, parentNode, position: { x: 0, y: 0 },
    data: { estimatedWidth: width, estimatedHeight: height, kwargPortIds: ["kw-__binding__"] },
  };
}

describe("selectedOverviewFile", () => {
  const data = node("file:data", 260, 76);
  const read = node("read", 280, 90, data.id);
  const write = node("write", 280, 90, data.id);
  const train = node("file:train", 260, 76);
  const run = node("run", 280, 90, train.id);
  const select = (ids: string[]) => [data, train, read, write, run].map((n) => ({
    ...n, selected: ids.includes(n.id),
  }));

  it("activates the full file from either its header or any of its children", () => {
    const active = { id: data.id, members: new Set([data.id, read.id, write.id]) };
    expect(selectedOverviewFile(select([data.id]))).toEqual(active);
    expect(selectedOverviewFile(select([read.id, write.id]))).toEqual(active);
  });

  it("does not raise collapsed files or ambiguous multi-file selections", () => {
    expect(selectedOverviewFile(select([]))).toBeNull();
    expect(selectedOverviewFile([{ ...train, selected: true }])).toBeNull();
    expect(selectedOverviewFile(select([read.id, run.id]))).toBeNull();
  });
});

describe("layoutOverview", () => {
  it("right-aligns independent cards stacked in the same overview column", async () => {
    const group = node("file:config", 260, 76);
    const [, first, , second] = await layoutOverview([
      group,
      node("short", 80, 64, group.id),
      node("other", 120, 80, group.id),
      node("wide", 170, 90, group.id),
    ], [], true);
    expect(first.position.x + layoutNodeSize(first).width).toBe(second.position.x + layoutNodeSize(second).width);
    expect(second.position.y).toBeGreaterThan(first.position.y + layoutNodeSize(first).height);
  });

  it("keeps unrelated bindings in the same columns when their heights change", async () => {
    const run = (first: number, second: number) => layoutOverview([
      node("file:readers", 260, 76),
      node("lake", 280, first, "file:readers"),
      node("nvidia", 280, second, "file:readers"),
    ], []);
    const [, lake, nvidia] = await run(64, 700);
    const [, tallerLake, shorterNvidia] = await run(700, 64);
    expect(lake.position.x).toBeLessThan(nvidia.position.x);
    expect(tallerLake.position).toEqual(lake.position);
    expect(shorterNvidia.position).toEqual(nvidia.position);
  });
  it("keeps connected sibling order when one card expands", async () => {
    const ids = ["lake", "ous", "us"];
    const links = ids.map((id) => ({ id, source: "source", target: id }));
    const layout = async (lakeHeight: number) => {
      const laid = await layoutOverview([
        node("file:assets", 260, 76),
        node("source", 280, 64, "file:assets"),
        ...ids.map((id) => node(id, 280, id === "lake" ? lakeHeight : 64, "file:assets")),
      ], links);
      const column = laid.filter(({ id }) => ids.includes(id)).sort((a, b) => a.position.y - b.position.y);
      expect(new Set(column.map(({ position }) => position.x)).size).toBe(1);
      for (let i = 1; i < column.length; i++) {
        const prev = column[i - 1];
        expect(column[i].position.y).toBeGreaterThanOrEqual(prev.position.y + layoutNodeSize(prev).height);
      }
      return column.map(({ id }) => id);
    };
    expect(await layout(240)).toEqual(await layout(64));
  });

  it("contains bindings and lays out files using the expanded bounds", async () => {
    const nodes = [
      node("file:data", 260, 76), node("file:train", 260, 76),
      node("read", 280, 90, "file:data"), node("filter", 280, 150, "file:data"),
    ];
    const edges: Edge[] = [
      { id: "inner", source: "read", target: "filter" },
      { id: "outer", source: "filter", target: "file:train" },
    ];
    const [data, train, read, filter] = await layoutOverview(nodes, edges);
    expect([data.id, train.id, read.id, filter.id]).toEqual(nodes.map(({ id }) => id));
    expect(read.position.x).toBeLessThan(filter.position.x);
    const bounds = layoutNodeSize(data);
    for (const child of [read, filter]) {
      const size = layoutNodeSize(child);
      expect(child.parentNode).toBe(data.id);
      expect(child.position.x).toBeGreaterThan(0);
      expect(child.position.y).toBeGreaterThan(OVERVIEW_HEADER_HEIGHT);
      expect(child.position.x + size.width).toBeLessThan(bounds.width);
      expect(child.position.y + size.height).toBeLessThan(bounds.height);
    }
    expect(train.position.x).toBeGreaterThan(data.position.x + bounds.width);
  });

  it("reserves room for wrapped headers and differently sized connected cards", async () => {
    const group = "file:config";
    const cards = [
      node("source", 78, 64, group),
      node("tall", 280, 340, group),
      node("short", 92, 64, group),
    ];
    const [file, source, tall, short] = await layoutOverview(
      [node(group, 260, 160), ...cards],
      [
        { id: "one", source: "source", target: "tall" },
        { id: "two", source: "source", target: "short" },
      ],
      true,
    );
    const bounds = layoutNodeSize(file);
    for (const card of [source, tall, short]) {
      const { width, height } = layoutNodeSize(card);
      expect(card.position.y).toBeGreaterThan(160);
      expect(card.position.x + width).toBeLessThan(bounds.width);
      expect(card.position.y + height).toBeLessThan(bounds.height);
    }
    const [upper, lower] = [tall, short].sort((a, b) => a.position.y - b.position.y);
    expect(lower.position.y).toBeGreaterThanOrEqual(upper.position.y + layoutNodeSize(upper).height);
  });
});

describe("layoutBindingsOnly", () => {
  it.each(["horizontal", "compact", "vertical"] as const)(
    "scales horizontal and vertical gaps in %s layout", async (layout) => {
      const bindings = ["source", "first", "second", "target"].map((id) => node(id, 100, 60));
      const edges = [["source", "first"], ["source", "second"], ["first", "target"], ["second", "target"]]
        .map(([source, target], i) => ({ id: String(i), source, target }));
      const parents = new Map(bindings.map(({ id }) => [id, "file:config"]));
      const gaps = async (horizontal: number, vertical: number) => {
        const [source, first, second] = await layoutBindingsOnly(
          bindings, edges, parents, true, layout, { horizontal, vertical },
        );
        for (const card of [source, first, second]) {
          expect(layoutNodeSize(card)).toEqual({ width: 100, height: 60 });
        }
        return layout === "vertical" ? {
          x: Math.abs(first.position.x - second.position.x) - 100,
          y: first.position.y - (source.position.y + 60),
        } : {
          x: first.position.x - (source.position.x + 100),
          y: Math.abs(first.position.y - second.position.y) - 60,
        };
      };
      const standard = await gaps(100, 100);
      const wider = await gaps(200, 100);
      const taller = await gaps(100, 200);
      expect(wider.x).toBeGreaterThan(standard.x);
      expect(taller.y).toBeGreaterThan(standard.y);
      expect(wider.y).toBeCloseTo(standard.y);
      expect(taller.x).toBeCloseTo(standard.x);
    },
  );

  it("applies both spacing axes to an independent card grid", async () => {
    const bindings = ["one", "two", "three", "four"].map((id) => node(id, 100, 60));
    const parents = new Map(bindings.map(({ id }) => [id, "file:config"]));
    const [first, second, third] = await layoutBindingsOnly(
      bindings, [], parents, true, "compact", { horizontal: 200, vertical: 50 },
    );
    expect(second.position.x - first.position.x - 100).toBe(32);
    expect(third.position.y - first.position.y - 60).toBe(8);
  });

  it("uses the actual input row to line up a single-use dependency", async () => {
    const input = node("input", 100, 80);
    const consumer = node("consumer", 200, 150);
    input.data.layoutPortYs = new Map([["out", 24]]);
    consumer.data.layoutPortYs = new Map([["kw-workers", 112]]);
    const edges = [
      { id: "workers", source: "input", sourceHandle: "out", target: "consumer", targetHandle: "kw-workers" },
    ];
    const parents = new Map([["input", "file:config"], ["consumer", "file:config"]]);
    const [source, target] = await layoutBindingsOnly([input, consumer], edges, parents, true, "compact");
    expect(source.position.y + 24).toBeCloseTo(target.position.y + 112);
    expect(target.position.x - (source.position.x + 100)).toBeLessThan(52);
  });

  it.each(["horizontal", "compact"] as const)("aligns dependency stacks on the right in %s layout", async (layout) => {
    const bindings = [
      node("source", 100, 64), node("narrow", 80, 160), node("wide", 170, 64), node("target", 100, 64),
    ];
    const edges = [
      { id: "one", source: "source", target: "narrow" },
      { id: "two", source: "source", target: "wide" },
      { id: "three", source: "narrow", target: "target" },
      { id: "four", source: "wide", target: "target" },
    ];
    const parents = new Map(bindings.map(({ id }) => [id, "file:config"]));
    const [source, narrow, wide, target] = await layoutBindingsOnly(bindings, edges, parents, true, layout);
    const right = (n: Node) => n.position.x + layoutNodeSize(n).width;
    expect(right(narrow)).toBe(right(wide));
    expect(right(source)).toBeLessThan(wide.position.x);
    expect(right(wide)).toBeLessThan(target.position.x);
    const [upper, lower] = [narrow, wide].sort((a, b) => a.position.y - b.position.y);
    expect(lower.position.y).toBeGreaterThan(upper.position.y + layoutNodeSize(upper).height);
  });

  it("tightens dependency layers in compact mode and stacks them in vertical mode", async () => {
    const bindings = [node("source", 100, 50), node("target", 160, 120)];
    const edges = [{ id: "link", source: "source", target: "target" }];
    const parents = new Map(bindings.map(({ id }) => [id, "file:config"]));
    const [source, target] = await layoutBindingsOnly(bindings, edges, parents);
    const [compactSource, compactTarget] = await layoutBindingsOnly(bindings, edges, parents, true, "compact");
    const [verticalSource, verticalTarget] = await layoutBindingsOnly(bindings, edges, parents, true, "vertical");

    expect(compactTarget.position.x).toBeGreaterThan(compactSource.position.x + 100);
    expect(compactTarget.position.x - compactSource.position.x).toBeLessThan(target.position.x - source.position.x);
    expect(verticalTarget.position.y).toBeGreaterThan(verticalSource.position.y + 50);
    expect(Math.abs(verticalTarget.position.x - verticalSource.position.x)).toBeLessThan(100);
  });

  it("uses expanded Overview positions without file nodes or parent constraints", async () => {
    const files = ["file:data", "file:train", "group:unlocated"].map((id) => ({
      ...node(id, 0, 0), data: OVERVIEW_FILE_LAYOUT,
    }));
    const bindings = [
      node("source", 280, 90), node("reader", 280, 340), node("train", 280, 100),
      node("other", 280, 80), node("external", 280, 80),
    ];
    const parents = new Map([
      ["source", files[0].id], ["reader", files[0].id], ["train", files[1].id],
      ["other", files[1].id], ["external", files[2].id],
    ]);
    const edges = [
      { id: "internal", source: "source", target: "reader" },
      { id: "cross-file", source: "reader", target: "train" },
      { id: "external-input", source: "external", target: "train" },
    ];
    const grouped = bindings.map((child) => ({
      ...child, parentNode: parents.get(child.id), extent: "parent" as const,
    }));
    const placed = await layoutOverview([...files, ...grouped], edges);
    const flat = await layoutBindingsOnly(bindings, edges, parents);
    expect(flat.map(({ id }) => id)).toEqual(bindings.map(({ id }) => id));
    for (const binding of flat) {
      const { position, parentNode } = placed.find(({ id }) => id === binding.id)!;
      const { position: file } = placed.find(({ id }) => id === parentNode)!;
      expect(binding.position).toEqual({ x: file.x + position.x, y: file.y + position.y });
      expect(binding.parentNode).toBeUndefined();
      expect(binding.extent).toBeUndefined();
    }
  });
});
