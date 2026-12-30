import { Fragment, memo, useContext, useLayoutEffect, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Handle, Position, useUpdateNodeInternals } from "reactflow";
import { nodeBadgeLabels } from "./graphNodeBadges";
import { BindingValuePreview } from "./BindingValuePreview";
import { useGraphHighlight } from "./graphHighlightContext";
import { resolveNodePalette } from "./graphNodeTheme";
import { BINDING_CARD_PAD_X, BINDING_KW_ROW_H, canCollapseKwargs } from "./graphNodeMetrics";
import { COLLAPSED_PROVIDER_HEIGHT, COLLAPSED_PROVIDER_INPUT, OVERVIEW_GROUP_INPUT } from "./graphBindingConstants";
import { FRESH_BASE_PORT, type DiffStatus, type GraphNodeVM, type KwargVM } from "./types";
import { BindingFieldDelta } from "./BindingFieldDelta";
import { GraphDiffActions } from "./GraphDiffControls";
import { changedArgumentPorts, diffFieldPort, omittedArgumentRows } from "./graphPlanDiff";
import { BindingOutputPort } from "./BindingOutputPort";
import { outputPortMinHeight, type OutputPort } from "./graphOutputPorts";

const STATUS_LABEL: Record<DiffStatus, string> = { added: "+ Added", modified: "~ Modified", removed: "− Removed" };

const PATH_ALIAS_TRUNC = 36;

function MissingModuleWarning({ module }: { module: string }) {
  const message = `${module}: Module not found in the viewer’s Python environment`;
  return (
    <span className="pfig-missing-module nodrag nopan" role="img" aria-label={message}
      tabIndex={0} onClick={(event) => event.stopPropagation()}>
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor"
        strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M8 2 15 14H1L8 2Zm0 4v3.5m0 2v.1" />
      </svg>
      <span className="pfig-missing-module-tooltip" aria-hidden="true">{message}</span>
    </span>
  );
}

/** Qualified path shown on value cards and in output-port tooltips. */
function qualifiedOutgoingPath(n: GraphNodeVM): string {
  return n.primaryPathId ?? n.id;
}

function wrapBindingPath(label: string) {
  const parts = label.split("/");
  return parts.map((part, index) => (
    <Fragment key={index}>
      {part}{index < parts.length - 1 ? <>/<wbr /></> : null}
    </Fragment>
  ));
}

function definitionFileBasename(uri: string | undefined): string | undefined {
  if (!uri) return undefined;
  const path = uri.startsWith("file://") ? uri.slice("file://".length) : uri;
  const parts = path.split(/[/\\]/);
  const last = parts[parts.length - 1];
  return last || undefined;
}

/** Same size and white ring for all left-side kwarg / binding sinks. */
function leftKwargSinkHandleStyle(
  rowCenterPx: number | "center",
  color: string,
  borderInset: number,
): CSSProperties {
  return {
    left: -borderInset,
    top: rowCenterPx === "center" ? "50%" : rowCenterPx,
    transform: "translate(-50%, -50%)",
    position: "absolute",
    width: 6,
    height: 6,
    minWidth: 6,
    minHeight: 6,
    boxSizing: "border-box",
    borderRadius: "50%",
    background: color,
    border: "1px solid var(--pfig-handle-ring, rgba(255, 255, 255, 0.92))",
  };
}

const sinkRowHover = {
  borderRadius: 4,
  marginLeft: -4,
  paddingLeft: 4,
  marginRight: -4,
} satisfies CSSProperties;

