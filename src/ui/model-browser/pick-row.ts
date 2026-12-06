import type { VariantKey } from "../../types";
import { h } from "../dom";

/** The toggle every selecting mode draws for a variant: a check, its name and a status line. Disabled when it cannot be chosen. */
export function pickButton(opts: {
  key: VariantKey;
  name: string;
  status: string;
  selected: boolean;
  selectable: boolean;
  /** Accessible name before the status, e.g. "tiny.en on WebGPU". */
  label: string;
  onToggle(key: VariantKey): void;
}): HTMLElement {
  const { key, name, status, selected, selectable, label, onToggle } = opts;
  return h(
    "button",
    {
      type: "button",
      class: "mb-pick",
      "aria-pressed": String(selected),
      "aria-label": `${label}, ${status}`,
      "data-key": key,
      disabled: !selectable,
      onclick: () => onToggle(key),
    },
    h("span", { class: "mb-check", "aria-hidden": "true" }),
    h("span", { class: "mb-variant-text" }, h("span", { class: "mb-variant-name" }, name), h("span", { class: "mb-variant-status" }, status)),
  );
}
