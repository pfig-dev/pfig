import { useLayoutEffect, useRef } from "react";

export type GraphMenuItem = {
  label: string;
  action: () => void;
  disabled?: boolean;
  checked?: boolean;
};

export type GraphMenuAnchor = {
  x: number;
  y: number;
  focus: HTMLElement;
  items: GraphMenuItem[];
  note?: string;
};

export function GraphContextMenu({ anchor, onClose }: {
  anchor: GraphMenuAnchor;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeAndFocus = () => {
    ref.current?.hidePopover();
    onClose();
    anchor.focus.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.contains(event.target)) onClose();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    if (!menu.matches(":popover-open")) menu.showPopover();
    const gap = 6;
    const x = Math.max(gap, Math.min(anchor.x, window.innerWidth - menu.offsetWidth - gap));
    const y = Math.max(gap, Math.min(anchor.y, window.innerHeight - menu.offsetHeight - gap));
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    (menu.querySelector<HTMLButtonElement>("button:not(:disabled)") ?? menu).focus({ preventScroll: true });
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [anchor, onClose]);

  return (
    <div
      ref={ref}
      {...{ popover: "manual" }}
      className="pfig-node-menu"
      role="menu"
      aria-label="Graph actions"
      tabIndex={-1}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          closeAndFocus();
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
        if (!items.length) return;
        const index = items.findIndex((item) => item === document.activeElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        items[next].focus();
      }}
    >
      {anchor.items.map(({ label, action, disabled, checked }) => (
        <button
          key={label}
          type="button"
          role={checked === undefined ? "menuitem" : "menuitemradio"}
          aria-checked={checked}
          disabled={disabled}
          onClick={() => {
            action();
            closeAndFocus();
          }}
        >
          <span aria-hidden="true">{checked ? "✓" : ""}</span>
          {label}
        </button>
      ))}
      {anchor.note ? <div className="pfig-node-menu-note">{anchor.note}</div> : null}
    </div>
  );
}