function kwargValueSpans(k: KwargVM, fitWidth: boolean) {
  const foldedLabel = fitWidth ? k.foldedDisplayFull ?? k.foldedDisplayShort : k.foldedDisplayShort;
  if (k.valueKind === "foldedRef" && foldedLabel) {
    return (
      <span
        className="pfig-kwarg-value"
        style={{ color: "var(--pfig-muted)", cursor: "pointer" }}
        data-graph-target={k.foldedTargetId ?? undefined}
        title={k.foldedDisplayFull ?? undefined}
      >
        {foldedLabel}
      </span>
    );
  }
  if (k.valueKind === "nestedFresh") {
    return (
      <span style={{ marginLeft: 6, color: "var(--pfig-muted)", fontStyle: "italic" }}>
        ⟨fresh⟩
      </span>
    );
  }
  if (
    k.valueKind === "freshNested" ||
    k.valueKind === "inlineNested" ||
    k.valueKind === "collectionNested"
  ) {
    return null;
  }
  if (k.refTargetId) {
    const refDisp = k.refQualPath ?? k.refTargetId;
    return (
      <span
        className="pfig-kwarg-value"
        data-graph-target={k.refTargetId}
        title={`@${refDisp}${k.inlinePreview ?? ""}`}
        style={{ color: "var(--pfig-kw-link)", cursor: "pointer" }}
      >
        → @{refDisp}
        {k.inlinePreview ? (
          <span style={{ color: "var(--pfig-kw-link-dim)" }}>{k.inlinePreview}</span>
        ) : null}
      </span>
    );
  }
  if (k.inlinePreview) {
    const result = k.evaluatedPreview;
    const full = result === undefined ? k.inlinePreview : `${k.inlinePreview} = ${result}`;
    return (
      <span className="pfig-kwarg-value pfig-kwarg-preview" title={full}>
        <span className="pfig-kwarg-expression">{k.inlinePreview}</span>
        {result !== undefined ? <span className="pfig-kwarg-result"> = {result}</span> : null}
      </span>
    );
  }
  return null;
}

function kwDisplaySuffix(k: KwargVM, fitWidth: boolean) {
  if (k.valueKind === "foldedRef") {
    return kwargValueSpans(k, fitWidth);
  }
  if (k.valueKind === "freshNested") {
    return (
      <span style={{ marginLeft: 6, color: "var(--pfig-muted)", fontStyle: "italic" }}>⟨fresh⟩</span>
    );
  }
  if (k.valueKind === "inlineNested") {
    return (
      <span style={{ marginLeft: 6, color: "var(--pfig-muted)", fontStyle: "italic" }}>⟨inline⟩</span>
    );
  }
  if (k.valueKind === "collectionNested") {
    return null;
  }
  return kwargValueSpans(k, fitWidth);
}

