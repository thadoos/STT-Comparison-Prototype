import type { AppState } from "../../state/store";
import type { LocalVariantKey } from "../../types";
import { h } from "../dom";
import type { ModelBrowserMode, VariantRowContext } from "./model-browser";

export interface ManageModeActions {
  download(variant: LocalVariantKey): void;
  unqueue(variant: LocalVariantKey): void;
  remove(variant: LocalVariantKey): void;
  /** Why deleting is unavailable right now, or null. */
  blockedReason(): string | null;
  /** Why queueing a download is unavailable right now, or null. */
  downloadBlockedReason(): string | null;
}

/** Download, queue and delete per variant; nothing here selects. Web Speech has nothing to download and is not listed. */
export function createManageMode(actions: ManageModeActions, blockedReasonId: string): ModelBrowserMode {
  // Runner state is not in the store, so the blocked reasons are part of the change check.
  let prevDelete: string | null = null;
  let prevDownload: string | null = null;
  return {
    ariaLabel: "Models",
    includeWebSpeech: false,
    localRow(ctx: VariantRowContext): HTMLElement {
      const { key, state, status, model, backendLabel } = ctx;
      const deleteWhy = actions.blockedReason();
      const downloadWhy = actions.downloadBlockedReason();
      const button = (act: string, label: string, disabled: boolean, onclick: () => void, why: string | null, danger = false) =>
        h(
          "button",
          {
            type: "button",
            class: `button button-small${danger ? " button-danger" : ""}`,
            "data-key": `${act}:${key}`,
            "aria-label": `${label} ${model.label} for ${backendLabel}`,
            "aria-describedby": why !== null ? blockedReasonId : null,
            disabled: why !== null || disabled,
            onclick,
          },
          label,
        );
      const progress =
        state.downloading !== null
          ? h("progress", { max: 1, value: state.downloading, "aria-label": `${model.label} ${backendLabel} download progress` })
          : null;
      const startable = ctx.unavailable === null && ctx.app.modelStatesReady && !state.cached && state.downloading === null;
      return h(
        "li",
        { class: `mb-variant mb-variant-${status.tone}${ctx.unavailable !== null && !state.cached ? " is-dim" : ""}` },
        h(
          "div",
          { class: "mb-variant-text" },
          h("span", { class: "mb-variant-name" }, backendLabel),
          h("span", { class: "mb-variant-status" }, status.text),
          progress,
        ),
        h(
          "div",
          { class: "mb-actions" },
          state.queued
            ? button("unqueue", "Remove from queue", false, () => actions.unqueue(key), null)
            : button("download", "Download", !startable, () => actions.download(key), downloadWhy),
          button("delete", "Delete", !state.cached || state.downloading !== null, () => actions.remove(key), deleteWhy, true),
        ),
      );
    },
    changed(prev: AppState, next: AppState): boolean {
      const deleteWhy = actions.blockedReason();
      const downloadWhy = actions.downloadBlockedReason();
      const reasonsChanged = deleteWhy !== prevDelete || downloadWhy !== prevDownload;
      prevDelete = deleteWhy;
      prevDownload = downloadWhy;
      return (
        reasonsChanged ||
        prev.modelStates !== next.modelStates ||
        prev.modelStatesReady !== next.modelStatesReady ||
        prev.backendDetected !== next.backendDetected ||
        prev.device !== next.device
      );
    },
  };
}
