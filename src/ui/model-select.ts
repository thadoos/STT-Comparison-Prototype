import { isLocalVariantKey } from "../models/variant";
import type { AppState, Store } from "../state/store";
import type { VariantKey } from "../types";
import { h } from "./dom";
import { createModelBrowser } from "./model-browser/model-browser";
import { createSelectMode, offeredVariants } from "./model-browser/select-mode";

export { offeredVariants };

/**
 * The run targets for the next recording, as a multi-select model browser: every model is listed
 * by family, and only downloaded ones can be chosen. Models are downloaded in the Models panel
 * (`openModels`).
 */
export function createModelSelect(
  store: Store<AppState>,
  onToggle: (key: VariantKey) => void,
  openModels: () => void,
): HTMLElement {
  const browser = createModelBrowser(store, createSelectMode({ toggle: onToggle, openModels }));
  const emptyText = h("p", { class: "muted" });
  const openButton = h("button", { type: "button", class: "button button-small", onclick: () => openModels() }, "Open Models");
  const empty = h("div", { class: "model-hint", hidden: true }, emptyText, openButton);
  const root = h(
    "section",
    { class: "model-select" },
    h("h2", { id: "model-select-label", class: "section-label" }, "Models for the next recording"),
    browser,
    empty,
  );

  const render = (s: AppState): void => {
    empty.hidden = offeredVariants(s).some(isLocalVariantKey);
    emptyText.textContent = s.modelStatesReady
      ? "No local models are downloaded. Download one in Models to run it on your recordings."
      : "Checking downloaded models.";
    openButton.hidden = !s.modelStatesReady;
  };
  render(store.get());
  store.subscribe(render);
  return root;
}
