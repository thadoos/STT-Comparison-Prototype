import type { LogEntry } from "../log/schema";
import type { AppState, Store } from "../state/store";
import type { Clip, ClipTags, ClipType, Condition } from "../types";
import { formatDuration, h, setChildren, uid } from "./dom";
import { renderRow, rowsForClip, sameRows, type RowData } from "./result-rows";

export interface ClipActions {
  play(clip: Clip): void;
  setReference(clip: Clip, text: string): void;
  setTags(clip: Clip, tags: ClipTags): void;
  rerun(clip: Clip): void;
  remove(clip: Clip): void;
}

export const CONDITION_LABELS: Record<Condition, string> = {
  normal: "Normal",
  "simulated-mild": "Simulated mild",
  "simulated-moderate": "Simulated moderate",
  "simulated-severe": "Simulated severe",
  noisy: "Noisy",
};

export const TYPE_LABELS: Record<ClipType, string> = {
  command: "Command",
  sentence: "Sentence",
  "free-speech": "Free speech",
};

interface Card {
  clip: Clip;
  root: HTMLElement;
  play: HTMLButtonElement;
  reference: HTMLInputElement;
  condition: HTMLSelectElement;
  type: HTMLSelectElement;
  note: HTMLInputElement;
  results: HTMLUListElement;
  rows: RowData[];
}

function field(label: string, control: HTMLElement): HTMLElement {
  const id = uid("field");
  control.id = id;
  return h("div", { class: "field" }, h("label", { for: id }, label), control);
}

function select<T extends string>(labels: Record<T, string>, value: T): HTMLSelectElement {
  const el = h(
    "select",
    null,
    ...(Object.keys(labels) as T[]).map((k) => h("option", { value: k }, labels[k])),
  );
  el.value = value;
  return el;
}

/** Updates an input from state unless the tester is editing it. */
function syncValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  if (document.activeElement !== el && el.value !== value) el.value = value;
}

function createCard(clip: Clip, actions: ClipActions, getClip: (id: string) => Clip | undefined): Card {
  const current = (): Clip => getClip(clip.id) ?? clip;
  const headingId = uid("clip");
  const play = h("button", { type: "button", class: "button", onclick: () => actions.play(current()) }, "Play");
  const reference = h("input", {
    type: "text",
    autocomplete: "off",
    spellcheck: "false",
    placeholder: "What was said",
  });
  reference.value = clip.referenceText;
  reference.addEventListener("input", () => actions.setReference(current(), reference.value));
  const condition = select(CONDITION_LABELS, clip.tags.condition);
  const type = select(TYPE_LABELS, clip.tags.type);
  const note = h("input", { type: "text", autocomplete: "off" });
  note.value = clip.tags.note;
  const tagsChanged = (): void =>
    actions.setTags(current(), {
      condition: condition.value as Condition,
      type: type.value as ClipType,
      note: note.value,
    });
  condition.addEventListener("change", tagsChanged);
  type.addEventListener("change", tagsChanged);
  note.addEventListener("input", tagsChanged);

  const warnings = [
    clip.stats.tooQuiet ? h("span", { class: "badge badge-warn" }, "Too quiet") : null,
    clip.stats.clipped ? h("span", { class: "badge badge-warn" }, "Clipped") : null,
  ];
  const results = h("ul", { class: "results", "aria-label": `Results for clip ${clip.index}` });
  const root = h(
    "article",
    { class: "clip", "aria-labelledby": headingId, "data-clip": clip.id },
    h(
      "div",
      { class: "clip-header" },
      h("h3", { id: headingId }, `Clip ${clip.index}`),
      h("span", { class: "clip-duration" }, formatDuration(clip.stats.durationMs)),
      ...warnings,
      h("span", { class: "spacer" }),
      play,
    ),
    h(
      "div",
      { class: "clip-fields" },
      h("div", { class: "field-wide" }, field("Reference text", reference)),
      field("Condition", condition),
      field("Type", type),
      field("Note", note),
    ),
    results,
    h(
      "div",
      { class: "clip-actions" },
      h("button", { type: "button", class: "button", "aria-label": `Re-run clip ${clip.index}`, onclick: () => actions.rerun(current()) }, "Re-run"),
      h("button", {
          type: "button",
          class: "button button-danger",
          "aria-label": `Delete clip ${clip.index}`,
          onclick: () => actions.remove(current()),
        }, "Delete"),
    ),
  );
  return { clip, root, play, reference, condition, type, note, results, rows: [] };
}

/** Clip cards, newest first. Cards are keyed by clip id so inputs keep focus across renders. */
export function createClipList(store: Store<AppState>, actions: ClipActions): HTMLElement {
  const list = h("div", { class: "clip-list" });
  const empty = h("p", { class: "empty-state" }, "No clips yet. Record one to compare models.");
  const cards = new Map<string, Card>();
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
      const list = byClip.get(entry.clipId);
      if (list) list.push(entry);
      else byClip.set(entry.clipId, [entry]);
    }
    const ordered = [...s.clips].sort((a, b) => b.index - a.index);
    const live = new Set(ordered.map((c) => c.id));
    for (const [id, card] of cards) {
      if (!live.has(id)) {
        card.root.remove();
        cards.delete(id);
      }
    }
    ordered.forEach((clip, i) => {
      let card = cards.get(clip.id);
      if (!card) {
        card = createCard(clip, actions, getClip);
        cards.set(clip.id, card);
      }
      card.clip = clip;
      syncValue(card.reference, clip.referenceText);
      syncValue(card.condition, clip.tags.condition);
      syncValue(card.type, clip.tags.type);
      syncValue(card.note, clip.tags.note);
      const playing = s.playingClipId === clip.id;
      card.play.textContent = playing ? "Stop" : "Play";
      card.play.setAttribute("aria-label", `${playing ? "Stop" : "Play"} clip ${clip.index}`);
      const rows = rowsForClip(clip, s.runs, byClip.get(clip.id) ?? []);
      if (!sameRows(rows, card.rows)) {
        card.rows = rows;
        setChildren(card.results, rows.map(renderRow));
      }
      // Move only when out of place: moving a node drops focus inside it.
      if (list.children[i] !== card.root) list.insertBefore(card.root, list.children[i] ?? null);
    });
    empty.hidden = ordered.length > 0;
  };
  const root = h("div", null, empty, list);
  render(store.get());
  store.subscribe(render);
  return root;
}
