import type { AppState, Store } from "../../state/store";
import type { CaptureSettings, ConstraintChoice, Settings } from "../../types";
import { createPanel, type Panel } from "../dialog";
import { h, setChildren, uid } from "../dom";

const CAPTURE_LABELS: Record<keyof CaptureSettings, string> = {
  echoCancellation: "Echo cancellation",
  noiseSuppression: "Noise suppression",
  autoGainControl: "Automatic gain control",
};

const CHOICE_LABELS: Record<ConstraintChoice, string> = { default: "Browser default", on: "On", off: "Off" };


function labelled(label: string, control: HTMLElement, hint?: string): HTMLElement {
  const id = uid("setting");
  control.id = id;
  const hintEl = hint ? h("span", { class: "muted field-hint", id: `${id}-hint` }, hint) : null;
  if (hintEl) control.setAttribute("aria-describedby", hintEl.id);
  return h("div", { class: "field" }, h("label", { for: id }, label), control, hintEl);
}

/** Settings (spec section 14). Every change is applied and saved at once. */
export function createSettingsPanel(
  store: Store<AppState>,
  update: (patch: Partial<Settings>) => void,
): Panel {
  const panel = createPanel("Settings", { onOpen: () => render(store.get().settings) });

  const capture = {} as Record<keyof CaptureSettings, HTMLSelectElement>;
  for (const key of Object.keys(CAPTURE_LABELS) as (keyof CaptureSettings)[]) {
    const sel = h(
      "select",
      null,
      ...(Object.keys(CHOICE_LABELS) as ConstraintChoice[]).map((c) => h("option", { value: c }, CHOICE_LABELS[c])),
    );
    sel.addEventListener("change", () => {
      update({ capture: { ...store.get().settings.capture, [key]: sel.value as ConstraintChoice } });
    });
    capture[key] = sel;
  }

  const unload = h("input", { type: "checkbox" });
  unload.addEventListener("change", () => update({ unloadAfterBatch: unload.checked }));
  const unloadId = uid("setting");
  unload.id = unloadId;

  const timeoutMin = h("input", { type: "number", min: 1, step: 1, inputmode: "numeric" });
  timeoutMin.addEventListener("change", () => {
    const v = Number(timeoutMin.value);
    if (Number.isFinite(v) && v >= 1) update({ timeoutMinMs: Math.round(v * 1000) });
    else timeoutMin.value = String(store.get().settings.timeoutMinMs / 1000);
  });

  const multiplier = h("input", { type: "number", min: 1, step: 1, inputmode: "numeric" });
  multiplier.addEventListener("change", () => {
    const v = Number(multiplier.value);
    if (Number.isFinite(v) && v >= 1) update({ timeoutMultiplier: v });
    else multiplier.value = String(store.get().settings.timeoutMultiplier);
  });

  const lang = h("input", { type: "text", autocomplete: "off", spellcheck: "false" });
  lang.addEventListener("change", () => {
    const v = lang.value.trim();
    if (v) update({ webSpeechLang: v });
    else lang.value = store.get().settings.webSpeechLang;
  });

  setChildren(
    panel.body,
    h(
      "fieldset",
      null,
      h("legend", null, "Microphone processing"),
      h("p", { class: "muted" }, "Applies to the next recording. The values the browser actually applied are logged."),
      ...(Object.keys(CAPTURE_LABELS) as (keyof CaptureSettings)[]).map((k) => labelled(CAPTURE_LABELS[k], capture[k])),
    ),
    h(
      "fieldset",
      null,
      h("legend", null, "Local models"),
      h(
        "p",
        { class: "muted" },
        "Each model is downloaded and chosen per backend (WebGPU or WASM) in Models; the Info panel shows which backends this device offers.",
      ),
      h("div", { class: "field field-check" }, unload, h("label", { for: unloadId }, "Unload the model after each batch")),
      labelled("Minimum timeout (seconds)", timeoutMin),
      labelled(
        "Timeout multiplier",
        multiplier,
        "A run is stopped after the larger of the minimum and this multiple of the clip duration.",
      ),
    ),
    h(
      "fieldset",
      null,
      h("legend", null, "Web Speech"),
      labelled("Language", lang, "A BCP 47 language tag, for example en-GB."),
    ),
  );

  function render(s: Settings): void {
    for (const k of Object.keys(capture) as (keyof CaptureSettings)[]) capture[k].value = s.capture[k];
    unload.checked = s.unloadAfterBatch;
    timeoutMin.value = String(s.timeoutMinMs / 1000);
    multiplier.value = String(s.timeoutMultiplier);
    lang.value = s.webSpeechLang;
  }

  return panel;
}
