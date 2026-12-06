import { isBackendAvailable } from "../device/backends";
import { getEntry } from "../models/catalogue";
import { isWhisperVariantKey, modelOf, selectableVariants, variantParts } from "../models/variant";
import type { AppState, Store } from "../state/store";
import type { VariantKey } from "../types";
import { h } from "./dom";

/** The run targets the Record page and the Live page offer: downloaded variants, then Web Speech where supported. */
export function offeredVariants(s: Pick<AppState, "modelStates" | "backendDetected" | "webSpeechSupported">): VariantKey[] {
  return selectableVariants(s.modelStates, {
    webgpu: isBackendAvailable(s.backendDetected, "webgpu"),
    webSpeech: s.webSpeechSupported,
  });
}

/**
 * Toggle rows (chips on phones) for the run targets applied to the next recording. Only downloaded
 * variants are offered; models are downloaded in the Models panel (`openModels`).
 */
export function createModelSelect(
  store: Store<AppState>,
  onToggle: (key: VariantKey) => void,
  openModels: () => void,
): HTMLElement {
  const list = h("div", { class: "model-toggles", role: "group", "aria-labelledby": "model-select-label" });
  const emptyText = h("p", { class: "muted" });
  const openButton = h("button", { type: "button", class: "button button-small", onclick: () => openModels() }, "Open Models");
  const empty = h("div", { class: "model-hint", hidden: true }, emptyText, openButton);
  const root = h(
    "section",
    { class: "model-select" },
    h("h2", { id: "model-select-label", class: "section-label" }, "Models for the next recording"),
    list,
    empty,
  );

  let prev: AppState | null = null;
  const render = (s: AppState): void => {
    if (
      prev &&
      prev.settings.selectedModels === s.settings.selectedModels &&
      prev.webSpeechSupported === s.webSpeechSupported &&
      prev.modelStates === s.modelStates &&
      prev.modelStatesReady === s.modelStatesReady &&
      prev.backendDetected === s.backendDetected
    ) {
      return;
    }
    prev = s;
    const offered = offeredVariants(s);
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.variant : undefined;
    list.replaceChildren(
      ...offered.map((key) => {
        const parts = variantParts(key);
        const selected = s.settings.selectedModels.includes(key);
        return h(
          "button",
          {
            type: "button",
            class: "model-toggle is-ready",
            "aria-pressed": String(selected),
            "aria-label": parts.backend ? `${parts.name} on ${parts.backend}` : getEntry(modelOf(key)).label,
            "data-variant": key,
            onclick: () => onToggle(key),
          },
          h("span", { class: "model-toggle-check", "aria-hidden": "true" }),
          h("span", { class: "model-toggle-name" }, parts.name),
          h("span", { class: "model-toggle-note" }, parts.backend ?? "Live"),
        );
      }),
    );
    list.hidden = offered.length === 0;
    empty.hidden = offered.some(isWhisperVariantKey);
    emptyText.textContent = s.modelStatesReady
      ? "No local models are downloaded. Download one in Models to run it on your recordings."
      : "Checking downloaded models.";
    openButton.hidden = !s.modelStatesReady;
    if (focused) list.querySelector<HTMLElement>(`[data-variant="${focused}"]`)?.focus();
  };
  render(store.get());
  store.subscribe(render);
  return root;
}
