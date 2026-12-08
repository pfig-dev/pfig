import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from "react";
import ReactFlow, {
  applyNodeChanges,
  Background,
  Controls,
  MarkerType,
  Panel,
  type Edge,
  type Node,
  type NodeChange,
  type NodeTypes,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from "reactflow";
import "reactflow/dist/style.css";

import { BindingNode } from "./BindingNode";
import { GraphFocusBar } from "./GraphFocusBar";
import { focusGraph, type FocusDirection } from "./graphFocus";
import {
  buildGraphOverview, graphSourceUris, overviewGroupId, soloGraphOverview, type GraphOverview,
} from "./graphOverview";
import { OverviewGroupNode, type OverviewCardData } from "./OverviewGroupNode";
import {
  layoutBindingsOnly, layoutOverview, OVERVIEW_FILE_LAYOUT, selectedOverviewFile, SELECTED_FILE_Z,
} from "./overviewLayout";
import { canCollapseKwargs, estimateBindingCardSize } from "./graphNodeMetrics";
import { COLLAPSED_PROVIDER_HEIGHT, COLLAPSED_PROVIDER_INPUT, OVERVIEW_GROUP_INPUT } from "./graphBindingConstants";
import { LegendExportNode } from "./LegendExportNode";
import {
  type EdgeHoverHighlight,
  computeGlowingNodeIds,
  edgeMatchesHighlight,
  GraphHighlightContext,
} from "./graphHighlightContext";
import { GraphLegend } from "./graphLegend";
import { EDGE_STROKE_SHARED, FRESH_EDGE_DASHARRAY } from "./graphNodeTheme";
import {
  measureGraphCards,
  PFIG_MEASURE_ID_ATTR,
  waitNextPaint,
} from "./graphDomMeasure";
import { transformCompactNamespaces } from "./graphCompactNamespaces";
import { bundleBindingEdges, type BindingEdgeDetails } from "./graphEdgeBundles";
import { bindingFlowEdges, EDGE_COUNT_STYLE } from "./graphBindingFlowEdges";
import {
  applyOutputPortPositions, arrangeOutputPorts, outputHandleId, outputPortKey, outputPortMinHeight, prepareOutputPorts,
  type OutputPortPositions,
} from "./graphOutputPorts";
import { EdgeReferenceDetails } from "./EdgeReferenceDetails";
import { transformFoldValueNodes } from "./graphFoldValueNodes";
import { collectKwargPortIds, DEFAULT_GRAPH_SPACING, type GraphLayout, type GraphSpacing } from "./elkLayout";
import { FRESH_BASE_PORT, type GraphEdgeVM, type GraphNodeVM, type GraphViewModel } from "./types";
import { findNavigationNode } from "./graphNavigation";
import { anchorViewport } from "./graphViewport";
import { useNodeSingleClick } from "./useNodeSingleClick";
import "./graphExport.css";
import "./graphTheme.css";
import {
  GraphExportController,
  type GraphExportColorMode,
  type GraphExportFormat,
  type GraphExportOptions,
} from "./graphImageExport";
import { createGraphHostTransport, defaultExportOptions, type GraphWebviewState } from "./hostTransport";
import { GraphDiffActions, GraphDiffControls } from "./GraphDiffControls";
import { changedArgumentPorts, locateRemovedBranch, omittedArgumentRows, removedBranch, withRemovalOverlay } from "./graphPlanDiff";
import { CARD_ALIGNMENTS, cardAlignmentPositions, isSelectedBindingCard, keepSelectedCardsTogether, type CardAlignment } from "./graphCardSelection";
import { GraphContextMenu, type GraphMenuAnchor, type GraphMenuItem } from "./GraphContextMenu";
import {
  applyGraphLayoutPositions, parseGraphLayoutFile, remapLayoutOutputPorts, type GraphLayoutFile,
} from "./graphLayoutFile";

const nodeTypes: NodeTypes = { binding: BindingNode, sourceGroup: OverviewGroupNode, legend: LegendExportNode };
const OVERVIEW_THRESHOLD = 50;
const MAX_NODE_ZOOM = 8;
const CARD_SELECTION_KEYS = ["Shift", "Control", "Meta"];
const SOLO_ACTIONS = [
  { direction: "dependencies", label: "Solo dependencies" },
  { direction: "both", label: "Solo both directions" },
  { direction: "dependents", label: "Solo dependents" },
] as const;
const defaultFitNodeWidths = new URLSearchParams(window.location.search).get("fitNodeWidths") === "1";
type GraphView = "overview" | "bindings";
type SoloTarget = { kind: "file" | "binding"; id: string; direction: FocusDirection };

/** Shared toolbar select styling. */
const TOOLBAR_SELECT_STYLE = {
  fontSize: 11,
  minWidth: 132,
  color: "var(--pfig-fg, #ccc)",
  background: "var(--pfig-bar, #1e1e1e)",
  border: "1px solid var(--pfig-border, #444)",
  borderRadius: 4,
  padding: "2px 4px",
} as const;

type LayoutProbe = {
  nodes: Node[];
  edges: Edge[];
  gen: number;
  hiddenFileParents: ReadonlyMap<string, string> | null;
  spacing: GraphSpacing;
};

type BindingCardData = ComponentProps<typeof BindingNode>["data"];

type KwargMode = "collapsed" | "expanded";
function isGraphLayout(value: unknown): value is GraphLayout {
  return value === "horizontal" || value === "compact" || value === "vertical";
}

const MIN_SPACING = 25;
const MAX_SPACING = 250;
const SPACING_STEP = 5;
const MAX_CARD_BORDER_WIDTH = 6;
const MAX_CONNECTOR_WIDTH = 8;

function spacingPercent(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(MAX_SPACING, Math.max(MIN_SPACING, Math.round(value / SPACING_STEP) * SPACING_STEP))
    : 100;
}

function strokeWidthSetting(value: unknown, max: number, step: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(0, Math.round(value / step) * step))
    : 0;
}


type KwargDisplay = {
  isCollapsed: (node: GraphNodeVM) => boolean;
  toggle: (id: string) => void;
};

function bindingFlowNodes(
  nodes: readonly GraphNodeVM[],
  anchorId: string | null,
  kwargs: KwargDisplay,
  groupedInputs?: ReadonlySet<string>
): Node[] {
  return nodes.map((n) => {
    const kwargsCollapsed = kwargs.isCollapsed(n);
    const { width: w, height: h } = estimateBindingCardSize(n, kwargsCollapsed);
    const kwargPortIds = collectKwargPortIds(n);
    const hasGroupedInput = !kwargsCollapsed && (groupedInputs?.has(n.id) ?? false);
    let collapsedPorts: string[] | null = null;
    if (kwargsCollapsed) {
      const changedPorts = changedArgumentPorts(n);
      const { removed, notAccepted } = omittedArgumentRows(n);
      const oldPorts = new Set([...removed, ...notAccepted].map(({ port }) => `kw-${port}`));
      collapsedPorts = [
        ...kwargPortIds.filter((id) => id === `kw-${FRESH_BASE_PORT}` || (changedPorts.has(id.slice(3)) && !oldPorts.has(id))),
        COLLAPSED_PROVIDER_INPUT,
        ...oldPorts,
      ];
    }
    return {
      id: n.id,
      type: "binding",
      zIndex: 2,
      position: { x: 0, y: 0 },
      ...(n.id === anchorId ? { className: "pfig-focus-card" } : {}),
      data: {
        ...n,
        freshInstance: n.freshInstance ?? null,
        kwargPortIds: collapsedPorts ?? (hasGroupedInput ? [...kwargPortIds, OVERVIEW_GROUP_INPUT] : kwargPortIds),
        hasGroupedInput,
        kwargsCollapsed,
        estimatedWidth: w,
        estimatedHeight: h,
      },
    };
  });
}

