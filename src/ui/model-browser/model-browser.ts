import { backendUnavailableReason } from "../../device/backends";
import { approxSizeMb } from "../../models/catalogue";
import { BACKEND_LABELS, variantKey } from "../../models/variant";
import type { AppState, ModelState, Store } from "../../state/store";
import { LOCAL_BACKENDS, type LocalBackend, type LocalVariantKey } from "../../types";
import { h } from "../dom";
import { familyIcon } from "./family-icons";
import { browserFamilies, variantStatus, type BrowserFamily, type BrowserFamilyId, type BrowserModel, type VariantStatus } from "./groups";

/** What a mode needs to draw one local variant. */
export interface VariantRowContext {
  key: LocalVariantKey;
  model: BrowserModel;
  backend: LocalBackend;
  backendLabel: string;
  state: ModelState;
  status: VariantStatus;
  /** Why this backend cannot run here, or null. */
  unavailable: string | null;
  app: AppState;
}

/**
 * How one use of the browser behaves. The browser draws the family rail, the model list and the
 * rows' shared structure; a mode supplies the rows' controls, so selecting and downloading share
 * everything else.
 */
export interface ModelBrowserMode {
  ariaLabel: string;
  includeWebSpeech: boolean;
  /** One local variant row (an `li`). */
  localRow(ctx: VariantRowContext): HTMLElement;
  /** The Web Speech row (an `li`); only called when `includeWebSpeech`. */
  webSpeechRow?(app: AppState): HTMLElement;
  /** Number shown on a family's rail item; 0 shows none. */
  badge?(family: BrowserFamilyId, app: AppState): number;
  /** Whether going from `prev` to `next` needs a redraw. */
  changed(prev: AppState, next: AppState): boolean;
}

let instances = 0;

/** The family rail with the chosen family's models beside it; see `ModelBrowserMode`. */
export function createModelBrowser(store: Store<AppState>, mode: ModelBrowserMode): HTMLElement {
  const id = `mb${++instances}`;
  const families = browserFamilies(mode.includeWebSpeech);
  let activeId: BrowserFamilyId = families[0]?.id ?? "whisper";
  const rail = h("div", { class: "mb-rail", role: "tablist", "aria-orientation": "vertical", "aria-label": `${mode.ariaLabel} families` });
  const panel = h("div", { class: "mb-panel", role: "tabpanel", tabindex: 0 });
  const root = h("div", { class: "model-browser" }, rail, panel);

  const tabId = (f: BrowserFamily): string => `${id}-tab-${f.id}`;

  function select(next: BrowserFamilyId, focus: boolean): void {
    activeId = next;
    draw(store.get());
    if (focus) rail.querySelector<HTMLElement>(`[data-family="${next}"]`)?.focus();
  }

  function onRailKey(e: KeyboardEvent): void {
    const keys = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    const at = families.findIndex((f) => f.id === activeId);
    const last = families.length - 1;
    const to =
      e.key === "Home" ? 0 : e.key === "End" ? last : e.key === "ArrowUp" || e.key === "ArrowLeft" ? (at <= 0 ? last : at - 1) : at >= last ? 0 : at + 1;
    const target = families[to];
    if (target) select(target.id, true);
  }

  function modelBlock(model: BrowserModel, app: AppState): HTMLElement {
    const f16 = app.backendDetected?.hasShaderF16 ?? false;
    const rows = LOCAL_BACKENDS.map((backend) => {
      const key = variantKey(model.id as never, backend);
      const state = app.modelStates[key];
      const unavailable = backendUnavailableReason(app.backendDetected, backend);
      const mb = approxSizeMb(model.id, backend, f16);
      return mode.localRow({
        key,
        model,
        backend,
        backendLabel: BACKEND_LABELS[backend],
        state,
        status: variantStatus({ state, ready: app.modelStatesReady, mb, unavailable }),
        unavailable,
        app,
      });
    });
    return h(
      "section",
      { class: "mb-model", "aria-label": model.label },
      h("h3", { class: "mb-model-name" }, model.shortLabel),
      h("ul", { class: "mb-variants" }, ...rows),
    );
  }

  function draw(app: AppState): void {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusedKey = active?.dataset.key;
    const focusedFamily = active?.dataset.family;
    rail.replaceChildren(
      ...families.map((f) => {
        const count = mode.badge?.(f.id, app) ?? 0;
        const selected = f.id === activeId;
        return h(
          "button",
          {
            type: "button",
            class: "mb-tab",
            role: "tab",
            id: tabId(f),
            "data-family": f.id,
            "aria-selected": String(selected),
            "aria-controls": `${id}-panel`,
            tabindex: selected ? 0 : -1,
            onclick: () => select(f.id, true),
            onkeydown: (e) => onRailKey(e as KeyboardEvent),
          },
          familyIcon(f.id),
          h("span", { class: "mb-tab-label" }, f.label),
          count > 0 ? h("span", { class: "mb-badge", "aria-label": `${count} selected` }, String(count)) : null,
        );
      }),
    );
    const family = families.find((f) => f.id === activeId) ?? families[0];
    panel.id = `${id}-panel`;
    if (family) panel.setAttribute("aria-labelledby", tabId(family));
    panel.replaceChildren(
      ...(family
        ? family.id === "web-speech"
          ? [h("ul", { class: "mb-variants mb-variants-flat" }, mode.webSpeechRow?.(app) ?? null)]
          : family.models.map((m) => modelBlock(m, app))
        : []),
    );
    if (focusedKey) root.querySelector<HTMLElement>(`[data-key="${focusedKey}"]`)?.focus();
    else if (focusedFamily) root.querySelector<HTMLElement>(`[data-family="${focusedFamily}"]`)?.focus();
  }

  let prev: AppState | null = null;
  const render = (s: AppState): void => {
    if (prev && !mode.changed(prev, s)) return;
    prev = s;
    draw(s);
  };
  render(store.get());
  store.subscribe(render);
  return root;
}
