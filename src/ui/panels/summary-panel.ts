import { summarise, type ModelSummary } from "../../metrics/summary";
import { getEntry } from "../../models/catalogue";
import type { AppState, Store } from "../../state/store";
import { MODEL_IDS, type Condition } from "../../types";
import { CONDITION_LABELS } from "../clip-list";
import { createPanel, type Panel } from "../dialog";
import { formatMs, formatPercent, h, setChildren, uid } from "../dom";

function table(caption: string, head: string[], rows: string[][]): HTMLElement {
  return h(
    "div",
    { class: "table-wrap", tabindex: 0, role: "region", "aria-label": caption },
    h(
      "table",
      null,
      h("caption", null, caption),
      h("thead", null, h("tr", null, ...head.map((c) => h("th", { scope: "col" }, c)))),
      h(
        "tbody",
        null,
        ...rows.map(([first, ...rest]) => h("tr", null, h("th", { scope: "row" }, first ?? ""), ...rest.map((c) => h("td", null, c)))),
      ),
    ),
  );
}

const dash = (s: string): string => (s === "" ? "None" : s);

function byCatalogueOrder(a: ModelSummary, b: ModelSummary): number {
  return MODEL_IDS.indexOf(a.model) - MODEL_IDS.indexOf(b.model);
}

/** Per-model medians (spec section 12). Warm-up and concurrent-recording runs are excluded. */
export function createSummaryPanel(store: Store<AppState>): Panel {
  let unsubscribe: (() => void) | null = null;
  const panel = createPanel("Summary", {
    onOpen: () => {
      render(store.get());
      unsubscribe = store.subscribe(render);
    },
    onClose: () => {
      unsubscribe?.();
      unsubscribe = null;
    },
  });
  const filterId = uid("summary-filter");
  const filter = h(
    "select",
    { id: filterId },
    h("option", { value: "" }, "All conditions"),
    ...(Object.keys(CONDITION_LABELS) as Condition[]).map((c) => h("option", { value: c }, CONDITION_LABELS[c])),
  );
  filter.addEventListener("change", () => {
    prevEntries = null;
    render(store.get());
  });
  const content = h("div");
  setChildren(
    panel.body,
    h(
      "p",
      { class: "muted" },
      "Medians over completed runs. WER ignores case and punctuation; WER with punctuation also counts . , ? ! ; : as words. Warm-up runs, runs made while recording and declined downloads are excluded. Failure rate counts runs with an error.",
    ),
    h("div", { class: "field" }, h("label", { for: filterId }, "Condition"), filter),
    content,
  );

  let prevEntries: AppState["entries"] | null = null;
  function render(s: AppState): void {
    if (prevEntries === s.entries) return;
    prevEntries = s.entries;
    const condition = (filter.value || undefined) as Condition | undefined;
    const summaries = summarise(
      s.entries.map((e) => e.entry),
      condition,
    ).sort(byCatalogueOrder);
    const local = summaries.filter((m) => m.model !== "web-speech");
    const live = summaries.find((m) => m.model === "web-speech");
    const parts: HTMLElement[] = [];
    if (local.length === 0 && !live) parts.push(h("p", null, "No runs to summarise yet."));
    if (local.length > 0) {
      parts.push(
        table(
          "Local models",
          ["Model", "Runs", "Median WER", "Median WER with punctuation", "Median processing", "Median real-time factor", "Failure rate"],
          local.map((m) => [
            getEntry(m.model).label,
            String(m.runs),
            dash(formatPercent(m.medianWer, 1)),
            dash(formatPercent(m.medianWerPunct, 1)),
            dash(formatMs(m.medianProcessingMs)),
            m.medianRtf === null ? "None" : m.medianRtf.toFixed(2),
            formatPercent(m.failureRate),
          ]),
        ),
      );
    }
    if (live) {
      parts.push(
        table(
          "Web Speech API (live)",
          ["Engine", "Runs", "Median WER", "Median WER with punctuation", "Median first text", "Median finalisation after stop", "Failure rate"],
          [
            [
              getEntry(live.model).label,
              String(live.runs),
              dash(formatPercent(live.medianWer, 1)),
              dash(formatPercent(live.medianWerPunct, 1)),
              dash(formatMs(live.medianFirstTextMs)),
              dash(formatMs(live.medianProcessingMs)),
              formatPercent(live.failureRate),
            ],
          ],
        ),
      );
    }
    setChildren(content, parts);
  }

  return panel;
}
