import { h } from "./dom";

export interface Panel {
  dialog: HTMLDialogElement;
  body: HTMLElement;
  open(): void;
  close(): void;
}

/**
 * A modal panel with a heading and a visible close button. Focus returns to the element
 * that had it when the panel opened. `onOpen`/`onClose` let callers subscribe while open.
 */
export function createPanel(title: string, hooks: { onOpen?: () => void; onClose?: () => void } = {}): Panel {
  const headingId = `panel-${title.toLowerCase().replace(/\W+/g, "-")}`;
  const body = h("div", { class: "panel-body" });
  const dialog = h(
    "dialog",
    { class: "panel", "aria-labelledby": headingId },
    h(
      "div",
      { class: "panel-header" },
      h("h2", { id: headingId }, title),
      h("button", { type: "button", class: "button", onclick: () => dialog.close() }, "Close"),
    ),
    body,
  );
  let opener: HTMLElement | null = null;
  dialog.addEventListener("close", () => {
    hooks.onClose?.();
    opener?.focus();
    opener = null;
  });
  // Click on the backdrop closes the panel.
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });
  document.body.append(dialog);
  return {
    dialog,
    body,
    open() {
      if (dialog.open) return;
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      hooks.onOpen?.();
      dialog.showModal();
    },
    close() {
      dialog.close();
    },
  };
}

/**
 * Asks a yes/no question in a modal dialog. Escape or Cancel resolves `false`.
 * With `danger`, the confirm button is styled as destructive and Cancel gets focus.
 */
export function confirmDialog(
  title: string,
  body: string,
  confirmLabel: string,
  opts: { danger?: boolean } = {},
): Promise<boolean> {
  const choice: Choice = opts.danger
    ? { value: "confirm", label: confirmLabel, danger: true }
    : { value: "confirm", label: confirmLabel, primary: true };
  return choiceDialog(title, body, [choice]).then((v) => v === "confirm");
}

export interface Choice {
  value: string;
  label: string;
  primary?: boolean;
  danger?: boolean;
}

/**
 * Offers several actions; resolves the chosen value, or `null` on Cancel or Escape.
 * The first choice gets focus, unless it is destructive and there is a Cancel button.
 */
export function choiceDialog(
  title: string,
  body: string | Node,
  choices: Choice[],
  cancelLabel: string | null = "Cancel",
): Promise<string | null> {
  return new Promise((resolve) => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const headingId = `confirm-${Math.random().toString(36).slice(2)}`;
    let result: string | null = null;
    const buttons = choices.map((c) =>
      h(
        "button",
        {
          type: "button",
          class: `button${c.primary ? " button-primary" : ""}${c.danger ? " button-danger" : ""}`,
          onclick: () => {
            result = c.value;
            dialog.close();
          },
        },
        c.label,
      ),
    );
    const cancel =
      cancelLabel === null
        ? null
        : h("button", { type: "button", class: "button", onclick: () => dialog.close() }, cancelLabel);
    const dialog = h(
      "dialog",
      { class: "panel confirm", "aria-labelledby": headingId },
      h("h2", { id: headingId }, title),
      typeof body === "string" ? h("p", null, body) : body,
      h(
        "div",
        { class: "dialog-actions" },
        cancel,
        ...buttons,
      ),
    );
    dialog.addEventListener("close", () => {
      dialog.remove();
      opener?.focus();
      resolve(result);
    });
    document.body.append(dialog);
    dialog.showModal();
    (choices[0]?.danger && cancel ? cancel : buttons[0])?.focus();
  });
}
