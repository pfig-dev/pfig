/** Attribute on a wrapper around each card in the off-screen measure layer in GraphApp. */
export const PFIG_MEASURE_ID_ATTR = "data-pfig-measure-id";

type CardMeasurement = {
  width: number;
  height: number;
  portYs?: ReadonlyMap<string, number>;
};

/** Round up so applying the measured width cannot cause an extra line wrap. */
export function measureGraphCards(
  container: Element | null, measurePorts = false,
): Map<string, CardMeasurement> {
  const out = new Map<string, CardMeasurement>();
  if (!container) {
    return out;
  }
  for (const wrap of container.querySelectorAll(`[${PFIG_MEASURE_ID_ATTR}]`)) {
    const id = wrap.getAttribute(PFIG_MEASURE_ID_ATTR);
    if (!id) {
      continue;
    }
    const card = wrap.firstElementChild ?? wrap;
    const { width, height, top } = card.getBoundingClientRect();
    if (width > 0 && height > 0) {
      const size: CardMeasurement = { width: Math.ceil(width), height: Math.ceil(height) };
      if (measurePorts) {
        const portYs = new Map<string, number>();
        for (const handle of card.querySelectorAll<HTMLElement>(".react-flow__handle[data-handleid]")) {
          const { height, top: handleTop } = handle.getBoundingClientRect();
          const portId = handle.dataset.handleid;
          if (portId && height > 0) portYs.set(portId, handleTop - top + height / 2);
        }
        size.portYs = portYs;
      }
      out.set(id, size);
    }
  }
  return out;
}

export function waitNextPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
}
