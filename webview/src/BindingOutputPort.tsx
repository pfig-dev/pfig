import { useRef, type PointerEvent } from "react";
import { Handle, Position } from "reactflow";
import type { OutputPort } from "./graphOutputPorts";

export function BindingOutputPort({ port, color, onHover, onMove }: {
  port: OutputPort;
  color: string;
  onHover: () => void;
  onMove?: (position: number | null, commit: boolean) => void;
}) {
  const drag = useRef<{ pointer: number; startY: number; startPosition: number; height: number; last?: number }>();
  const desiredPosition = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    return Math.max(0, Math.min(1, current.startPosition + (event.clientY - current.startY) / current.height));
  };
  const finish = (event: PointerEvent<HTMLDivElement>, position?: number) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    drag.current = undefined;
    if (current.last !== undefined) onMove?.(position ?? current.last, true);
  };
  return (
    <Handle
      type="source"
      position={Position.Right}
      id={port.id}
      className={onMove ? "pfig-output-port" : undefined}
      style={{ top: `${port.position * 100}%`, background: color }}
      isConnectable={false}
      isConnectableStart={false}
      isConnectableEnd={false}
      title={onMove ? `${port.label}\nDrag to move · Double-click for automatic placement` : port.label}
      role={onMove ? "slider" : undefined}
      tabIndex={onMove ? 0 : undefined}
      aria-label={onMove ? `Output port for ${port.label}` : undefined}
      aria-orientation={onMove ? "vertical" : undefined}
      aria-valuenow={onMove ? Math.round((1 - port.position) * 100) : undefined}
      aria-valuetext={onMove ? `${Math.round(port.position * 100)}% from top` : undefined}
      onPointerEnter={onHover}
      onFocus={onHover}
      onPointerDown={(event) => {
        if (!onMove || event.button !== 0 || drag.current) return;
        const height = event.currentTarget.parentElement?.getBoundingClientRect().height;
        if (!height) return;
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, startY: event.clientY, startPosition: port.position, height };
      }}
      onPointerMove={(event) => {
        const position = desiredPosition(event);
        if (position === undefined || !drag.current || event.clientY === drag.current.startY && drag.current.last === undefined) return;
        drag.current.last = position;
        onMove?.(position, false);
      }}
      onPointerUp={(event) => finish(event, desiredPosition(event))}
      onLostPointerCapture={(event) => finish(event)}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onMove?.(null, true);
      }}
      onKeyDown={(event) => {
        if (!onMove) return;
        const step = event.shiftKey ? 0.1 : 0.025;
        switch (event.key) {
          case "ArrowUp": onMove(Math.max(0, port.position - step), true); break;
          case "ArrowDown": onMove(Math.min(1, port.position + step), true); break;
          case "Home": onMove(1, true); break;
          case "End": onMove(0, true); break;
          case "Escape": onMove(null, true); break;
          default: return;
        }
        event.preventDefault();
        event.stopPropagation();
      }}
    />
  );
}
