import type { LogEntry } from "../log/schema";
import type { AppState, Store } from "../state/store";
import type { Clip } from "../types";
import { createClipCard, type ClipActions, type ClipCard } from "./clip-list";
import { h, setChildren } from "./dom";
import { clipHash, resultsHash } from "./route";

export interface ClipPage {
  element: HTMLElement;
  /** The page heading, focused on navigation. */
  heading: HTMLElement;
  /** Shows the clip with this id (or the not-found state) and keeps it live as the store changes. */
  show(clipId: string): void;
  /** Short page title for the current clip, e.g. "Clip 3" or "Clip not found". */
  title(): string;
}

/** Detail page for one clip: the full editable card plus links back and to the neighbouring clips. */
export function createClipPage(store: Store<AppState>, actions: ClipActions): ClipPage {
  const heading = h("h2", { id: "clip-heading", class: "page-title", tabindex: -1 });
  const nav = h("div", { class: "clip-page-nav" });
  const body = h("div", { class: "clip-page-body" });
  const element = h(
    "section",
    { class: "clip-page", "aria-labelledby": "clip-heading" },
    h(
      "div",
      { class: "clips-header clip-page-header" },
      h("a", { class: "button button-text back-link", href: resultsHash() }, "← Back to comparison"),
      heading,
      nav,
      h("p", { class: "page-sub" }, "The reference, tags and each model's transcript for this clip."),
    ),
    body,
  );

  let clipId: string | null = null;
  let card: ClipCard | null = null;
  let cardClipId: string | null = null;
  let navKey = "";
  let titleText = "Clip not found";
  let prev: AppState | null = null;
  const getClip = (id: string): Clip | undefined => store.get().clips.find((c) => c.id === id);

  function render(s: AppState, force: boolean): void {
    if (
      !force &&
      prev &&
      prev.clips === s.clips &&
      prev.runs === s.runs &&
      prev.entries === s.entries &&
      prev.playingClipId === s.playingClipId
    ) {
      return;
    }
    prev = s;
    const sorted = [...s.clips].sort((a, b) => a.index - b.index);
    const at = clipId === null ? -1 : sorted.findIndex((c) => c.id === clipId);
    const clip = at >= 0 ? sorted[at] : undefined;
    if (!clip) {
      titleText = "Clip not found";
      heading.textContent = titleText;
      card = null;
      cardClipId = null;
      navKey = "";
      setChildren(nav);
      setChildren(
        body,
        h(
          "p",
          { class: "empty-state" },
          "This clip does not exist. It may have been deleted. ",
          h("a", { href: resultsHash() }, "← Back to the comparison"),
          ".",
        ),
      );
      return;
    }
    titleText = `Clip ${clip.index}`;
    heading.textContent = titleText;
    const older = sorted[at - 1];
    const newer = sorted[at + 1];
    // Rebuilt only when it changes, so a focused link survives live updates.
    const key = `${clip.id}|${older?.id ?? ""}|${older?.index ?? ""}|${newer?.id ?? ""}|${newer?.index ?? ""}`;
    if (key !== navKey) {
      navKey = key;
      setChildren(
        nav,
        older ? h("a", { class: "button button-small", href: clipHash(older.id) }, `Older: Clip ${older.index}`) : null,
        newer ? h("a", { class: "button button-small", href: clipHash(newer.id) }, `Newer: Clip ${newer.index}`) : null,
      );
    }
    if (!card || cardClipId !== clip.id) {
      card = createClipCard(clip, actions, getClip);
      cardClipId = clip.id;
      setChildren(body, card.root);
    }
    const entries: LogEntry[] = [];
    for (const { entry } of s.entries) if (entry.clipId === clip.id) entries.push(entry);
    card.update(s, clip, entries);
  }

  store.subscribe((s) => render(s, false));
  render(store.get(), true);

  return {
    element,
    heading,
    show(id) {
      clipId = id;
      render(store.get(), true);
    },
    title: () => titleText,
  };
}