export const BindingNode = memo(function BindingNode({
  id,
  data,
  measureWidth = false,
}: {
  id?: string;
  measureWidth?: boolean;
  data: GraphNodeVM & {
    kwargPortIds: string[];
    outputPorts?: readonly OutputPort[];
    moveOutputPort?: (nodeId: string, portId: string, position: number | null, commit: boolean) => void;
    estimatedWidth: number;
    estimatedHeight: number;
    fitWidth?: boolean;
    vertical?: boolean;
    hasGroupedInput?: boolean;
    kwargsCollapsed?: boolean;
    collapsedHeight?: number;
  };
}) {
  const n = data;
  const fitWidth = n.fitWidth ?? false;
  const palette = resolveNodePalette(n);
  const gh = useGraphHighlight();
  const actions = useContext(GraphDiffActions);
  const fields = n.diff?.fields ?? [];
  const kw = n.provider?.kwargs ?? [];
  const overlayKwargs = n.freshInstance?.overlayKwargs ?? [];
  const { removed, notAccepted } = omittedArgumentRows(n);
  const status = n.diff?.status;
  const callable = fields.find((f) => f.path[0][0] === "callable");
  const freshBase = fields.find((f) => f.path[0][0] === "freshBase");
  const value = fields.find((f) => f.path[0][0] === "value");
  // A provider/literal replacement is one change, even though the payload
  // records the callable and literal on separate structural fields.
  const providerToValue = callable?.before.present && !callable.after.present &&
    value?.after.present && !value.before.present;
  const valueToProvider = value?.before.present && !value.after.present &&
    callable?.after.present && !callable.before.present;
  const shownCallable = valueToProvider ? { ...callable, before: value.before } : callable;
  const shownValue = providerToValue ? { ...value, before: callable.before } : valueToProvider ? undefined : value;
  const statusBadge = status ? <span className="pfig-diff-badge">{STATUS_LABEL[status]}</span> : null;
  const hide = status === "removed" && actions ? (
    <button
      type="button"
      title="Hide removed branch"
      aria-label={`Hide removed branch ${n.primaryPathId ?? n.id}`}
      className="pfig-diff-action pfig-diff-hide nodrag nopan"
      onClick={(event) => { event.stopPropagation(); actions.hide(n.diff?.logicalId ?? n.id); }}
      onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") event.stopPropagation(); }}
    >×</button>
  ) : null;
  const updateNodeInternals = useUpdateNodeInternals();
  useLayoutEffect(() => {
    // Refresh handle positions after switching between a shared input and argument ports.
    if (id) updateNodeInternals(id);
  }, [id, n.kwargsCollapsed, n.hasGroupedInput, n.kwargPortIds, n.outputPorts, n.estimatedWidth, n.estimatedHeight, n.vertical, updateNodeInternals]);
  const collSlots = n.collection?.slots ?? [];
  const rowH = BINDING_KW_ROW_H;
  const fi = n.freshInstance;
  const badges = nodeBadgeLabels(n.flags);

  const isExternal = Boolean(n.flags?.isExternal || n.kind === "external");
  const extMissing = Boolean(n.binding?.externalMissing);
  const preview = shownValue
    ? <BindingFieldDelta field={shownValue} />
    : n.binding?.valuePreview ? <BindingValuePreview binding={n.binding} /> : null;
  const showBindingIn = !n.provider && !fi && !n.collection;
  const fileUri = n.activeDefinition?.uri || n.sourceFileUri;
  const filename = definitionFileBasename(fileUri ?? undefined);
  const overrideLine = n.flags?.isOverridden && n.activeDefinition
    ? n.activeDefinition.range.start.line + 1 : undefined;
  const outgoingPathLabel = qualifiedOutgoingPath(n);
  const outgoingPathShow =
    !fitWidth && outgoingPathLabel.length > PATH_ALIAS_TRUNC
      ? `${outgoingPathLabel.slice(0, PATH_ALIAS_TRUNC - 1)}…`
      : outgoingPathLabel;

  const titleStyle: CSSProperties = n.flags?.isAnonymous
    ? { fontStyle: "italic", color: "var(--pfig-faint)" }
    : {};

  const cardTitle = isExternal
    ? extMissing
      ? "External binding — not provided in this config"
      : "External binding (injected at runtime)"
    : n.flags?.isEntrypoint && n.id === "__entrypoint__"
      ? `__entrypoint__ → ${n.bindingName}`
      : undefined;

  const setSourceHover = () => {
    gh?.setHighlight({ kind: "source", nodeId: n.id });
  };
  const setSinkHover = (port: string) => {
    gh?.setHighlight({ kind: "sink", nodeId: n.id, port });
  };
  const onCardPointerLeave = (e: ReactPointerEvent) => {
    const rt = e.relatedTarget;
    if (rt instanceof Element && e.currentTarget.contains(rt)) return;
    gh?.setHighlight(null);
  };

  const nodeConnectionGlow = (gh?.glowingNodeIds?.has(n.id) ?? false)
    ? "0 0 0 1px rgba(130, 175, 255, 0.4), 0 0 28px 10px rgba(107, 158, 255, 0.22), inset 0 0 22px rgba(107, 158, 255, 0.07)"
    : null;
  const boxShadowParts: string[] = [];
  if (nodeConnectionGlow) boxShadowParts.push(nodeConnectionGlow);

  const borderWidth = palette.borderStyle === "solid" ? 1 : 2;
  // Rows start at the card padding edge, with a negative margin on argument rows.
  const contentBorderInset = BINDING_CARD_PAD_X + borderWidth / 2;
  const contentInputStyle = leftKwargSinkHandleStyle("center", palette.sinkHandle, contentBorderInset);
  const argumentInputStyle = leftKwargSinkHandleStyle(
    rowH / 2, palette.sinkHandle, contentBorderInset + sinkRowHover.marginLeft,
  );

  const collapsible = canCollapseKwargs(n);
  const headingMinWidth = measureWidth && n.vertical
    ? Math.max(0, Math.min(n.estimatedWidth, 12 + n.kwargPortIds.length * 8) - 2 * (BINDING_CARD_PAD_X + borderWidth))
    : undefined;
  const heading = (
    <div className="pfig-binding-title" style={{ minWidth: headingMinWidth }} onPointerEnter={setSourceHover}>
      <div className="pfig-binding-heading">
        {collapsible && n.kwargsCollapsed ? (
          <button
            type="button"
            className="pfig-provider-expand nopan"
            aria-label={`Expand arguments for ${outgoingPathLabel}`}
            aria-expanded={false}
            title={outgoingPathLabel}
            style={titleStyle}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") event.stopPropagation();
            }}
          >
            {wrapBindingPath(n.bindingName)}
          </button>
        ) : (
          <span title={outgoingPathLabel} style={{ fontWeight: 600, ...titleStyle }}>{wrapBindingPath(n.bindingName)}</span>
        )}
        {statusBadge}
        {hide}
      </div>
      {filename ? (
        <span
          className="pfig-definition-filename"
          data-override={overrideLine !== undefined || undefined}
          title={overrideLine === undefined ? fileUri ?? undefined : `Override in ${fileUri}:${overrideLine}`}
        >
          {filename}{overrideLine === undefined ? "" : `:${overrideLine}`}
        </span>
      ) : null}
    </div>
  );
  const cardStyle: CSSProperties & Record<`--${string}`, string> = {
    position: "relative",
    minHeight: outputPortMinHeight(n.outputPorts?.length ?? 0),
    width: measureWidth ? "max-content" : n.estimatedWidth,
    minWidth: "min-content",
    maxWidth: n.estimatedWidth,
    boxSizing: "border-box",
    border: `${borderWidth}px ${palette.borderStyle} var(--pfig-card-structural-border, ${palette.border})`,
    borderRadius: 6,
    "--pfig-card-fill": `linear-gradient(${palette.background}, ${palette.background}), var(--pfig-body-bg)`,
    "--pfig-card-border-color": palette.border,
    "--pfig-card-border-style": palette.borderStyle,
    "--pfig-card-border-inset": `${-borderWidth}px`,
    color: "var(--pfig-fg, #ccc)",
    fontSize: 12,
    padding: `6px ${BINDING_CARD_PAD_X}px`,
    boxShadow: boxShadowParts.length ? boxShadowParts.join(", ") : undefined,
    transition: "box-shadow 0.14s ease-out",
  };
  const cardHandles = (
    <>
      <span className="pfig-card-border" aria-hidden />
      {n.vertical && n.kwargPortIds.map((id, index) => {
        const port = id.startsWith("kw-") ? id.slice(3) : id;
        return (
          <Handle
            key={id}
            type="target"
            position={Position.Top}
            id={id}
            title={port === "__collapsed__" ? "Arguments" : port}
            onPointerEnter={() => setSinkHover(port)}
            style={{
              left: `${(index + 1) * 100 / (n.kwargPortIds.length + 1)}%`,
              background: palette.sinkHandle,
            }}
          />
        );
      })}
      {n.outputPorts ? n.outputPorts.map((port) => (
        <BindingOutputPort
          key={port.id}
          port={port}
          color={palette.sourceHandle}
          onHover={() => gh?.setHighlight({ kind: "source", nodeId: n.id, handle: port.id })}
          onMove={n.moveOutputPort && ((position, commit) => n.moveOutputPort?.(n.id, port.id, position, commit))}
        />
      )) : <Handle
        type="source"
        position={n.vertical ? Position.Bottom : Position.Right}
        id="out"
        title={outgoingPathLabel}
        onPointerEnter={setSourceHover}
        style={{ background: palette.sourceHandle }}
      />}
    </>
  );

  const argument = (k: KwargVM, overlay = false) => {
    const field = fields.find((f) => diffFieldPort(f) === k.name);
    return (
      <>
        <span className={`pfig-kwarg-name${field ? " pfig-diff-field-name" : ""}`} title={k.name}>{k.name}</span>
        {field ? <BindingFieldDelta field={field} /> : overlay ? kwargValueSpans(k, fitWidth) : kwDisplaySuffix(k, fitWidth)}
      </>
    );
  };
  const inputRow = (port: string, content: ReactNode, historical = false) => (
    <div
      key={port}
      className={historical ? "kw-row pfig-historical-argument" : "kw-row"}
      data-kwarg={port}
      onPointerEnter={() => setSinkHover(port)}
      style={{ display: "flex", alignItems: "center", minHeight: rowH, minWidth: 0, position: "relative", ...sinkRowHover }}
    >
      {!n.vertical && <Handle type="target" position={Position.Left} id={`kw-${port}`}
        style={argumentInputStyle} />}
      {content}
    </div>
  );
  const argumentRow = (k: KwargVM, overlay = false) => inputRow(k.name, argument(k, overlay));
  const historicalRows = (
    rows: typeof removed, label: string, title?: string,
  ) => rows.length > 0 ? (
    <div className="pfig-historical-arguments" role="group" aria-label={label}>
      <div className="pfig-historical-heading" title={title}>{label}</div>
      {rows.map(({ port, field }) => inputRow(port, <>
        <span className="pfig-kwarg-name" title={port}>{port}</span>
        <BindingFieldDelta field={field} />
      </>, true))}
    </div>
  ) : null;
  const omitted = <>
    {historicalRows(removed, "Removed arguments")}
    {notAccepted.length > 0 && n.provider && historicalRows(
      notAccepted,
      `Not accepted by ${callable?.after.present ? callable.after.preview : n.provider.callableName}`,
      n.provider.callableFqn,
    )}
  </>;
  const oldPorts = n.oldPorts?.map(({ port, label }) => (
    <div key={port} className="pfig-diff-old-port" onPointerEnter={() => setSinkHover(port)}>
      {!n.vertical && <Handle type="target" position={Position.Left} id={`kw-${port}`}
        style={contentInputStyle} />}
      <span title={label}>{label} (old input)</span>
    </div>
  ));

  const providerCallable = n.provider && (
    <div className="pfig-provider-callable-row">
      <div className="pfig-provider-callable clickable-callable pfig-wrap-preview" title={n.provider.callableFqn}>
        {shownCallable ? <BindingFieldDelta field={shownCallable} /> : n.provider.callableName}
      </div>
      {n.provider.missingModule ? <MissingModuleWarning module={n.provider.missingModule} /> : null}
    </div>
  );

  if (collapsible && n.kwargsCollapsed) {
    const rows = fi ? overlayKwargs : kw;
    const changedPorts = changedArgumentPorts(n);
    const shownRows = rows.filter((k) => changedPorts.has(k.name));
    const hiddenCount = rows.length - shownRows.length;
    return (
      <div
        className={`binding-node binding-node--${palette.visualKind} pfig-provider-collapsed`}
        data-diff-status={status}
        onPointerLeave={onCardPointerLeave}
        style={{ ...cardStyle, minHeight: Math.max(COLLAPSED_PROVIDER_HEIGHT, outputPortMinHeight(n.outputPorts?.length ?? 0)), height: n.collapsedHeight }}
        title={[outgoingPathLabel, fileUri, ...badges].filter(Boolean).join("\n")}
      >
        {cardHandles}
        {heading}
        {fi ? (
          <div className="pfig-collapsed-input-row">
            {!n.vertical && <Handle
              type="target"
              position={Position.Left}
              id={`kw-${FRESH_BASE_PORT}`}
              title="Base provider"
              onPointerEnter={() => setSinkHover(FRESH_BASE_PORT)}
              style={contentInputStyle}
            />}
            {freshBase ? <BindingFieldDelta field={freshBase} /> : (
              <div className="pfig-provider-callable" data-graph-target={fi.baseProviderId}
                style={{ color: palette.accent, cursor: "pointer" }} title={fi.baseProviderId}>
                @{fi.baseProviderBindingName}
              </div>
            )}
          </div>
        ) : providerCallable}
        {shownRows.length > 0 ? (
          <div className="pfig-collapsed-changes">{shownRows.map((k) => argumentRow(k, Boolean(fi)))}</div>
        ) : null}
        <div className="pfig-collapsed-input-row pfig-hidden-kwargs" onPointerEnter={() => setSinkHover("__collapsed__")}>
          {!n.vertical && <Handle
            type="target"
            position={Position.Left}
            id={COLLAPSED_PROVIDER_INPUT}
            title="Arguments"
            style={contentInputStyle}
          />}
          {hiddenCount > 0 || (shownRows.length === 0 && !removed.length && !notAccepted.length)
            ? `${hiddenCount} ${hiddenCount === 1 ? "argument" : "arguments"} hidden`
            : null}
        </div>
        {omitted}
      </div>
    );
  }

  return (
    <div
      className={`binding-node binding-node--${palette.visualKind}`}
      data-diff-status={status}
      onPointerLeave={onCardPointerLeave}
      style={cardStyle}
      title={cardTitle}
    >
      {cardHandles}
      {!n.vertical && n.hasGroupedInput ? (
        <Handle type="target" position={Position.Left} id={OVERVIEW_GROUP_INPUT}
          className="pfig-group-link-handle" style={{ left: -borderWidth / 2 }} />
      ) : null}
      {heading}
      {badges.length > 0 ? (
        <div className="pfig-binding-badges">
          {badges.map((badge) => <span key={badge}>{badge}</span>)}
        </div>
      ) : null}
      {showBindingIn ? (
        <>
          <div
            className="pfig-outgoing-path-row"
            style={{ minHeight: rowH }}
            onPointerEnter={setSourceHover}
          >
            {!n.vertical && (
              <Handle
                type="target"
                position={Position.Left}
                id="kw-__binding__"
                onPointerEnter={() => setSinkHover("__binding__")}
                style={contentInputStyle}
              />
            )}
            <span className="pfig-outgoing-path" title={outgoingPathLabel}>{outgoingPathShow}</span>
          </div>
          {preview ? <div onPointerEnter={() => setSinkHover("__binding__")}>{preview}</div> : null}
        </>
      ) : (
        <>
          {/* A child margin would collapse in the viewer but stay inside the fixed-height export clone. */}
          <div onPointerEnter={setSourceHover} style={{ marginBottom: n.provider ? 6 : undefined }}>
            {providerCallable}
          </div>

      {n.collection?.slots?.length ? (
        <div>
          <div
            style={{
              borderTop: "1px solid var(--pfig-divider)",
              paddingTop: 6,
              marginBottom: 2,
            }}
          >
            {collSlots.map((s) => {
              const hid = `kw-${s.port}`;
              return (
                <div
                  key={s.port}
                  className="kw-row"
                  data-kwarg={s.port}
                  onPointerEnter={() => setSinkHover(s.port)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    minHeight: rowH,
                    position: "relative",
                    ...sinkRowHover,
                  }}
                >
                  {!n.vertical && <Handle
                    type="target"
                    position={Position.Left}
                    id={hid}
                    style={argumentInputStyle}
                  />}
                  <span className="pfig-wrap-preview" style={{ fontFamily: "monospace", color: "var(--pfig-kw-label)" }}>
                    {s.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {n.provider ? (
        <div>
          <div
            style={{
              borderTop: "1px solid var(--pfig-divider)",
              paddingTop: 6,
              marginBottom: 2,
            }}
          >
            {kw.map((k) => argumentRow(k))}
          </div>
        </div>
      ) : null}

      {fi ? (
        <div>
          <div
            onPointerEnter={() => setSinkHover(FRESH_BASE_PORT)}
            style={{
              position: "relative",
              display: "flex",
              alignItems: "center",
              minHeight: rowH,
              fontFamily: "monospace",
              marginBottom: 6,
              ...sinkRowHover,
            }}
          >
            {!n.vertical && <Handle
              type="target"
              position={Position.Left}
              id={`kw-${FRESH_BASE_PORT}`}
              style={argumentInputStyle}
            />}
            {freshBase ? <BindingFieldDelta field={freshBase} /> : (
              <span className="pfig-wrap-preview" data-graph-target={fi.baseProviderId} style={{ color: palette.accent, cursor: "pointer" }} title={fi.baseProviderId}>
                @{fi.baseProviderBindingName}
              </span>
            )}
          </div>
          {overlayKwargs.length ? (
            <div
              style={{
                borderTop: "1px solid var(--pfig-divider)",
                paddingTop: 6,
                marginBottom: 2,
              }}
            >
              {overlayKwargs.map((k) => argumentRow(k, true))}
            </div>
          ) : null}
        </div>
      ) : null}

        </>
      )}

      {!showBindingIn ? preview : null}
      {!n.provider && callable && !providerToValue ? <BindingFieldDelta field={callable} /> : null}
      {!fi && freshBase ? <BindingFieldDelta field={freshBase} /> : null}
      {omitted}
      {oldPorts}
    </div>
  );
});
