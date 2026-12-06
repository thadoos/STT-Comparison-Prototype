import { legacyOf, type AppState, type Store } from "../state/store";
import type { Clip } from "../types";
import type { LogEntry } from "../log/schema";
import { formatDuration, h } from "./dom";
import { clipHash } from "./route";
import { latestWebSpeechText, statusSummary } from "./queue-text";
import { rowsForClip, sameRows, type RowData } from "./result-rows";

export interface QueueActions {
  play(clip: Clip): void;
  remove(clip: Clip): void;
  setReference(clip: Clip, text: string): void;
  useAsReference(clip: Clip, text: string): void;
}

interface Row {
  clip: Clip;
  root: HTMLElement;
  play: HTMLButtonElement;
  reference: HTMLInputElement;
  /** The read-only view of the reference text, shown until Edit is pressed. */
  shown: HTMLElement;
  showText(text: string): void;
  /** What the tester typed that the store has not caught up with yet (saves are debounced). */
  draft: { value: string | null };
  suggest: HTMLElement;
  suggestText: HTMLElement;
  useButton: HTMLButtonElement;
  summary: HTMLElement;
  /** Web Speech text last drawn, so the suggestion only changes when it does. */
  heard: string;
  rows: RowData[];
}

function createRow(clip: Clip, actions: QueueActions, getClip: (id: string) => Clip | undefined): Row {
  const current = (): Clip => getClip(clip.id) ?? clip;
  const play = h("button", { type: "button", class: "button button-small", onclick: () => actions.play(current()) }, "Play");
  const draft: { value: string | null } = { value: null };
  const reference = h("input", {
    type: "text",
    class: "queue-reference",
    autocomplete: "off",
    spellcheck: "false",
    placeholder: "What was said (Enter to finish)",
    "aria-label": `Reference text for clip ${clip.index}`,
    hidden: true,
  });
  const shownText = h("span", { class: "queue-ref-text" });
  const editButton = h("button", { type: "button", class: "button button-small button-text" }, "Edit");
  const shown = h("div", { class: "queue-ref" }, h("span", { class: "queue-ref-label" }, "Reference"), shownText, editButton);
  let editing = false;
  const showText = (text: string): void => {
    const t = text.trim();
    shownText.textContent = t === "" ? "Not set" : t;
    shownText.classList.toggle("is-empty", t === "");
    editButton.textContent = t === "" ? "Set" : "Edit";
    editButton.setAttribute("aria-label", `${t === "" ? "Set" : "Edit"} reference text for clip ${clip.index}`);
  };
  const enterEdit = (): void => {
    editing = true;
    reference.value = draft.value ?? current().referenceText;
    shown.hidden = true;
    reference.hidden = false;
    reference.focus();
    reference.select();
  };
  const exitEdit = (refocus: boolean): void => {
    if (!editing) return;
    editing = false;
    draft.value = reference.value;
    showText(reference.value);
    reference.hidden = true;
    shown.hidden = false;
    if (refocus) editButton.focus();
  };
  editButton.addEventListener("click", enterEdit);
  reference.addEventListener("input", () => {
    draft.value = reference.value;
    actions.setReference(current(), reference.value);
  });
  reference.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === "Escape") {
      e.preventDefault();
      exitEdit(true);
    }
  });
  reference.addEventListener("blur", () => exitEdit(false));
  showText(clip.referenceText);
  const suggestText = h("span", { class: "queue-suggest-text" });
  const useButton = h("button", { type: "button", class: "button button-small" }, "Use as reference");
  useButton.addEventListener("click", () => {
    const text = suggestText.textContent ?? "";
    actions.useAsReference(current(), text);
    draft.value = text;
    reference.value = text;
    showText(text);
  });
  const suggest = h(
    "div",
    { class: "queue-suggest", hidden: true },
    h("span", { class: "queue-suggest-label" }, "Web Speech heard"),
    suggestText,
    useButton,
  );
  const summary = h("span", { class: "queue-summary" });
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
    h("div", { class: "queue-body" }, shown, reference, suggest, summary),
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
  return { clip, root, play, reference, shown, showText, draft, suggest, suggestText, useButton, summary, heard: "", rows: [] };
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
      const entries = byClip.get(clip.id) ?? [];
      const data = rowsForClip(clip, s.runs, entries, legacyOf(s));
      if (!sameRows(data, row.rows)) {
        row.rows = data;
        row.summary.textContent = statusSummary(data);
      }
      if (row.draft.value !== null && clip.referenceText === row.draft.value) row.draft.value = null;
      if (row.reference.hidden) row.showText(row.draft.value ?? clip.referenceText);
      const heard = latestWebSpeechText(entries);
      if (heard !== row.heard) {
        row.heard = heard;
        row.suggestText.textContent = heard;
        row.suggest.hidden = heard === "";
      }
      const isReference = heard !== "" && (row.draft.value ?? clip.referenceText).trim() === heard;
      row.useButton.disabled = isReference;
      row.useButton.textContent = isReference ? "Is reference" : "Use as reference";
      if (list.children[i] !== row.root) list.insertBefore(row.root, list.children[i] ?? null);
    });
    empty.hidden = ordered.length > 0;
  };
  const root = h("div", { class: "queue" }, empty, list);
  render(store.get());
  store.subscribe(render);
  return root;
}