function overviewToFlow(
  allBindings: readonly GraphNodeVM[],
  { groups, bindings, bindingParents, links }: GraphOverview,
  kwargs: KwargDisplay,
  expand: (id: string) => void,
): Pick<LayoutProbe, "nodes" | "edges"> {
  const groupIds = new Set(groups.map(({ id }) => id));
  const nodes: Node[] = [];
  for (const group of groups) {
    nodes.push({
      id: group.id,
      type: "sourceGroup",
      zIndex: group.expanded ? 1 : 2,
      className: group.expanded ? "pfig-expanded-file-frame" : undefined,
      position: { x: 0, y: 0 },
      draggable: false,
      selectable: group.expanded,
      data: {
        ...group,
        ...OVERVIEW_FILE_LAYOUT,
        expand,
      },
    });
  }
  const groupedInputs = new Set(links.filter(({ bundle }) => !bundle).map(({ target }) => target));
  for (const node of bindingFlowNodes(bindings, null, kwargs, groupedInputs)) {
    nodes.push({ ...node, parentNode: bindingParents.get(node.id)!, extent: "parent" });
  }

  const exact = links.flatMap(({ bundle, source }) => bundle ? [{ bundle, source }] : []);
  const visibleSources = new Map(exact.map(({ bundle, source }) => [bundle.edge.id, source]));
  const edges = bindingFlowEdges(allBindings, exact.map(({ bundle }) => bundle), kwargs.isCollapsed, visibleSources);
  const collapsedIds = new Set(bindings.filter(kwargs.isCollapsed).map(({ id }) => id));
  for (const { source, target, count, bundle, details, diffStatus } of links) {
    if (bundle) continue;
    const stroke = diffStatus ? `var(--pfig-diff-${diffStatus})` : EDGE_STROKE_SHARED;
    const targetHandle = collapsedIds.has(target)
      ? COLLAPSED_PROVIDER_INPUT
      : groupIds.has(target) ? "kw-__binding__" : OVERVIEW_GROUP_INPUT;
    edges.push({
      id: `bundle:${JSON.stringify(diffStatus ? [source, target, diffStatus] : [source, target])}`,
      source,
      target,
      sourceHandle: outputHandleId(target, targetHandle, "overview", diffStatus),
      targetHandle,
      markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
      label: String(count),
      ...EDGE_COUNT_STYLE,
      style: { stroke, strokeWidth: 1.5 },
      data: details,
      ariaLabel: details?.map(d => `${d.wiring}: ${d.summary}`).join("; "),
    });
  }
  return { nodes, edges };
}

const EDGE_GLOW_FILTER =
  "drop-shadow(0 0 4px rgba(140, 190, 255, 1)) drop-shadow(0 0 14px rgba(107, 158, 255, 0.7))";

function edgesWithHoverGlow(
  edges: Edge[],
  hl: EdgeHoverHighlight,
  hoveredEdgeId: string | null,
  activeFileMembers: ReadonlySet<string> | null,
  exporting: boolean,
  connectorWidth: number,
): Edge[] {
  return edges.map((e) => {
    const style = connectorWidth ? {
      ...e.style,
      strokeWidth: connectorWidth,
      ...(connectorWidth > 2 && e.style?.strokeDasharray === FRESH_EDGE_DASHARRAY
        ? { strokeDasharray: `2 ${connectorWidth + 4}` } : {}),
    } : e.style;
    const direct = !exporting && (e.selected || e.id === hoveredEdgeId);
    const connected = activeFileMembers?.has(e.source) || activeFileMembers?.has(e.target);
    if (activeFileMembers && !connected && !direct) {
      return { ...e, style, zIndex: 0, className: "pfig-background-edge" };
    }
    const glow = direct || edgeMatchesHighlight(e, hl);
    if (glow) {
      return {
        ...e,
        zIndex: direct ? 1500 : 0,
        style: {
          ...style,
          stroke: String(e.style?.stroke).startsWith("var(--pfig-diff-") ? e.style?.stroke : "rgba(212, 228, 255, 0.78)",
          strokeWidth: Math.max(Number(style?.strokeWidth) || 2, 3.5),
          filter: EDGE_GLOW_FILTER,
        },
      };
    }
    return { ...e, style, zIndex: 0 };
  });
}

function GraphSlider({ label, value, min = 0, max = 100, step = 1, pixels = false, onChange }: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  pixels?: boolean;
  onChange: (value: number) => void;
}) {
  const valueLabel = pixels ? (value === 0 ? "Default" : `${value} px`) : `${value}%`;
  return (
    <label className="pfig-graph-slider">
      {label}
      <input
        type="range"
        aria-label={label}
        aria-valuetext={valueLabel}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
      />
      <span aria-hidden="true">{valueLabel}</span>
    </label>
  );
}

function Toolbar({
  mode,
  reachableUnavailable,
  onModeChange,
  onRefresh,
  sessionTheme,
  onSessionThemeChange,
  showValueNodes,
  onShowValueNodesChange,
  kwargsMode,
  onKwargsModeChange,
  layout,
  onLayoutChange,
  cardOpacity,
  onCardOpacityChange,
  cardBorderWidth,
  onCardBorderWidthChange,
  connectorWidth,
  onConnectorWidthChange,
  spacing,
  onSpacingChange,
  onExport,
  onSaveLayout,
  onLoadLayout,
  layoutReady,
  isSolo,
  comparison,
}: {
  comparison?: React.ReactNode;
  mode: string;
  reachableUnavailable: boolean;
  onModeChange: (m: "reachable" | "all") => void;
  onRefresh: () => void;
  sessionTheme: "auto" | GraphExportColorMode;
  onSessionThemeChange: (v: "auto" | GraphExportColorMode) => void;
  showValueNodes: boolean;
  onShowValueNodesChange: (v: boolean) => void;
  kwargsMode: KwargMode;
  onKwargsModeChange: (mode: KwargMode) => void;
  layout: GraphLayout;
  onLayoutChange: (layout: GraphLayout) => void;
  cardOpacity: number;
  onCardOpacityChange: (opacity: number) => void;
  cardBorderWidth: number;
  onCardBorderWidthChange: (width: number) => void;
  connectorWidth: number;
  onConnectorWidthChange: (width: number) => void;
  spacing: GraphSpacing;
  onSpacingChange: (axis: keyof GraphSpacing, value: number) => void;
  onExport: (format: GraphExportFormat) => void;
  onSaveLayout: () => void;
  onLoadLayout: (file: File) => void;
  layoutReady: boolean;
  isSolo: boolean;
}) {
  const layoutInput = useRef<HTMLInputElement>(null);
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 12,
        padding: "6px 10px",
        borderBottom: "1px solid var(--pfig-border, #333)",
        background: "var(--pfig-bar, #1e1e1e)",
        fontSize: 12,
      }}
    >
      <span style={{ fontWeight: 600 }}>pfig graph</span>
      {comparison}
      <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ opacity: 0.88, whiteSpace: "nowrap" }}>Scope</span>
        <select
          value={mode === "reachable" ? "reachable" : "all"}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "reachable" || v === "all") {
              onModeChange(v);
            }
          }}
          aria-label="Graph scope: bindings reachable from entrypoint or all bindings"
          style={TOOLBAR_SELECT_STYLE}
        >
          <option value="reachable">From entrypoint</option>
          <option value="all">All bindings</option>
        </select>
      </label>
      <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span style={{ opacity: 0.88, whiteSpace: "nowrap" }}>Values</span>
        <select
          value={showValueNodes ? "separate" : "compact"}
          onChange={(e) => {
            const v = e.target.value;
            onShowValueNodesChange(v === "separate");
          }}
          aria-label="Value bindings: compact folded kwargs or separate value cards"
          title="Compact folds leaf value bindings into @binding = preview on kwargs and re-layouts."
          style={TOOLBAR_SELECT_STYLE}
        >
          <option value="compact">Compact</option>
          <option value="separate">Separate cards</option>
        </select>
      </label>
      <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
        Kwargs
        <select
          aria-label="Kwargs"
          value={kwargsMode}
          onChange={(e) => onKwargsModeChange(e.target.value === "expanded" ? "expanded" : "collapsed")}
          style={TOOLBAR_SELECT_STYLE}
        >
          <option value="collapsed">Collapsed</option>
          <option value="expanded">Expanded</option>
        </select>
      </label>
      <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
        Layout
        <select
          aria-label="Graph layout"
          value={layout}
          onChange={(e) => {
            const value = e.target.value;
            if (isGraphLayout(value)) onLayoutChange(value);
          }}
          style={TOOLBAR_SELECT_STYLE}
        >
          <option value="horizontal">Horizontal</option>
          <option value="compact">Compact horizontal</option>
          <option value="vertical">Compact vertical</option>
        </select>
      </label>
      <GraphSlider
        label="Horizontal spacing"
        value={spacing.horizontal}
        min={MIN_SPACING}
        max={MAX_SPACING}
        step={SPACING_STEP}
        onChange={(value) => onSpacingChange("horizontal", value)}
      />
      <GraphSlider
        label="Vertical spacing"
        value={spacing.vertical}
        min={MIN_SPACING}
        max={MAX_SPACING}
        step={SPACING_STEP}
        onChange={(value) => onSpacingChange("vertical", value)}
      />
      <GraphSlider label="Card opacity" value={cardOpacity} onChange={onCardOpacityChange} />
      <GraphSlider label="Card border thickness" value={cardBorderWidth} max={MAX_CARD_BORDER_WIDTH}
        pixels onChange={onCardBorderWidthChange} />
      <GraphSlider label="Connector thickness" value={connectorWidth} max={MAX_CONNECTOR_WIDTH}
        step={0.5} pixels onChange={onConnectorWidthChange} />
      {reachableUnavailable ? (
        <span style={{ color: "var(--pfig-warn, #c9a227)" }}>no entrypoint — showing all</span>
      ) : null}
      <div
        style={{
          marginLeft: "auto",
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "flex-end",
          alignItems: "center",
          gap: 8,
        }}
      >
        <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ opacity: 0.88, whiteSpace: "nowrap" }}>Theme</span>
          <select
            value={sessionTheme}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "auto") {
                onSessionThemeChange("auto");
              } else if (v === "light" || v === "dark") {
                onSessionThemeChange(v);
              }
            }}
            aria-label="Graph theme: follow settings or force light or dark"
            style={TOOLBAR_SELECT_STYLE}
          >
            <option value="auto">Auto (settings)</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
        <button type="button" onClick={onRefresh}>
          Refresh
        </button>
        <button type="button" onClick={() => onExport("png")}>
          Export PNG
        </button>
        <button type="button" onClick={() => onExport("svg")}
          title="Open in a browser. This SVG may appear blank in vector editors such as Inkscape.">
          Export SVG (browser only)
        </button>
        <button type="button" disabled={!layoutReady || isSolo} onClick={onSaveLayout}
          title={isSolo ? "Exit Solo to save the layout." : "Layouts are only supported in the original checkout."}>
          Save layout
        </button>
        <button type="button" disabled={!layoutReady} onClick={() => layoutInput.current?.click()}
          title="Load a layout saved for this graph in the original checkout.">Load layout</button>
        <input ref={layoutInput} type="file" accept=".json" hidden onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) onLoadLayout(file);
          event.currentTarget.value = "";
        }} />
      </div>
    </div>
  );
}

