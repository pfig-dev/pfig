import { memo } from "react";

import { folderAccentExamples, folderAccentStyle } from "./graphFolderColors";
import { EdgeSample, NodeSwatch } from "./graphLegend";
import { GRAPH_LEGEND, type NodeVisualKind } from "./graphNodeTheme";
import { OVERVIEW_LEGEND } from "./graphOverview";

export type ExportLegendData = {
  maxWidth: number;
  overview: boolean;
  nodeKinds: ReadonlySet<NodeVisualKind>;
  edgeStrokes: ReadonlySet<string>;
};

export const LegendExportNode = memo(function LegendExportNode({ data }: { data: ExportLegendData }) {
  return (
    <aside className="pfig-export-legend" aria-label="Legend" style={{ maxWidth: data.maxWidth }}>
      {GRAPH_LEGEND.nodes.filter(({ key }) => data.nodeKinds.has(key)).map((item) => (
        <span className="pfig-export-legend-item" key={item.key}>
          <NodeSwatch palette={item.palette} /><span>{item.label}</span>
        </span>
      ))}
      {GRAPH_LEGEND.edges.filter(({ stroke }) => data.edgeStrokes.has(stroke)).map((item) => (
        <span className="pfig-export-legend-item" key={item.key}>
          <EdgeSample stroke={item.stroke} dashed={item.dashed} /><span>{item.label}</span>
        </span>
      ))}
      {data.overview ? (
        <span className="pfig-export-legend-item">
          <span
            className="pfig-folder-accent pfig-folder-swatch"
            style={folderAccentStyle(folderAccentExamples[0])}
            aria-hidden
          />
          <span>Stripe and fill mark the folder. {OVERVIEW_LEGEND}</span>
        </span>
      ) : null}
    </aside>
  );
});
