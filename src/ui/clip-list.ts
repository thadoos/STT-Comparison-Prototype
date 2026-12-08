import type { LogEntry } from "../log/schema";
import { legacyOf, type AppState } from "../state/store";
import type { Clip, ClipTags, ClipType, Condition } from "../types";
import { formatDuration, h, setChildren, uid } from "./dom";
import { renderRow, rowsForClip, sameRows, type RowContext, type RowData } from "./result-rows";

export interface ClipActions {
  play(clip: Clip): void;
  setReference(clip: Clip, text: string): void;
  useAsReference(clip: Clip, text: string): void;
  copyText(text: string): void;
  setTags(clip: Clip, tags: ClipTags): void;
  rerun(clip: Clip): void;
  rerunMany(clips: Clip[], includeFinished: boolean): void;
  remove(clip: Clip): void | Promise<void>;
}

export const CONDITION_LABELS: Record<Condition, string> = {
  normal: "Normal",
  "simulated-mild": "Simulated mild",
  "simulated-moderate": "Simulated moderate",
  "simulated-severe": "Simulated severe",
  noisy: "Noisy",
};

/** Shown in place of Play and Re-run for imported clips. */
export const NO_AUDIO_LABEL = "Imported, no audio";

export const TYPE_LABELS: Record<ClipType, string> = {
  command: "Command",
  sentence: "Sentence",
  "free-speech": "Free speech",
};

/** The editable card for one clip: fields, actions and per-model result rows. */
export interface ClipCard {
  root: HTMLElement;
  /** Syncs the card with the clip and its log entries; keeps focus and edits in the inputs. */
  update(s: AppState, clip: Clip, entries: LogEntry[]): void;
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
export function syncValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  if (document.activeElement !== el && el.value !== value) el.value = value;
}

export function createClipCard(clip: Clip, actions: ClipActions, getClip: (id: string) => Clip | undefined): ClipCard {
  const current = (): Clip => getClip(clip.id) ?? clip;
  const headingId = uid("clip");
  const play = h("button", { type: "button", class: "button button-primary", onclick: () => actions.play(current()) }, "Play");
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
      { class: "clip-left" },
      h(
        "div",
        { class: "clip-header" },
        h("h3", { id: headingId, class: "visually-hidden" }, `Clip ${clip.index}`),
        h("span", { class: "clip-duration" }, `Duration ${formatDuration(clip.stats.durationMs)}`),
        ...warnings,
      ),
      h(
        "div",
        { class: "clip-fields" },
        h("div", { class: "field-wide" }, field("Reference text", reference)),
        field("Condition", condition),
        field("Type", type),
        field("Note", note),
      ),
      h(
        "div",
        { class: "clip-actions" },
        ...(clip.wav === null
          ? [h("span", { class: "muted" }, NO_AUDIO_LABEL)]
          : [
              play,
              h("button", { type: "button", class: "button", "aria-label": `Re-run clip ${clip.index}`, onclick: () => actions.rerun(current()) }, "Re-run"),
            ]),
        h("button", {
            type: "button",
            class: "button button-text button-text-danger",
            "aria-label": `Delete clip ${clip.index}`,
            onclick: () => actions.remove(current()),
          }, "Delete"),
      ),
    ),
    h("div", { class: "clip-right" }, h("p", { class: "results-heading", "aria-hidden": "true" }, "Model results"), results),
  );
  let rows: RowData[] = [];
  /** Reference text the rows were last rendered against. */
  let renderedReference: string | null = null;
  const update = (s: AppState, latest: Clip, entries: LogEntry[]): void => {
    syncValue(reference, latest.referenceText);
    syncValue(condition, latest.tags.condition);
    syncValue(type, latest.tags.type);
    syncValue(note, latest.tags.note);
    const playing = s.playingClipId === latest.id;
    play.textContent = playing ? "Stop" : "Play";
    play.setAttribute("aria-label", `${playing ? "Stop" : "Play"} clip ${latest.index}`);
    const next = rowsForClip(latest, s.runs, entries, legacyOf(s));
    if (sameRows(next, rows) && renderedReference === latest.referenceText) return;
    rows = next;
    renderedReference = latest.referenceText;
    const ctx: RowContext = {
      clip: latest,
      onUseAsReference: (text) => {
        // Blur first so the reference input accepts the new value from state.
        reference.blur();
        actions.useAsReference(getClip(latest.id) ?? latest, text);
      },
      onCopy: (text) => actions.copyText(text),
    };
    setChildren(results, next.map((r) => renderRow(r, ctx)));
  };
  return { root, update };
}