function FitView({ tick, disabled }: { tick: number; disabled: boolean }) {
  const { fitView } = useReactFlow();
  useEffect(() => {
    if (disabled) return;
    const t = setTimeout(() => fitView({ padding: 0.2, duration: 200 }), 80);
    return () => clearTimeout(t);
  }, [tick, disabled, fitView]);
  return null;
}

export function GraphApp() {
  const host = useMemo(() => createGraphHostTransport(), []);
  const [vm, setVm] = useState<GraphViewModel | null>(null);
  const [showValueNodes, setShowValueNodes] = useState(false);
  const [mode, setMode] = useState<"reachable" | "all">("reachable");
  const [{ tick: layoutTick, fit: fitLayout }, setLayoutStatus] = useState({ tick: 0, fit: false });
  const viewportRequest = useRef<{ kind: "anchor"; id: string } | { kind: "fit" | "preserve" } | null>(null);
  const [visibleRemoved, setVisibleRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const [showAllOldWires, setShowAllOldWires] = useState(false);
  const [solo, setSolo] = useState<SoloTarget | null>(null);
  const [viewChoice, setViewChoice] = useState<GraphView | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [kwargsMode, setKwargsMode] = useState<KwargMode>("collapsed");
  const [layout, setLayout] = useState<GraphLayout>("horizontal");
  const [fitNodeWidths, setFitNodeWidths] = useState(defaultFitNodeWidths);
  const [requestedLayout, setRequestedLayout] = useState<GraphLayoutFile | null>(null);
  const appliedLayout = useRef<GraphLayoutFile | null>(null);
  const [cardOpacity, setCardOpacity] = useState(100);
  const [cardBorderWidth, setCardBorderWidth] = useState(0);
  const [connectorWidth, setConnectorWidth] = useState(0);
  const [spacing, setSpacing] = useState(DEFAULT_GRAPH_SPACING);
  const [appliedSpacing, setAppliedSpacing] = useState(DEFAULT_GRAPH_SPACING);
  const [kwargOverrides, setKwargOverrides] = useState<ReadonlySet<string>>(() => new Set());
  const kwargs = useMemo<KwargDisplay>(() => ({
    isCollapsed: (n) => canCollapseKwargs(n) && ((kwargsMode === "collapsed") !== kwargOverrides.has(n.id)),
    toggle: (id) => {
      viewportRequest.current = { kind: "anchor", id };
      setKwargOverrides((prev) => {
        const next = new Set(prev);
        if (!next.delete(id)) next.add(id);
        return next;
      });
    },
  }), [kwargsMode, kwargOverrides]);
  const collapseGroup = useCallback((id: string) => {
    viewportRequest.current = { kind: "anchor", id };
    setSolo((prev) => prev?.kind === "file" && prev.id === id ? null : prev);
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);
  const { fitView, getViewport, setViewport } = useReactFlow();
  const [navigationTarget, setNavigationTarget] = useState<{ id: string; fill?: boolean; frameIds?: string[] } | null>(null);
  const [revealedValueId, setRevealedValueId] = useState<string | null>(null);
  const navigationLayoutTick = useRef<number | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const handleNodesChange = useCallback((changes: NodeChange[]) => {
    if (!changes.some(({ type }) => type === "select")) {
      onNodesChange(changes);
      return;
    }
    setNodes((current) => {
      const next = applyNodeChanges(changes, current);
      if (!next.some(isSelectedBindingCard)) return next;
      // React Flow skips dragging a child of a selected frame, even when the frame is fixed.
      return next.map((node) => node.type === "sourceGroup" && node.selected ? { ...node, selected: false } : node);
    });
  }, [onNodesChange, setNodes]);
  const expandGroup = useCallback((id: string) => {
    viewportRequest.current = { kind: "anchor", id };
    setNodes((prev) => prev.map((node) => {
      const selected = node.id === id;
      return Boolean(node.selected) === selected ? node : { ...node, selected };
    }));
    setExpandedGroups((prev) => new Set(prev).add(id));
  }, [setNodes]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<BindingEdgeDetails[]>([]);
  const [edgeHighlight, setEdgeHighlight] = useState<EdgeHoverHighlight>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [exportingImage, setExportingImage] = useState(false);
  const [contextMenu, setContextMenu] = useState<GraphMenuAnchor | null>(null);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const [uiColorMode, setUiColorMode] = useState<GraphExportColorMode>(
    host.defaultColorMode
  );
  /** null = follow extension / `pfig.graph.colorMode` (and editor theme when applicable). */
  const [sessionThemeOverride, setSessionThemeOverride] = useState<
    GraphExportColorMode | null
  >(null);
  const [captureColorMode, setCaptureColorMode] = useState<GraphExportColorMode | null>(null);
  const sessionThemeOverrideRef = useRef<GraphExportColorMode | null>(null);
  sessionThemeOverrideRef.current = sessionThemeOverride;

  const baseDisplayColorMode = sessionThemeOverride ?? uiColorMode;
  const effectiveColorMode = captureColorMode ?? baseDisplayColorMode;

  const runExportRef = useRef<((opts: GraphExportOptions) => Promise<void>) | null>(null);
  const nodesRef = useRef<Node[]>(nodes);
  nodesRef.current = nodes;
  const vmRef = useRef<GraphViewModel | null>(vm);
  vmRef.current = vm;
  const exportLockRef = useRef(false);
  const savedOutputPositions = useRef<OutputPortPositions>({});
  const moveOutputPort = useCallback((nodeId: string, portId: string, position: number | null, commit: boolean) => {
    if (exportLockRef.current) return;
    const graph = vmRef.current?.entryFileUri ?? "";
    const key = outputPortKey(graph, nodeId, portId);
    const next = { ...savedOutputPositions.current };
    if (position === null) delete next[key];
    else next[key] = position;
    savedOutputPositions.current = next;
    setNodes((current) => current.map((node) =>
      node.id === nodeId ? applyOutputPortPositions(node, next, graph) : node
    ));
    if (commit) host.setState({ ...host.getState(), outputPortPositions: next });
  }, [host, setNodes]);
  const alignDraggedCards = useCallback(() => {
    setNodes((current) => arrangeOutputPorts(current, edges, savedOutputPositions.current, vmRef.current?.entryFileUri ?? ""));
  }, [edges, setNodes]);
  const graphMountRef = useRef<HTMLDivElement | null>(null);
  const measureLayerRef = useRef<HTMLDivElement | null>(null);
  const layoutGenerationRef = useRef(0);
  const [layoutProbe, setLayoutProbe] = useState<LayoutProbe | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);

  const alignSelectedCards = useCallback((side: CardAlignment) => {
    if (exportLockRef.current) return;
    setNodes((current) => {
      const positions = cardAlignmentPositions(current, side);
      if (!positions) return current;
      const aligned = current.map((node) => {
        const position = positions.get(node.id);
        return !position || (position.x === node.position.x && position.y === node.position.y) ? node : { ...node, position };
      });
      return arrangeOutputPorts(aligned, edges, savedOutputPositions.current, vmRef.current?.entryFileUri ?? "");
    });
  }, [edges, setNodes]);

  useLayoutEffect(() => {
    const s = host.getState();
    savedOutputPositions.current = s?.outputPortPositions ?? {};
    if (typeof s?.showValueNodes === "boolean") {
      setShowValueNodes(s.showValueNodes);
    } else if (typeof s?.foldValueNodes === "boolean") {
      setShowValueNodes(!s.foldValueNodes);
    }
    if (isGraphLayout(s?.layout)) setLayout(s.layout);
    if (typeof s?.cardOpacity === "number" && Number.isFinite(s.cardOpacity)) {
      setCardOpacity(Math.min(100, Math.max(0, Math.round(s.cardOpacity))));
    }
    setCardBorderWidth(strokeWidthSetting(s?.cardBorderWidth, MAX_CARD_BORDER_WIDTH, 1));
    setConnectorWidth(strokeWidthSetting(s?.connectorWidth, MAX_CONNECTOR_WIDTH, 0.5));
    if (s?.spacing) {
      const saved = {
        horizontal: spacingPercent(s.spacing.horizontal),
        vertical: spacingPercent(s.spacing.vertical),
      };
      setSpacing(saved);
      setAppliedSpacing(saved);
    }
    if (s && "exactNamespaceGraph" in s) {
      const { exactNamespaceGraph: _removed, ...rest } = s as GraphWebviewState & {
        exactNamespaceGraph?: boolean;
      };
      host.setState(rest);
    }
  }, [host]);

  useEffect(() => {
    if (spacing === appliedSpacing) return;
    const timer = setTimeout(() => setAppliedSpacing(spacing), 120);
    return () => clearTimeout(timer);
  }, [spacing, appliedSpacing]);

  const compactProposed = useMemo(() => vm && transformCompactNamespaces(vm, true), [vm]);
  const compactVm = useMemo(() => {
    if (!vm || (!visibleRemoved.size && !showAllOldWires)) return compactProposed;
    return transformCompactNamespaces(withRemovalOverlay(vm, visibleRemoved, showAllOldWires), true);
  }, [vm, compactProposed, visibleRemoved, showAllOldWires]);
  const defaultView = (compactProposed?.nodes.length ?? 0) >= OVERVIEW_THRESHOLD ? "overview" : "bindings";
  const focusId = solo?.kind === "binding" ? solo.id : null;
  const fileSolo = solo?.kind === "file" ? solo : null;
  const fileId = fileSolo?.id ?? null;
  const soloDirection = solo?.direction ?? null;
  const focusNode = focusId && compactVm?.ok ? findNavigationNode(compactVm.nodes, focusId) : null;
  const anchorId = focusNode?.id ?? null;
  const baseView = viewChoice ?? defaultView;
  const overview = anchorId === null && baseView === "overview";
  const sourceUris = useMemo(() => compactVm ? graphSourceUris(compactVm) : [], [compactVm]);

  const foldedVm = useMemo(
    () => compactVm && transformFoldValueNodes(compactVm, !showValueNodes, anchorId ?? revealedValueId),
    [compactVm, showValueNodes, anchorId, revealedValueId]
  );
  const displayVm = useMemo(
    () => foldedVm && anchorId && soloDirection ? focusGraph(foldedVm, anchorId, soloDirection) : foldedVm,
    [foldedVm, anchorId, soloDirection]
  );
  const fullOverview = useMemo(
    () => overview && displayVm ? buildGraphOverview(displayVm, expandedGroups, sourceUris) : null,
    [overview, displayVm, expandedGroups, sourceUris]
  );
  const overviewGraph = useMemo(
    () => fullOverview && displayVm && fileSolo
      ? soloGraphOverview(fullOverview, displayVm, fileSolo.id, fileSolo.direction)
      : fullOverview,
    [fullOverview, displayVm, fileSolo]
  );
  const soloedFileId = overviewGraph !== fullOverview ? fileId : null;
  const layoutScope = useMemo(
    () => ({ vm, overview, anchorId, soloedFileId, soloDirection, layout }),
    [vm, overview, anchorId, soloedFileId, soloDirection, layout]
  );
  const lastLayoutScope = useRef<typeof layoutScope | null>(null);

  useEffect(() => {
    if (fullOverview && fileId !== null && soloedFileId === null) setSolo(null);
  }, [fullOverview, fileId, soloedFileId]);

  useEffect(() => {
    if (focusId !== null && compactVm?.ok && anchorId === null) setSolo(null);
  }, [focusId, compactVm, anchorId]);

  const changeSolo = useCallback((target: SoloTarget | null, toggle = false) => {
    viewportRequest.current = null;
    setNavigationTarget(null);
    setEdgeHighlight(null);
    setHoveredEdgeId(null);
    setSolo((current) =>
      toggle && current?.kind === target?.kind && current?.id === target?.id &&
        current?.direction === target?.direction ? null : target
    );
  }, []);

  const expandRemovalGroups = useCallback((items: readonly GraphNodeVM[]) => {
    if (baseView !== "overview") return;
    setExpandedGroups((current) => new Set([...current, ...items.map(overviewGroupId)]));
  }, [baseView]);

  const locateRemoval = useCallback((id: string) => {
    if (!vm?.diff) return;
    const branch = locateRemovedBranch(vm.diff, id);
    if (!branch.size) return;
    const visible = new Set([...visibleRemoved, ...branch]);
    const overlay = withRemovalOverlay(vm, visible, showAllOldWires);
    const frame = new Set(branch);
    for (const e of overlay.edges) {
      if (e.diffStatus === "removed" && branch.has(e.source)) frame.add(e.target);
    }
    changeSolo(null);
    setVisibleRemoved(visible);
    expandRemovalGroups(overlay.nodes.filter((n) => frame.has(n.id)));
    setNavigationTarget({ id, frameIds: [...frame] });
  }, [vm, visibleRemoved, showAllOldWires, changeSolo, expandRemovalGroups]);

  const hideRemoval = useCallback((id: string) => {
    if (!vm?.diff) return;
    const branch = removedBranch(vm.diff, id);
    viewportRequest.current = { kind: "preserve" };
    setNavigationTarget(null);
    setVisibleRemoved((current) => new Set([...current].filter((key) => !branch.has(key))));
  }, [vm]);

  const showRemovals = useCallback(() => {
    if (!vm?.diff) return;
    viewportRequest.current = { kind: "preserve" };
    setNavigationTarget(null);
    const visible = new Set(vm.diff.baseOnlyNodes.map((n) => n.id));
    const overlay = withRemovalOverlay(vm, visible, true);
    const relevant = new Set(visible);
    for (const edge of overlay.edges) {
      if (edge.diffStatus === "removed") {
        relevant.add(edge.source);
        relevant.add(edge.target);
      }
    }
    expandRemovalGroups(overlay.nodes.filter((n) => relevant.has(n.id)));
    setVisibleRemoved(visible);
    setShowAllOldWires(true);
  }, [vm, expandRemovalGroups]);

  const hideRemovals = useCallback(() => {
    viewportRequest.current = { kind: "preserve" };
    setNavigationTarget(null);
    setVisibleRemoved(new Set());
    setShowAllOldWires(false);
  }, []);
  const diffActions = useMemo(() => ({
    locate: locateRemoval,
    hide: hideRemoval,
    removedIds: new Set(vm?.diff?.baseOnlyNodes.map((n) => n.id)),
  }), [locateRemoval, hideRemoval, vm]);

  const setAllFilesExpanded = (expanded: boolean) => {
    changeSolo(null);
    viewportRequest.current = { kind: "fit" };
    setExpandedGroups(new Set(expanded ? fullOverview?.groups.map(({ id }) => id) : []));
  };

  const soloBinding = useCallback(
    (id: string) => changeSolo({ kind: "binding", id, direction: "dependencies" }), [changeSolo]
  );
  const toggleBindingSolo = useCallback(
    (id: string, direction: FocusDirection) => changeSolo({ kind: "binding", id, direction }, true), [changeSolo]
  );
  const toggleFileSolo = useCallback((id: string, direction: FocusDirection, expanded: boolean) => {
    if (!expanded) expandGroup(id);
    changeSolo({ kind: "file", id, direction }, true);
  }, [changeSolo, expandGroup]);

  const openContextMenu = useCallback((event: ReactMouseEvent, node?: Node) => {
    if (exportLockRef.current || layoutProbe || !(event.currentTarget instanceof HTMLElement)) return;
    const current = nodesRef.current;
    const selectedCards = current.filter(isSelectedBindingCard);
    const cardUnderSelection = node ? undefined : document.elementsFromPoint(event.clientX, event.clientY)
      .find((element) => element.matches(".react-flow__node-binding"))?.getAttribute("data-id");
    const card = node ?? selectedCards.find(({ id }) => id === cardUnderSelection);
    const items: GraphMenuItem[] = [];
    let note: string | undefined;
    if (selectedCards.length >= 2 && (!node || isSelectedBindingCard(node))) {
      const align = CARD_ALIGNMENTS.map((side) => ({
        label: `Align ${side}`,
        disabled: cardAlignmentPositions(current, side) === null,
        action: () => alignSelectedCards(side),
      }));
      items.push(...align);
      if (align.some(({ disabled }) => disabled)) note = "Unavailable alignments would move cards outside their file frames.";
    }
    if (card?.type === "binding") {
      const binding = card.data as BindingCardData;
      if (canCollapseKwargs(binding)) items.push({
        label: binding.kwargsCollapsed ? "Expand arguments" : "Collapse arguments",
        action: () => kwargs.toggle(card.id),
      });
      items.push(...SOLO_ACTIONS.map(({ direction, label }) => ({
        label,
        checked: card.id === anchorId && direction === soloDirection,
        action: () => toggleBindingSolo(card.id, direction),
      })));
    } else if (card?.type === "sourceGroup") {
      const { expanded } = card.data as OverviewCardData;
      items.push({
        label: expanded ? "Collapse file" : "Expand file",
        action: () => expanded ? collapseGroup(card.id) : expandGroup(card.id),
      });
      items.push(...SOLO_ACTIONS.map(({ direction, label }) => ({
        label,
        checked: card.id === fileSolo?.id && direction === fileSolo.direction,
        action: () => toggleFileSolo(card.id, direction, expanded),
      })));
    }
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({ x: event.clientX, y: event.clientY, focus: event.currentTarget, items, note });
  }, [layoutProbe, alignSelectedCards, kwargs, anchorId, soloDirection, toggleBindingSolo, fileSolo, collapseGroup, expandGroup, toggleFileSolo]);

  const isSolo = anchorId !== null || soloedFileId !== null;
  useEffect(() => {
    if (!isSolo) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (event.target instanceof Element && event.target.closest(".pfig-output-port")) return;
      if (graphMountRef.current?.querySelector(".pfig-node-menu:popover-open")) return;
      event.preventDefault();
      event.stopPropagation();
      changeSolo(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [changeSolo, isSolo]);

  const setShowValueNodesPersisted = useCallback(
    (next: boolean) => {
      setShowValueNodes(next);
      setRevealedValueId(null);
      const prev = host.getState() ?? {};
      const { foldValueNodes: _drop, exactNamespaceGraph: _dropNs, ...rest } = prev as GraphWebviewState & {
        exactNamespaceGraph?: boolean;
      };
      host.setState({ ...rest, showValueNodes: next });
    },
    [host]
  );

  const setHighlight = useCallback((h: EdgeHoverHighlight) => {
    setEdgeHighlight(h);
  }, []);

  const activeFile = useMemo(
    () => overview && !exportingImage ? selectedOverviewFile(nodes) : null,
    [overview, exportingImage, nodes]
  );

  const boundedNodes = useMemo(() => overview ? keepSelectedCardsTogether(nodes) : nodes, [nodes, overview]);
  const displayNodes = useMemo(() => activeFile ? boundedNodes.map((node) => {
    if (node.id === activeFile.id) {
      return {
        ...node,
        zIndex: SELECTED_FILE_Z.panel,
        className: [node.className, "pfig-active-file"].filter(Boolean).join(" "),
      };
    }
    return activeFile.members.has(node.id) ? { ...node, zIndex: SELECTED_FILE_Z.binding } : node;
  }) : boundedNodes, [boundedNodes, activeFile]);

  const displayEdges = useMemo(
    () => edgesWithHoverGlow(edges, edgeHighlight, hoveredEdgeId, activeFile?.members ?? null, exportingImage, connectorWidth),
    [edges, edgeHighlight, hoveredEdgeId, activeFile, exportingImage, connectorWidth]
  );

  const inspectedEdge = useMemo(() =>
    edges.find((edge) => edge.id === hoveredEdgeId && edge.data) ??
    edges.find((edge) => edge.selected && edge.data),
    [edges, hoveredEdgeId]
  );

  const glowingNodeIds = useMemo(
    () => computeGlowingNodeIds(edges, edgeHighlight, hoveredEdgeId),
    [edges, edgeHighlight, hoveredEdgeId]
  );

  const highlightCtx = useMemo(
    () => ({ setHighlight, glowingNodeIds }),
    [setHighlight, glowingNodeIds]
  );

  useEffect(() => {
    if (!displayVm || (requestedLayout !== appliedLayout.current && requestedLayout?.mode !== displayVm.mode)) {
      return;
    }
    closeContextMenu();
    const gen = ++layoutGenerationRef.current;
    setLayoutError(null);
    const elements = overviewGraph
      ? overviewToFlow(displayVm.nodes, overviewGraph, kwargs, expandGroup)
      : {
        nodes: bindingFlowNodes(displayVm.nodes, anchorId, kwargs),
        edges: bindingFlowEdges(displayVm.nodes, bundleBindingEdges(displayVm.edges), kwargs.isCollapsed),
      };
    const hiddenFileParents = overviewGraph ? null
      : new Map(displayVm.nodes.map((node) => [node.id, overviewGroupId(node)]));
    const vertical = layout === "vertical";
    const routed = prepareOutputPorts(elements.nodes, elements.edges, vertical);
    const probeNodes = fitNodeWidths || vertical
      ? routed.nodes.map((node) => ({ ...node, data: { ...node.data, fitWidth: fitNodeWidths, vertical } }))
      : routed.nodes;
    setLayoutProbe({ nodes: probeNodes, edges: routed.edges, gen, hiddenFileParents, spacing: appliedSpacing });
  }, [displayVm, anchorId, overviewGraph, kwargs, expandGroup, layout, appliedSpacing, fitNodeWidths, requestedLayout, closeContextMenu]);

  useEffect(() => {
    if (!layoutProbe) {
      return;
    }
    const { nodes: baseNodes, edges: le, gen } = layoutProbe;
    let cancelled = false;

    void (async () => {
      await waitNextPaint();
      if (cancelled || gen !== layoutGenerationRef.current) {
        return;
      }

      const measurePorts = layout !== "vertical";
      let measured = measureGraphCards(measureLayerRef.current, measurePorts);
      if (measured.size === 0 && baseNodes.length > 0) {
        await waitNextPaint();
        if (cancelled || gen !== layoutGenerationRef.current) {
          return;
        }
        measured = measureGraphCards(measureLayerRef.current, measurePorts);
      }
      if (cancelled || gen !== layoutGenerationRef.current) {
        return;
      }

      // Compact stubs share a height; cards with inline deltas keep their measured height.
      const isCompactStub = (node: Node<BindingCardData>) => layout !== "compact" && !fitNodeWidths && node.type === "binding" &&
        node.data.kwargsCollapsed && node.data.diff?.status !== "modified" &&
        outputPortMinHeight(node.data.outputPorts?.length ?? 0) <= COLLAPSED_PROVIDER_HEIGHT;
      const collapsedHeight = baseNodes.reduce((height, node) =>
        isCompactStub(node) ? Math.max(height, measured.get(node.id)?.height ?? node.data.estimatedHeight) : height, 0
      );
      const merged = baseNodes.map((node) => {
        const size = measured.get(node.id);
        // Single-line labels can make a binding wider than the default card width.
        const estimatedWidth = size && (fitNodeWidths || node.type === "binding") ? size.width : node.data.estimatedWidth;
        if (isCompactStub(node)) {
          const portOffset = (collapsedHeight - (size?.height ?? node.data.estimatedHeight)) / 2;
          return { ...node, data: {
            ...node.data, estimatedWidth, estimatedHeight: collapsedHeight, collapsedHeight,
            layoutPortYs: size?.portYs && new Map([...size.portYs].map(([handle, y]) => [handle, y + portOffset])),
          } };
        }
        return {
          ...node,
          data: {
            ...node.data,
            estimatedWidth,
            estimatedHeight: size?.height ?? node.data.estimatedHeight,
            layoutPortYs: size?.portYs,
          },
        };
      });

      const { hiddenFileParents, spacing: graphSpacing } = layoutProbe;
      const laid = hiddenFileParents
        ? await layoutBindingsOnly(merged, le, hiddenFileParents, fitNodeWidths, layout, graphSpacing)
        : await layoutOverview(merged, le, fitNodeWidths, layout, graphSpacing);
      if (cancelled || gen !== layoutGenerationRef.current) {
        return;
      }
      const request = viewportRequest.current;
      viewportRequest.current = null;
      const fit = request?.kind !== "preserve" &&
        (request?.kind === "fit" || lastLayoutScope.current !== layoutScope);
      lastLayoutScope.current = layoutScope;
      if (!fit && request?.kind === "anchor") {
        const viewport = getViewport();
        const anchored = anchorViewport(viewport, nodesRef.current, laid, request.id);
        if (anchored !== viewport) void setViewport(anchored);
      }

      const graph = vmRef.current?.entryFileUri ?? "";
      let positioned = laid;
      if (requestedLayout && requestedLayout !== appliedLayout.current && requestedLayout.mode === vmRef.current?.mode) {
        positioned = applyGraphLayoutPositions(laid, requestedLayout.positions);
        savedOutputPositions.current = remapLayoutOutputPorts(requestedLayout.outputPortPositions, "", graph);
        appliedLayout.current = requestedLayout;
      }
      positioned = arrangeOutputPorts(positioned, le, savedOutputPositions.current, graph);
      setNodes((current) => {
        const selected = new Set(current.filter((node) => node.selected).map((node) => node.id));
        return positioned.map((node) => node.type === "binding" ? {
          ...node,
          data: { ...node.data, moveOutputPort },
          selected: selected.has(node.id),
        } : selected.has(node.id) && node.selectable !== false ? { ...node, selected: true } : node);
      });
      setEdges(le);
      setLayoutProbe((p) => (p !== null && p.gen === gen ? null : p));
      setLayoutStatus(({ tick }) => ({ tick: tick + 1, fit }));
      host.postMessage({ type: "layoutDone" });
    })().catch((error: unknown) => {
      if (cancelled || gen !== layoutGenerationRef.current) return;
      viewportRequest.current = null;
      setLayoutError(`Could not arrange graph: ${error instanceof Error ? error.message : String(error)}`);
      setLayoutProbe(null);
    });

    return () => {
      cancelled = true;
    };
  }, [host, layout, layoutProbe, layoutScope, fitNodeWidths, requestedLayout, getViewport, setViewport, setEdges, setNodes, moveOutputPort]);

  useEffect(() => {
    const dispose = host.onMessage((msg) => {
      if (msg?.type === "exportPng") {
        const exportDpi =
          typeof msg.exportDpi === "number" && msg.exportDpi > 0
            ? msg.exportDpi
            : 300;
        const exportMaxEdgePx =
          typeof msg.exportMaxEdgePx === "number" && msg.exportMaxEdgePx >= 256
            ? msg.exportMaxEdgePx
            : 8192;
        const fromExtension: GraphExportColorMode =
          msg.colorMode === "light" ? "light" : "dark";
        const colorMode: GraphExportColorMode =
          sessionThemeOverrideRef.current ?? fromExtension;
        void runExportRef.current?.({
          format: "png",
          exportDpi,
          exportMaxEdgePx,
          colorMode,
        });
        return;
      }
      if (msg?.type === "graphColorMode") {
        setUiColorMode(msg.colorMode === "light" ? "light" : "dark");
        return;
      }
      if (msg?.type === "graphData") {
        const payload = msg.payload as GraphViewModel;
        setUiColorMode(msg.colorMode === "light" ? "light" : "dark");
        setVm(payload);
        const available = new Set(payload.diff?.baseOnlyNodes.map((n) => n.id));
        setVisibleRemoved((current) => new Set([...current].filter((id) => available.has(id))));
        if (!payload.diff) setShowAllOldWires(false);
        if (payload.mode === "all" || payload.mode === "reachable") {
          setMode(payload.mode === "reachable" ? "reachable" : "all");
        }
      }
    });
    host.ready();
    return dispose;
  }, [host]);

  useEffect(() => {
    if (!navigationTarget || layoutProbe) return;
    const { id: requested, fill, frameIds = [requested] } = navigationTarget;
    const id = findNavigationNode(compactVm?.nodes ?? [], requested)?.id ?? requested;
    if (!nodes.some((n) => n.id === id)) return;
    navigationLayoutTick.current = layoutTick;
    // Let React Flow measure newly expanded cards before fitting the target.
    const timer = setTimeout(() => {
      setNodes((current) => current.map((n) => ({ ...n, selected: n.id === id && n.selectable !== false })));
      const targets = frameIds.map((nodeId) => ({ id: findNavigationNode(compactVm?.nodes ?? [], nodeId)?.id ?? nodeId }));
      void fitView({ nodes: targets, padding: 0.2, duration: 250, maxZoom: fill ? MAX_NODE_ZOOM : 2 });
      setNavigationTarget(null);
    }, 80);
    return () => clearTimeout(timer);
  }, [navigationTarget, nodes, layoutProbe, layoutTick, fitView, setNodes, compactVm]);

  const singleNodeClick = useNodeSingleClick();
  const onNodeClick = useCallback(
    (event: React.MouseEvent, node: Node) => {
      if (node.type !== "binding" || !compactVm || event.shiftKey || event.ctrlKey || event.metaKey) return;
      const element = event.target instanceof Element ? event.target : null;
      if (element?.closest(".react-flow__handle, .pfig-diff-action")) return;
      const reference = element?.closest<HTMLElement>("[data-graph-target]")?.dataset.graphTarget;
      if (!reference && node.data.kwargsCollapsed) {
        const expand = Boolean(element?.closest(".pfig-provider-expand"));
        singleNodeClick(event, () => {
          if (expand || nodesRef.current.filter(isSelectedBindingCard).length < 2) kwargs.toggle(node.id);
        });
        return;
      }
      const targetId = reference ?? node.id;
      const target = findNavigationNode(compactVm.nodes, targetId);
      if (!target) return;
      if (node.data.diff?.status !== "removed" && target.diff?.status !== "removed" && host.canRevealSource()) {
        const definition = target.activeDefinition;
        if (definition) {
          const reveal = () => host.reveal(definition.uri, definition.range);
          if (reference) reveal();
          else singleNodeClick(event, () => {
            if (nodesRef.current.filter(isSelectedBindingCard).length < 2) reveal();
          });
        }
        return;
      }
      if (!reference) return; // Selection does not navigate.

      viewportRequest.current = null;
      const groupId = overviewGroupId(target);
      // If the target is outside the current Solo view, return to the full graph.
      const exitBindingSolo = anchorId !== null && !displayVm?.nodes.some((n) => n.id === target.id);
      const exitFileSolo = soloedFileId !== null && !overviewGraph?.groups.some(({ id }) => id === groupId);
      if (exitBindingSolo || exitFileSolo) changeSolo(null);

      if (overview || (exitBindingSolo && baseView === "overview")) {
        setExpandedGroups((current) => current.has(groupId) ? current : new Set(current).add(groupId));
      }
      if (!foldedVm?.nodes.some((n) => n.id === target.id)) {
        setRevealedValueId(target.id);
      }
      setNavigationTarget({ id: target.id });
    },
    [host, compactVm, overview, anchorId, displayVm, soloedFileId, overviewGraph, changeSolo, baseView, foldedVm, singleNodeClick, kwargs]
  );

  const onNodeDoubleClick = useCallback((event: ReactMouseEvent, node: Node) => {
    if (node.type !== "binding" && node.type !== "sourceGroup") return;
    if (event.target instanceof Element &&
      event.target.closest("[data-graph-target], .react-flow__handle, .pfig-diff-action")) return;
    viewportRequest.current = null;
    setNavigationTarget({ id: node.id, fill: true });
  }, []);

  const onModeChange = useCallback(
    (m: "reachable" | "all") => {
      changeSolo(null);
      setRevealedValueId(null);
      setMode(m);
      host.requestGraph(m);
    },
    [host, changeSolo]
  );

  const onRefresh = useCallback(() => {
    host.requestGraph(mode);
  }, [host, mode]);

  const onExport = useCallback((format: GraphExportFormat) => {
    const colorMode = sessionThemeOverrideRef.current ?? uiColorMode;
    void runExportRef.current?.(defaultExportOptions(format, colorMode));
  }, [uiColorMode]);

  const onSaveLayout = () => {
    const file: GraphLayoutFile = {
      version: 1, mode, view: baseView, layout, spacing, fitNodeWidths, cardOpacity,
      ...(cardBorderWidth ? { cardBorderWidth } : {}),
      ...(connectorWidth ? { connectorWidth } : {}),
      theme: sessionThemeOverride, showValueNodes, kwargsMode,
      kwargOverrides: [...kwargOverrides], expandedGroups: [...expandedGroups],
      positions: Object.fromEntries(nodes.map(({ id, position }) => [id, position])),
      outputPortPositions: remapLayoutOutputPorts(savedOutputPositions.current, vm?.entryFileUri ?? "", ""),
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2) + "\n"], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "pfig-layout.json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const onLoadLayout = async (file: File) => {
    let saved: GraphLayoutFile;
    try {
      saved = parseGraphLayoutFile(await file.text());
    } catch {
      window.alert("Could not load this Pfig graph layout file.");
      return;
    }
    if (saved.mode !== mode) onModeChange(saved.mode);
    else changeSolo(null);
    setRevealedValueId(null);
    setViewChoice(saved.view);
    setExpandedGroups(new Set(saved.expandedGroups));
    setLayout(saved.layout);
    setFitNodeWidths(saved.fitNodeWidths);
    const nextSpacing = {
      horizontal: spacingPercent(saved.spacing.horizontal), vertical: spacingPercent(saved.spacing.vertical),
    };
    setSpacing(nextSpacing);
    setAppliedSpacing(nextSpacing);
    setCardOpacity(saved.cardOpacity);
    setCardBorderWidth(strokeWidthSetting(saved.cardBorderWidth, MAX_CARD_BORDER_WIDTH, 1));
    setConnectorWidth(strokeWidthSetting(saved.connectorWidth, MAX_CONNECTOR_WIDTH, 0.5));
    setSessionThemeOverride(saved.theme);
    setShowValueNodes(saved.showValueNodes);
    setKwargsMode(saved.kwargsMode);
    setKwargOverrides(new Set(saved.kwargOverrides));
    viewportRequest.current = { kind: "fit" };
    setRequestedLayout(saved);
  };

  const clearEdgeHighlights = useCallback(() => {
    setEdgeHighlight(null);
    setHoveredEdgeId(null);
  }, []);

  /**
   * Pointer leave on nodes/edges is not reliable when the cursor moves quickly (events can be
   * skipped or reordered). Sync highlight state to what is actually under the pointer.
   */
  useEffect(() => {
    let raf = 0;
    let cx = 0;
    let cy = 0;

    const flush = () => {
      raf = 0;
      if (exportLockRef.current) {
        return;
      }
      const top = document.elementFromPoint(cx, cy);
      // The file body is translucent. Skip its surface and wrapper, but stop at
      // actual cards, headers, and controls that cover the edge.
      const fileSurface = ".pfig-overview-card--expanded, .pfig-expanded-file-frame";
      const target = top?.matches(fileSurface)
        ? document.elementsFromPoint(cx, cy).find((el) => !el.matches(fileSurface))
        : top;
      // Elevating an edge moves it to another SVG, so hit-test instead of using mouseleave.
      const edge = target?.closest(".react-flow__edge");
      const testId = edge?.getAttribute("data-testid");
      setHoveredEdgeId(testId?.startsWith("rf__edge-") ? testId.slice("rf__edge-".length) : null);
      if (!target?.closest(".react-flow__node")) setEdgeHighlight(null);
    };

    const onMove = (e: PointerEvent) => {
      cx = e.clientX;
      cy = e.clientY;
      if (raf === 0) {
        raf = requestAnimationFrame(flush);
      }
    };

    const onBlur = () => {
      setEdgeHighlight(null);
      setHoveredEdgeId(null);
    };

    document.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("pointermove", onMove);
      window.removeEventListener("blur", onBlur);
      if (raf !== 0) cancelAnimationFrame(raf);
    };
  }, []);

  const error = vm && !vm.ok ? vm.error : layoutError;
  const loadingMessage = vm === null
    ? "Loading graph…"
    : vm.ok && layoutTick === 0 && !layoutError ? "Arranging graph…" : null;

  return (
    <div
      className={`pfig-graph-root pfig-graph-root--${effectiveColorMode}${fitNodeWidths ? " pfig-fit-node-widths" : ""}`}
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100vh",
        width: "100%",
        "--pfig-card-opacity": cardOpacity / 100,
        "--pfig-card-border-width": cardBorderWidth ? `${cardBorderWidth}px` : undefined,
        "--pfig-card-structural-border": cardBorderWidth ? "transparent" : undefined,
        "--pfig-connector-width": connectorWidth ? `${connectorWidth}px` : undefined,
      } as CSSProperties}
    >
      <Toolbar
        comparison={vm?.diff ? <GraphDiffControls diff={vm.diff} visible={visibleRemoved}
          showingAll={showAllOldWires} show={showRemovals} hide={hideRemovals} locate={locateRemoval} /> : undefined}
        mode={mode}
        reachableUnavailable={vm?.reachableUnavailable ?? false}
        onModeChange={onModeChange}
        onRefresh={onRefresh}
        sessionTheme={sessionThemeOverride === null ? "auto" : sessionThemeOverride}
        onSessionThemeChange={(v) => {
          setSessionThemeOverride(v === "auto" ? null : v);
        }}
        showValueNodes={showValueNodes}
        onShowValueNodesChange={setShowValueNodesPersisted}
        kwargsMode={kwargsMode}
        onKwargsModeChange={(mode) => {
          setKwargsMode(mode);
          setKwargOverrides(new Set());
        }}
        layout={layout}
        onLayoutChange={(next) => {
          if (exportLockRef.current) return;
          viewportRequest.current = { kind: "fit" };
          setLayout(next);
          host.setState({ ...host.getState(), layout: next });
        }}
        cardOpacity={cardOpacity}
        onCardOpacityChange={(next) => {
          if (exportLockRef.current) return;
          setCardOpacity(next);
          host.setState({ ...host.getState(), cardOpacity: next });
        }}
        cardBorderWidth={cardBorderWidth}
        onCardBorderWidthChange={(next) => {
          if (exportLockRef.current) return;
          setCardBorderWidth(next);
          host.setState({ ...host.getState(), cardBorderWidth: next });
        }}
        connectorWidth={connectorWidth}
        onConnectorWidthChange={(next) => {
          if (exportLockRef.current) return;
          setConnectorWidth(next);
          host.setState({ ...host.getState(), connectorWidth: next });
        }}
        spacing={spacing}
        onSpacingChange={(axis, value) => {
          if (exportLockRef.current) return;
          const next = { ...spacing, [axis]: value };
          setSpacing(next);
          host.setState({ ...host.getState(), spacing: next });
        }}
        onExport={onExport}
        onSaveLayout={onSaveLayout}
        onLoadLayout={onLoadLayout}
        isSolo={isSolo}
        layoutReady={vm?.ok === true && mode === vm.mode && layoutTick > 0 && !layoutProbe && !exportingImage}
      />
      {vm?.ok ? (
        <GraphFocusBar
          nodes={compactVm?.nodes ?? []}
          anchorLabel={focusNode?.primaryPathId ?? anchorId}
          onFocus={soloBinding}
          viewControls={(
            <>
              <label>
                View{" "}
                <select
                  value={baseView}
                  onChange={(e) => {
                    const view = e.target.value === "overview" ? "overview" : "bindings";
                    changeSolo(null);
                    setViewChoice(view);
                  }}
                >
                  <option value="overview">Overview</option>
                  <option value="bindings">Bindings only</option>
                </select>
              </label>
              {overviewGraph?.openGroups.length ? (
                <select
                  aria-label="Collapse a group"
                  value=""
                  onChange={(e) => collapseGroup(e.target.value)}
                >
                  <option value="" disabled>Collapse…</option>
                  {overviewGraph.openGroups.map(({ id, label }) => (
                    <option key={id} value={id}>{label}</option>
                  ))}
                </select>
              ) : null}
              {fullOverview ? (
                <>
                  <button
                    type="button"
                    title="Expand all files"
                    disabled={!isSolo && !fullOverview.groups.some((group) => !group.expanded)}
                    onClick={() => setAllFilesExpanded(true)}
                  >
                    Expand all
                  </button>
                  <button
                    type="button"
                    title="Collapse all files"
                    disabled={expandedGroups.size === 0}
                    onClick={() => setAllFilesExpanded(false)}
                  >
                    Collapse all
                  </button>
                </>
              ) : null}
            </>
          )}
        />
      ) : null}
      {error ? (
        <div role="alert" style={{ padding: 8, background: "#5a1d1d", color: "#fcc" }}>{error}</div>
      ) : null}
      <div
        ref={graphMountRef}
        className={exportingImage ? "pfig-graph-exporting" : undefined}
        style={{ flex: 1, position: "relative" }}
        onPointerLeave={(e) => {
          const rt = e.relatedTarget;
          if (rt instanceof Node && e.currentTarget.contains(rt)) return;
          clearEdgeHighlights();
        }}
      >
        {loadingMessage ? (
          <div className="pfig-graph-loading" role="status">
            <span className="pfig-graph-spinner" aria-hidden="true" />
            {loadingMessage}
          </div>
        ) : null}
        <GraphDiffActions.Provider value={diffActions}>
        <GraphHighlightContext.Provider value={highlightCtx}>
          {layoutProbe ? (
            <div
              ref={measureLayerRef}
              aria-hidden
              style={{
                position: "fixed",
                left: -20000,
                top: 0,
                visibility: "hidden",
                pointerEvents: "none",
                width: 480,
              }}
            >
              {layoutProbe.nodes.map((node) => (
                <div key={node.id} {...{ [PFIG_MEASURE_ID_ATTR]: node.id }}>
                  {node.type === "sourceGroup"
                    ? <OverviewGroupNode data={node.data as OverviewCardData} measureWidth={fitNodeWidths} />
                    : <BindingNode data={node.data as BindingCardData} measureWidth={fitNodeWidths} />}
                </div>
              ))}
            </div>
          ) : null}
          <ReactFlow
            nodes={displayNodes}
            edges={displayEdges}
            elevateNodesOnSelect={!overview}
            nodesDraggable={!exportingImage}
            nodeDragThreshold={3}
            multiSelectionKeyCode={CARD_SELECTION_KEYS}
            deleteKeyCode={null}
            onNodesChange={handleNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeClick={onNodeClick}
            onNodeContextMenu={openContextMenu}
            onSelectionContextMenu={(event) => openContextMenu(event)}
            onNodeDoubleClick={onNodeDoubleClick}
            onNodeDragStop={alignDraggedCards}
            onSelectionDragStop={alignDraggedCards}
            zoomOnDoubleClick={false}
            onPaneClick={clearEdgeHighlights}
            nodeTypes={nodeTypes}
            minZoom={0.05}
            maxZoom={MAX_NODE_ZOOM}
            proOptions={{ hideAttribution: true }}
            defaultEdgeOptions={{ interactionWidth: 22 }}
          >
            {exportingImage ? null : (
              <Background
                gap={16}
                color={effectiveColorMode === "light" ? "#bbb" : "#444"}
              />
            )}
            {exportingImage ? null : <Controls />}
            {!exportingImage && inspectedEdge?.data ? (
              <EdgeReferenceDetails details={inspectedEdge.data} selected={Boolean(inspectedEdge.selected)} />
            ) : null}
            {!exportingImage ? (
              <Panel position="bottom-right">
                <GraphLegend overview={overview} />
              </Panel>
            ) : null}
            <FitView
              tick={layoutTick}
              disabled={!fitLayout || !!layoutProbe || navigationTarget !== null || navigationLayoutTick.current === layoutTick}
            />
            <GraphExportController
              runExportRef={runExportRef}
              setNodes={setNodes}
              vmRef={vmRef}
              vscode={host}
              clearHighlights={clearEdgeHighlights}
              setExportingImage={setExportingImage}
              setCaptureColorMode={setCaptureColorMode}
              exportLockRef={exportLockRef}
              overview={overview}
            />
          </ReactFlow>
          {contextMenu && !exportingImage ? (
            <GraphContextMenu anchor={contextMenu} onClose={closeContextMenu} />
          ) : null}
        </GraphHighlightContext.Provider>
        </GraphDiffActions.Provider>
      </div>
    </div>
  );
}
