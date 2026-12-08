import { useLayoutEffect } from "react";
import { Handle, Position, useUpdateNodeInternals } from "reactflow";

import { folderAccentStyle } from "./graphFolderColors";
import type { OverviewGroup } from "./graphOverview";
import { useNodeSingleClick } from "./useNodeSingleClick";
import { DiffTotals } from "./GraphDiffControls";

export type OverviewCardData = OverviewGroup & {
  estimatedWidth: number;
  estimatedHeight: number;
  vertical?: boolean;
  expand: (groupId: string) => void;
};

export function OverviewGroupNode({ id: nodeId, data, measureWidth = false }: {
  id?: string; data: OverviewCardData; measureWidth?: boolean;
}) {
  const {
    id, label, kind, entryFile, expanded, cardCount, overrideCount, expand,
  } = data;
  const updateNodeInternals = useUpdateNodeInternals();
  useLayoutEffect(() => {
    if (nodeId) updateNodeInternals(nodeId);
  }, [nodeId, data.vertical, expanded, updateNodeInternals]);
  const singleClick = useNodeSingleClick();
  const split = label.lastIndexOf("/");
  const directory = split < 0 ? "" : label.slice(0, split);
  const name = label.slice(split + 1);
  const appearance = {
    width: measureWidth ? "max-content" : data.estimatedWidth,
    maxWidth: measureWidth ? data.estimatedWidth : undefined,
    height: measureWidth ? undefined : data.estimatedHeight,
    ...(data.folderAccent ? folderAccentStyle(data.folderAccent) : {}),
  };
  return (
    <div
      className={`pfig-overview-card${data.folderAccent ? " pfig-folder-accent" : ""}${expanded ? " pfig-overview-card--expanded" : ""}`}
      data-kind={kind}
      data-entry-file={entryFile || undefined}
      style={appearance}
    >
      {expanded && <span className="pfig-card-border" aria-hidden />}
      {!expanded && <Handle type="target" position={data.vertical ? Position.Top : Position.Left} id="kw-__binding__" />}
      <div
        className={expanded ? "pfig-overview-header" : "pfig-overview-summary nodrag nopan"}
        title={label}
        onClick={expanded ? undefined : (event) => singleClick(event, () => expand(id))}
      >
        {!expanded && <span className="pfig-card-border" aria-hidden />}
        {directory && <strong className="pfig-overview-directory" title={`${directory}/`}>{directory}/</strong>}
        <div className="pfig-node-title">
          {expanded ? (
            <strong className="pfig-overview-name" title={label}>{name}</strong>
          ) : (
            <button
              className="pfig-overview-name pfig-overview-expand"
              type="button"
              title={label}
              aria-label={`Expand ${label}`}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") event.stopPropagation();
              }}
            >
              {name}
            </button>
          )}
        </div>
        <span className="pfig-overview-count">
          {entryFile ? "Entry file · " : ""}{cardCount} {cardCount === 1 ? "card" : "cards"}
          {overrideCount > 0 ? ` · ${overrideCount} overridden` : ""}
          {data.diffCounts && <> · <DiffTotals counts={data.diffCounts} /></>}
        </span>
      </div>
      {!expanded && <Handle type="source" position={data.vertical ? Position.Bottom : Position.Right} id="out" />}
    </div>
  );
}
