import type { AppState, Store } from "../state/store";
import { h, uid } from "./dom";

export interface ScriptPickerActions {
  setOn(on: boolean): void;
  /** Swaps the sentence shown for another one. */
  next(): void;
}

/**
 * Chooses between recording whatever you like ("Custom") and reading from a script, where a sentence
 * is shown to read aloud and becomes the clip's reference text. Locked while recording.
 */
export function createScriptPicker(store: Store<AppState>, actions: ScriptPickerActions): HTMLElement {
  const group = uid("reading-mode");
  const radio = (on: boolean, label: string): { input: HTMLInputElement; label: HTMLElement } => {
    const input = h("input", { type: "radio", name: group, value: on ? "script" : "custom", class: "visually-hidden" });
    input.addEventListener("change", () => {
      if (input.checked) actions.setOn(on);
    });
    return { input, label: h("label", { class: "segment" }, input, h("span", null, label)) };
  };
  const custom = radio(false, "Custom");
  const script = radio(true, "Script");
  const sentence = h("p", { class: "script-sentence" });
  const nextButton = h("button", { type: "button", class: "button button-small", onclick: () => actions.next() }, "New sentence");
  const prompt = h(
    "div",
    { class: "script-prompt", hidden: true },
    h("span", { class: "script-label" }, "Read this aloud"),
    sentence,
    nextButton,
  );
  const root = h(
    "div",
    { class: "script-picker" },
    h("div", { class: "segmented", role: "radiogroup", "aria-label": "What to record" }, custom.label, script.label),
    prompt,
  );

  let prev: AppState | null = null;
  const render = (s: AppState): void => {
    if (prev && prev.script === s.script && prev.recording === s.recording && prev.micBusy === s.micBusy) return;
    prev = s;
    custom.input.checked = !s.script.on;
    script.input.checked = s.script.on;
    const locked = s.recording || s.micBusy;
    custom.input.disabled = locked;
    script.input.disabled = locked;
    nextButton.disabled = locked;
    prompt.hidden = !s.script.on;
    sentence.textContent = s.script.sentence;
  };
  render(store.get());
  store.subscribe(render);
  return root;
}
