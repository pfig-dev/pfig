import type { GraphNodeVM } from "./types";

/** Card badges indicate binding status. The legend identifies card types. */
export function nodeBadgeLabels(flags?: GraphNodeVM["flags"]): string[] {
  const labels: string[] = [];
  if (flags?.isEntrypoint) labels.push("entrypoint");
  if (flags?.isReachable === false) labels.push("unreachable");
  return labels;
}
