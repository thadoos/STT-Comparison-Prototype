import { isBackendAvailable } from "../../device/backends";
import { selectableVariants } from "../../models/variant";
import type { AppState } from "../../state/store";
import type { VariantKey } from "../../types";
import { h } from "../dom";
import { selectedCounts } from "./groups";
import { pickButton } from "./pick-row";
import type { ModelBrowserMode, VariantRowContext } from "./model-browser";

/** The run targets the Record and Live pages can use: downloaded variants on an available backend, then Web Speech where supported. */
export function offeredVariants(s: Pick<AppState, "modelStates" | "backendDetected" | "webSpeechSupported">): VariantKey[] {
  return selectableVariants(s.modelStates, {
    webgpu: isBackendAvailable(s.backendDetected, "webgpu"),
    webSpeech: s.webSpeechSupported,
  });
}

export interface SelectModeActions {
  toggle(key: VariantKey): void;
  /** Opens the download view; offered beside variants that are not downloaded. */
  openModels(): void;
  /** The chosen variants; defaults to the Record page's `settings.selectedModels`. */
  selectedKeys?(app: AppState): readonly VariantKey[];
  /** Accessible name of the browser; defaults to the Record page's. */
  ariaLabel?: string;
}

/**
 * Multi-select of run targets. Every model is listed; ones that are not downloaded (or whose
 * backend is unavailable) are dimmed and cannot be chosen, and say why.
 */
export function createSelectMode(actions: SelectModeActions): ModelBrowserMode {
  const selectedKeys = actions.selectedKeys ?? ((app: AppState): readonly VariantKey[] => app.settings.selectedModels);
  const sameKeys = (a: readonly VariantKey[], b: readonly VariantKey[]): boolean =>
    a.length === b.length && a.every((k, i) => k === b[i]);
  const toggleRow = (key: VariantKey, name: string, status: string, selected: boolean, selectable: boolean, label: string): HTMLElement =>
    pickButton({ key, name, status, selected, selectable, label, onToggle: actions.toggle });

  return {
    ariaLabel: actions.ariaLabel ?? "Models for the next recording",
    includeWebSpeech: true,
    localRow(ctx: VariantRowContext): HTMLElement {
      const offered = offeredVariants(ctx.app).includes(ctx.key);
      const selected = selectedKeys(ctx.app).includes(ctx.key);
      const needsDownload = !ctx.state.cached && ctx.state.downloading === null && !ctx.state.queued && ctx.unavailable === null && ctx.app.modelStatesReady;
      return h(
        "li",
        { class: `mb-variant mb-variant-${ctx.status.tone}${offered ? "" : " is-dim"}` },
        toggleRow(ctx.key, ctx.backendLabel, ctx.status.text, selected, offered, `${ctx.model.shortLabel} on ${ctx.backendLabel}`),
        needsDownload
          ? h(
              "button",
              {
                type: "button",
                class: "button button-small",
                "aria-label": `Open Models to download ${ctx.model.shortLabel} for ${ctx.backendLabel}`,
                onclick: () => actions.openModels(),
              },
              "Get",
            )
          : null,
      );
    },
    webSpeechRow(app: AppState): HTMLElement {
      const supported = app.webSpeechSupported;
      const selected = selectedKeys(app).includes("web-speech");
      return h(
        "li",
        { class: `mb-variant mb-variant-${supported ? "ready" : "unavailable"}${supported ? "" : " is-dim"}` },
        toggleRow(
          "web-speech",
          "Web Speech API",
          supported ? "Live, in the browser" : "Not supported in this browser",
          selected,
          supported,
          "Web Speech API",
        ),
      );
    },
    badge: (family, app) => selectedCounts(selectedKeys(app))[family] ?? 0,
    changed: (prev, next) =>
      !sameKeys(selectedKeys(prev), selectedKeys(next)) ||
      prev.webSpeechSupported !== next.webSpeechSupported ||
      prev.modelStates !== next.modelStates ||
      prev.modelStatesReady !== next.modelStatesReady ||
      prev.backendDetected !== next.backendDetected,
  };
}
