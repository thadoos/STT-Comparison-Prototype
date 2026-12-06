import { buildMatrix, type MatrixTotals } from "../../metrics/matrix";
import { legacyOf, type AppState } from "../../state/store";
import type { VariantKey } from "../../types";
import { h } from "../dom";
import { selectedCounts } from "./groups";
import type { ModelBrowserMode, VariantRowContext } from "./model-browser";
import { pickButton } from "./pick-row";

export interface FilterModeActions {
  toggle(key: VariantKey): void;
}

const clipsText = (n: number): string => (n === 0 ? "No runs" : `${n} ${n === 1 ? "clip" : "clips"}`);

/**
 * Multi-select of the variants the Compare table shows. Every model is listed; ones no clip has a run
 * of are dimmed and cannot be chosen, and the others say how many clips ran them.
 */
export function createFilterMode(actions: FilterModeActions): ModelBrowserMode {
  // The run counts depend only on clips and entries, so keep them until those change.
  let cacheKey: { clips: AppState["clips"]; entries: AppState["entries"]; backend: AppState["backendDetected"] } | null = null;
  let totals: Partial<Record<VariantKey, MatrixTotals>> = {};
  const runsOf = (app: AppState, key: VariantKey): number => {
    if (!cacheKey || cacheKey.clips !== app.clips || cacheKey.entries !== app.entries || cacheKey.backend !== app.backendDetected) {
      cacheKey = { clips: app.clips, entries: app.entries, backend: app.backendDetected };
      totals = buildMatrix(app.clips, app.entries, "wer", legacyOf(app)).totals;
    }
    return totals[key]?.runs ?? 0;
  };

  const row = (app: AppState, key: VariantKey, name: string, label: string): HTMLElement => {
    const runs = runsOf(app, key);
    return h(
      "li",
      { class: `mb-variant mb-variant-${runs > 0 ? "ready" : "missing"}${runs > 0 ? "" : " is-dim"}` },
      pickButton({
        key,
        name,
        status: clipsText(runs),
        selected: app.compareFilter.includes(key),
        selectable: runs > 0,
        label,
        onToggle: actions.toggle,
      }),
    );
  };

  return {
    ariaLabel: "Filter by model",
    includeWebSpeech: true,
    localRow: (ctx: VariantRowContext): HTMLElement => row(ctx.app, ctx.key, ctx.backendLabel, `${ctx.model.shortLabel} on ${ctx.backendLabel}`),
    webSpeechRow: (app: AppState): HTMLElement => row(app, "web-speech", "Web Speech API", "Web Speech API"),
    badge: (family, app) => selectedCounts(app.compareFilter)[family] ?? 0,
    changed: (prev, next) =>
      prev.compareFilter !== next.compareFilter ||
      prev.clips !== next.clips ||
      prev.entries !== next.entries ||
      prev.backendDetected !== next.backendDetected,
  };
}
