import { CATALOGUE } from "../models/catalogue";
import type { AppState, Store } from "../state/store";
import type { ModelId } from "../types";
import { formatBytes, h } from "./dom";

export function shortLabel(id: ModelId): string {
  if (id === "web-speech") return "Web Speech";
  return id.replace(/^whisper-/, "");
}

/** Toggle rows (chips on phones) for the models applied to the next recording. */
export function createModelSelect(store: Store<AppState>, onToggle: (id: ModelId) => void): HTMLElement {
  const list = h("div", { class: "model-toggles", role: "group", "aria-labelledby": "model-select-label" });
  const root = h(
    "section",
    { class: "model-select" },
    h("h2", { id: "model-select-label", class: "section-label" }, "Models for the next recording"),
    list,
  );

  let prev: AppState | null = null;
  const render = (s: AppState): void => {
    if (
      prev &&
      prev.settings.selectedModels === s.settings.selectedModels &&
      prev.webSpeechSupported === s.webSpeechSupported &&
      prev.modelStates === s.modelStates &&
      prev.backend === s.backend
    ) {
      return;
    }
    prev = s;
    const focusedId = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.model : undefined;
    list.replaceChildren(
      ...CATALOGUE.map((entry) => {
        const unsupported = entry.id === "web-speech" && !s.webSpeechSupported;
        const selected = !unsupported && s.settings.selectedModels.includes(entry.id);
        const note = unsupported
          ? "Not supported"
          : entry.mode === "live-only"
            ? "Live"
            : s.modelStates[entry.id].cached
              ? "Downloaded"
              : "Not downloaded";
        const st = s.modelStates[entry.id];
        const approx = entry.approxSizeMb?.[s.backend?.backend ?? "wasm"];
        const size = unsupported || entry.mode === "live-only" ? null : st.cached && st.bytes > 0 ? formatBytes(st.bytes) : approx ? `${approx} MB` : null;
        const chip = h(
          "button",
          {
            type: "button",
            class: `model-toggle${st.cached || entry.mode === "live-only" ? " is-ready" : ""}`,
            "aria-pressed": String(selected),
            disabled: unsupported,
            "data-model": entry.id,
            onclick: () => onToggle(entry.id),
          },
          h("span", { class: "model-toggle-check", "aria-hidden": "true" }),
          h("span", { class: "model-toggle-name" }, shortLabel(entry.id)),
          h("span", { class: "model-toggle-note" }, note, size ? h("span", { class: "model-toggle-size" }, `, ${size}`) : null),
        );
        return chip;
      }),
    );
    if (focusedId) list.querySelector<HTMLElement>(`[data-model="${focusedId}"]`)?.focus();
  };
  render(store.get());
  store.subscribe(render);
  return root;
}
