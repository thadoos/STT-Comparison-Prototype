import { backendUnavailableReason } from "../../device/backends";
import { approxSizeMb, localFamilyGroups, type CatalogueEntry } from "../../models/catalogue";
import { BACKEND_LABELS, variantKey } from "../../models/variant";
import type { AppState, Store } from "../../state/store";
import { LOCAL_BACKENDS, type LocalModelId, type LocalVariantKey } from "../../types";
import { createPanel, type Panel } from "../dialog";
import { formatBytes, h, setChildren } from "../dom";

export interface ModelsPanelActions {
  download(variant: LocalVariantKey): void;
  remove(variant: LocalVariantKey): void;
  removeAll(): void;
  /** Why downloads and deletes are unavailable right now, or null if they are available. */
  blockedReason(): string | null;
}

/** Model manager (spec section 10): models are grouped by family; each has a WebGPU and a WASM variant, downloaded separately. */
export function createModelsPanel(store: Store<AppState>, actions: ModelsPanelActions): Panel {
  let unsubscribe: (() => void) | null = null;
  const panel = createPanel("Models", {
    onOpen: () => {
      render(store.get());
      unsubscribe = store.subscribe(render);
    },
    onClose: () => {
      unsubscribe?.();
      unsubscribe = null;
    },
  });
  const reasonId = "models-blocked-reason";
  const reason = h("p", { id: reasonId, class: "notice notice-warning", hidden: true });
  const list = h("ul", { class: "model-list" });
  const storage = h("p", { class: "muted" });
  const deleteAll = h(
    "button",
    { type: "button", class: "button button-danger", onclick: () => actions.removeAll() },
    "Delete all models",
  );
  setChildren(
    panel.body,
    h(
      "p",
      null,
      "Models are stored in this browser. Each site address (for example localhost, a tunnel or Netlify) has its own copy. WebGPU and WASM use different model files, so each backend is downloaded and deleted on its own; only downloaded ones can be chosen on the Record and Live pages.",
    ),
    reason,
    list,
    h("div", { class: "dialog-actions" }, deleteAll),
    storage,
  );

  let prev: AppState | null = null;
  let prevWhy: string | null = null;
  function render(s: AppState): void {
    // Runner state is not in the store, so the blocked reason is part of the change check.
    const why = actions.blockedReason();
    if (
      prev &&
      prev.modelStates === s.modelStates &&
      prev.storage === s.storage &&
      prev.backendDetected === s.backendDetected &&
      prev.device === s.device &&
      prevWhy === why
    ) {
      return;
    }
    prev = s;
    prevWhy = why;
    const blocked = why !== null;
    reason.hidden = !blocked;
    reason.textContent = why ?? "";
    deleteAll.disabled = blocked;
    const focusedKey = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.key : undefined;
    const f16 = s.backendDetected?.hasShaderF16 ?? false;
    const variantRow = (entry: CatalogueEntry, backend: (typeof LOCAL_BACKENDS)[number]): HTMLElement => {
      const key = variantKey(entry.id as LocalModelId, backend);
      const st = s.modelStates[key];
      const unavailable = backendUnavailableReason(s.backendDetected, backend);
      const name = BACKEND_LABELS[backend];
      const mb = approxSizeMb(entry.id, backend, f16);
      let state: string;
      if (st.downloading !== null) state = `Downloading ${Math.round(st.downloading * 100)}%`;
      else if (st.cached) state = `Downloaded, ${formatBytes(st.bytes)}`;
      else if (!s.modelStatesReady) state = "Checking";
      else state = `Not downloaded${mb ? `, about ${mb} MB` : ""}`;
      const progress =
        st.downloading !== null
          ? h("progress", { max: 1, value: st.downloading, "aria-label": `${entry.label} ${name} download progress` })
          : null;
      const button = (action: string, label: string, disabled: boolean, onclick: () => void, danger = false) =>
        h(
          "button",
          {
            type: "button",
            class: `button button-small${danger ? " button-danger" : ""}`,
            "data-key": `${action}:${key}`,
            "aria-label": `${label} ${entry.label} for ${name}`,
            "aria-describedby": blocked ? reasonId : null,
            disabled: blocked || disabled,
            onclick,
          },
          label,
        );
      return h(
        "li",
        { class: `model-variant${unavailable && !st.cached ? " is-unavailable" : ""}` },
        h(
          "div",
          { class: "model-info" },
          h("span", { class: "model-variant-name" }, name),
          h("span", { class: "muted" }, state),
          unavailable ? h("span", { class: "muted" }, `${unavailable}.`) : null,
          progress,
        ),
        h(
          "div",
          { class: "model-actions" },
          button(
            "download",
            "Download",
            unavailable !== null || !s.modelStatesReady || st.cached || st.downloading !== null,
            () => actions.download(key),
          ),
          button("delete", "Delete", !st.cached || st.downloading !== null, () => actions.remove(key), true),
        ),
      );
    };
    list.replaceChildren(
      ...localFamilyGroups().map(({ family, entries }) =>
        h(
          "li",
          { class: "model-family" },
          h("h3", { class: "model-family-name" }, family.label),
          family.maxClipMs !== undefined
            ? h("p", { class: "muted model-family-note" }, `Clips longer than ${family.maxClipMs / 1000} s are skipped for these models.`)
            : null,
          h(
            "ul",
            { class: "model-family-models", "aria-label": `${family.label} models` },
            ...entries.map((entry) =>
              h(
                "li",
                { class: "model-item" },
                h("h4", { class: "model-name" }, entry.label),
                h(
                  "ul",
                  { class: "model-variants", "aria-label": `${entry.label} backends` },
                  ...LOCAL_BACKENDS.map((b) => variantRow(entry, b)),
                ),
              ),
            ),
          ),
        ),
      ),
    );
    const persisted = s.device?.storagePersisted
      ? "Storage is persistent."
      : "Storage is not persistent; the browser may clear it when space is low.";
    storage.textContent = s.storage
      ? `Storage used: ${formatBytes(s.storage.usage)} of ${formatBytes(s.storage.quota)} available to this site. ${persisted}`
      : `Storage estimate unavailable. ${persisted}`;
    if (focusedKey) list.querySelector<HTMLElement>(`[data-key="${focusedKey}"]`)?.focus();
  }

  return panel;
}
