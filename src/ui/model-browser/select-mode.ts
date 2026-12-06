import { isBackendAvailable } from "../../device/backends";
import { selectableVariants } from "../../models/variant";
import type { AppState } from "../../state/store";
import type { VariantKey } from "../../types";
import { h } from "../dom";
import { selectedCounts } from "./groups";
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
}

/**
 * Multi-select of run targets. Every model is listed; ones that are not downloaded (or whose
 * backend is unavailable) are dimmed and cannot be chosen, and say why.
 */
export function createSelectMode(actions: SelectModeActions): ModelBrowserMode {
  const toggleRow = (key: VariantKey, name: string, status: string, selected: boolean, selectable: boolean, label: string): HTMLElement =>
    h(
      "button",
      {
        type: "button",
        class: "mb-pick",
        "aria-pressed": String(selected),
        "aria-label": `${label}, ${status}`,
        "data-key": key,
        disabled: !selectable,
        onclick: () => actions.toggle(key),
      },
      h("span", { class: "mb-check", "aria-hidden": "true" }),
      h("span", { class: "mb-variant-text" }, h("span", { class: "mb-variant-name" }, name), h("span", { class: "mb-variant-status" }, status)),
    );

  return {
    ariaLabel: "Models for the next recording",
    includeWebSpeech: true,
    localRow(ctx: VariantRowContext): HTMLElement {
      const offered = offeredVariants(ctx.app).includes(ctx.key);
      const selected = ctx.app.settings.selectedModels.includes(ctx.key);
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
      const selected = app.settings.selectedModels.includes("web-speech");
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
    badge: (family, app) => selectedCounts(app.settings.selectedModels)[family] ?? 0,
    changed: (prev, next) =>
      prev.settings.selectedModels !== next.settings.selectedModels ||
      prev.webSpeechSupported !== next.webSpeechSupported ||
      prev.modelStates !== next.modelStates ||
      prev.modelStatesReady !== next.modelStatesReady ||
      prev.backendDetected !== next.backendDetected,
  };
}
