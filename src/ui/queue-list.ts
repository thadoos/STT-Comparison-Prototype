import { variantParts } from "../models/variant";
import { legacyOf, type AppState, type Store } from "../state/store";
import type { Clip } from "../types";
import type { LogEntry } from "../log/schema";
import { formatDuration, h, setChildren } from "./dom";
import { clipHash } from "./route";
import { chipStatus, rowsForClip, sameRows, type RowData } from "./result-rows";

export interface QueueActions {
  play(clip: Clip): void;
  remove(clip: Clip): void;
}

interface Row {
  clip: Clip;
  root: HTMLElement;
  play: HTMLButtonElement;
  chips: HTMLUListElement;
  rows: RowData[];
}

function createRow(clip: Clip, actions: QueueActions, getClip: (id: string) => Clip | undefined): Row {
  const current = (): Clip => getClip(clip.id) ?? clip;
  const play = h("button", { type: "button", class: "button button-small", onclick: () => actions.play(current()) }, "Play");
  const chips = h("ul", { class: "queue-chips", "aria-label": `Models for clip ${clip.index}` });
  const root = h(
    "li",
    { class: "queue-row", "data-clip": clip.id },
    h(
      "div",
      { class: "queue-id" },
      h(
        "a",
        {
          class: "queue-title",
          href: clipHash(clip.id),
          "aria-label": `Open results for clip ${clip.index}`,
        },
        `Clip ${clip.index}`,
      ),
      h("span", { class: "clip-duration" }, formatDuration(clip.stats.durationMs)),
    ),
    chips,
    h(
      "div",
      { class: "queue-actions" },
      play,
      h(
        "a",
        {
          class: "button button-small button-text",
          href: clipHash(clip.id),
          "aria-label": `Results for clip ${clip.index}`,
        },
        "Results",
      ),
      h(
        "button",
        {
          type: "button",
          class: "button button-small button-text button-text-danger",
          "aria-label": `Delete clip ${clip.index}`,
          onclick: () => actions.remove(current()),
        },
        "Delete",
      ),
    ),
  );
  return { clip, root, play, chips, rows: [] };
}

/** Compact queue: one slim row per clip, newest first, keyed by clip id. */
export function createQueueList(store: Store<AppState>, actions: QueueActions): HTMLElement {
  const list = h("ul", { class: "queue-list" });
  const empty = h("p", { class: "empty-state" }, "No clips yet. Record a clip with the microphone, then press Process clips to run the selected models on it.");
  const rows = new Map<string, Row>();
  const getClip = (id: string): Clip | undefined => store.get().clips.find((c) => c.id === id);

  let prev: AppState | null = null;
  const render = (s: AppState): void => {
    if (
      prev &&
      prev.clips === s.clips &&
      prev.runs === s.runs &&
      prev.entries === s.entries &&
      prev.playingClipId === s.playingClipId
    ) {
      return;
    }
    prev = s;
    const byClip = new Map<string, LogEntry[]>();
    for (const { entry } of s.entries) {
      const l = byClip.get(entry.clipId);
      if (l) l.push(entry);
      else byClip.set(entry.clipId, [entry]);
    }
    const ordered = [...s.clips].sort((a, b) => b.index - a.index);
    const live = new Set(ordered.map((c) => c.id));
    for (const [id, row] of rows) {
      if (!live.has(id)) {
        row.root.remove();
        rows.delete(id);
      }
    }
    ordered.forEach((clip, i) => {
      let row = rows.get(clip.id);
      if (!row) {
        row = createRow(clip, actions, getClip);
        rows.set(clip.id, row);
      }
      row.clip = clip;
      const playing = s.playingClipId === clip.id;
      row.play.textContent = playing ? "Stop" : "Play";
      row.play.setAttribute("aria-label", `${playing ? "Stop" : "Play"} clip ${clip.index}`);
      const data = rowsForClip(clip, s.runs, byClip.get(clip.id) ?? [], legacyOf(s));
      if (!sameRows(data, row.rows)) {
        row.rows = data;
        setChildren(
          row.chips,
          data.map((r) => {
            const st = chipStatus(r);
            const parts = variantParts(r.variant);
            return h(
              "li",
              { class: `queue-chip status-${st.tone}` },
              h(
                "span",
                { class: "queue-chip-label" },
                parts.name,
                parts.backend ? h("span", { class: "variant-tag" }, parts.backend) : null,
              ),
              h("span", { class: "queue-chip-state" }, st.text),
            );
          }),
        );
      }
      if (list.children[i] !== row.root) list.insertBefore(row.root, list.children[i] ?? null);
    });
    empty.hidden = ordered.length > 0;
  };
  const root = h("div", { class: "queue" }, empty, list);
  render(store.get());
  store.subscribe(render);
  return root;
}
