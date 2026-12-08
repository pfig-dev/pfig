import { createContext, useContext } from "react";

/** Which edges to emphasize in the graph (glow). */
export type EdgeHoverHighlight =
  | { kind: "source"; nodeId: string; handle?: string }
  | { kind: "sink"; nodeId: string; port: string }
  | null;

export const GraphHighlightContext = createContext<{
  setHighlight: (h: EdgeHoverHighlight) => void;
  /** Endpoints of every currently glowing edge (hover on edge, source zone, or sink row). */
  glowingNodeIds: ReadonlySet<string>;
} | null>(null);

type EdgeEnd = {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
};

export function computeGlowingNodeIds(
  edges: readonly EdgeEnd[],
  hl: EdgeHoverHighlight,
  hoveredEdgeId: string | null
): ReadonlySet<string> {
  const s = new Set<string>();
  if (hoveredEdgeId) {
    const e = edges.find((x) => x.id === hoveredEdgeId);
    if (e) {
      s.add(e.source);
      s.add(e.target);
    }
  }
  if (hl?.kind === "source") {
    s.add(hl.nodeId);
    for (const e of edges) {
      if (edgeMatchesHighlight(e, hl)) s.add(e.target);
    }
  }
  if (hl?.kind === "sink") {
    s.add(hl.nodeId);
    for (const e of edges) {
      if (edgeMatchesHighlight(e, hl)) s.add(e.source);
    }
  }
  return s;
}

export function useGraphHighlight() {
  return useContext(GraphHighlightContext);
}

/** targetHandle is `kw-<targetPort>` from the view model. */
export function portFromTargetHandle(handle: string | null | undefined): string | null {
  if (!handle || !handle.startsWith("kw-")) return null;
  return handle.slice("kw-".length);
}

export function edgeMatchesHighlight(
  edge: EdgeEnd,
  hl: EdgeHoverHighlight
): boolean {
  if (!hl) return false;
  if (hl.kind === "source") return edge.source === hl.nodeId && (!hl.handle || edge.sourceHandle === hl.handle);
  return edge.target === hl.nodeId && portFromTargetHandle(edge.targetHandle) === hl.port;
}
