import type { AppState, Store } from "../../state/store";
import type { VariantKey } from "../../types";
import { createPanel, type Panel } from "../dialog";
import { setChildren } from "../dom";
import { createFilterMode } from "../model-browser/filter-mode";
import { createModelBrowser } from "../model-browser/model-browser";

/** Chooses which models the Compare table shows; the choice lives in `AppState.compareFilter`. */
export function createCompareFilterPanel(store: Store<AppState>): Panel {
  const toggle = (key: VariantKey): void =>
    store.set((s) => ({
      compareFilter: s.compareFilter.includes(key) ? s.compareFilter.filter((k) => k !== key) : [...s.compareFilter, key],
    }));
  const panel = createPanel("Filter models");
  panel.body.classList.add("panel-body-browser");
  setChildren(panel.body, createModelBrowser(store, createFilterMode({ toggle })));
  return panel;
}
