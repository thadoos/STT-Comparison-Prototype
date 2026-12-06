import { buildMatrix, formatMetric, type MatrixMetric } from "../metrics/matrix";
import { getEntry } from "../models/catalogue";
import { isLocalVariantKey, modelOf } from "../models/variant";
import { legacyOf, type AppState, type Store } from "../state/store";
import { formatDuration, h, setChildren, uid } from "./dom";
import { CONDITION_LABELS, TYPE_LABELS } from "./clip-list";
import { backendLabels, bestModels, cellView, totalsText } from "./compare-logic";
import { createResourcesView } from "./resources-view";
import { clipHash } from "./route";

const METRICS: { id: MatrixMetric; label: string; /** Visible text when it differs from `label`. */ short?: string }[] = [
  { id: "wer", label: "Word error rate" },
  { id: "werPunct", label: "Word error rate with punctuation", short: "With punctuation" },
  { id: "firstText", label: "First text" },
  { id: "finalLatency", label: "Final latency" },
  { id: "rtf", label: "Speed (RTF)" },
];

/** Remembered for the session; the page is created once but a re-created page keeps the choice. */
let chosenMetric: MatrixMetric = "wer";

type CompareView = "results" | "resources";
const VIEWS: { id: CompareView; label: string }[] = [
  { id: "results", label: "Results" },
  { id: "resources", label: "Memory and lag" },
];
let chosenView: CompareView = "results";

export interface ComparePageOptions {
  /** Called when a row is clicked. Defaults to navigating to the clip hash. */
  onOpenClip?(clipId: string): void;
  /** Opens the model filter. */
  openFilter?(): void;
}

/** Stats across clips: one row per clip, one column per model, for the chosen metric. No transcript text. */
export function createComparePage(store: Store<AppState>, options: ComparePageOptions = {}): HTMLElement {
  const open = options.onOpenClip ?? ((id: string) => void (location.hash = clipHash(id)));
  const groupName = uid("metric");

  const radios = new Map<MatrixMetric, HTMLInputElement>();
  const segments = METRICS.map((m) => {
    const input = h("input", { type: "radio", name: groupName, value: m.id, class: "visually-hidden" });
    input.checked = m.id === chosenMetric;
    if (m.short) input.setAttribute("aria-label", m.label);
    input.addEventListener("change", () => {
      if (!input.checked) return;
      chosenMetric = m.id;
      render(store.get(), true);
    });
    radios.set(m.id, input);
    return h(
      "label",
      { class: "segment" },
      input,
      h("span", null, m.short ?? m.label),
    );
  });
  const legendItem = (tone: string, name: string, range: string): HTMLElement =>
    h(
      "li",
      { class: `legend-item cell-${tone}` },
      h("span", { class: "legend-swatch", "aria-hidden": "true" }),
      h("span", { class: "legend-name" }, name),
      h("span", { class: "legend-range" }, range),
    );
  const legend = h(
    "ul",
    { class: "legend", "aria-label": "Word error rate tones" },
    legendItem("good", "Good", "10% or less"),
    legendItem("ok", "OK", "10 to 25%"),
    legendItem("bad", "Poor", "over 25%"),
  );
  const legendNote = h("p", { class: "legend-note" }, "Lower is better. Colour tones apply to the word error rate metrics.");
  const toolbar = h(
    "div",
    { class: "compare-toolbar" },
    h("div", { class: "segmented", role: "radiogroup", "aria-label": "Metric" }, ...segments),
    legend,
    legendNote,
  );
  const filterButton = h(
    "button",
    { type: "button", class: "button button-small", "aria-haspopup": "dialog", onclick: () => options.openFilter?.() },
    "Filter models",
  );
  const filterHint = h("p", { class: "compare-filter-hint" });
  const showAll = h(
    "button",
    { type: "button", class: "button button-text button-small", onclick: () => store.set({ compareFilter: [] }) },
    "Show all",
  );
  const filter = h("div", { class: "compare-filter" }, filterButton, filterHint, showAll);

  const emptyNoClips = h(
    "p",
    { class: "empty-state" },
    "No clips yet. Record one on the ",
    h("a", { href: "#/" }, "Record page"),
    " to compare models.",
  );
  const emptyNotProcessed = h(
    "p",
    { class: "empty-state" },
    "Nothing has been processed yet. Press Process clips on the ",
    h("a", { href: "#/" }, "Record page"),
    ".",
  );
  const emptyFiltered = h(
    "p",
    { class: "empty-state" },
    "No clip has a run of every chosen model. Choose fewer models, or show all.",
  );
  const caption = h("caption", { class: "visually-hidden" });
  const thead = h("thead");
  const tbody = h("tbody");
  const table = h("table", { class: "compare-table" }, caption, thead, tbody);
  const wrap = h(
    "div",
    { class: "table-wrap compare-wrap", tabindex: 0, role: "region", "aria-label": "Comparison table, scrolls horizontally" },
    table,
  );

  let prev: AppState | null = null;
  let prevMetric: MatrixMetric | null = null;
  function render(s: AppState, force = false): void {
    if (!force && prev && prev.clips === s.clips && prev.entries === s.entries && prev.compareFilter === s.compareFilter && prevMetric === chosenMetric) return;
    prev = s;
    prevMetric = chosenMetric;
    for (const [id, input] of radios) input.checked = id === chosenMetric;
    const metric = chosenMetric;
    const label = METRICS.find((m) => m.id === metric)?.label ?? "";
    const matrix = buildMatrix(s.clips, s.entries, metric, legacyOf(s), s.compareFilter);
    const hasData = matrix.rows.some((r) => Object.keys(r.cells).length > 0);
    const filtering = matrix.allVariants.some((v) => s.compareFilter.includes(v));
    const noMatch = filtering && matrix.rows.length === 0;
    emptyNoClips.hidden = s.clips.length > 0;
    emptyNotProcessed.hidden = s.clips.length === 0 || hasData || noMatch;
    emptyFiltered.hidden = !noMatch;
    toolbar.hidden = s.clips.length === 0;
    filter.hidden = matrix.allVariants.length < 2;
    showAll.hidden = !filtering;
    filterHint.hidden = !filtering;
    if (filtering) {
      const total = buildMatrix(s.clips, s.entries, metric, legacyOf(s)).rows.filter((r) => Object.keys(r.cells).length > 0).length;
      filterHint.textContent = `Only clips that ran every chosen model: ${matrix.rows.length} of ${total}.`;
    }
    const isWer = metric === "wer" || metric === "werPunct";
    legend.hidden = !isWer;
    legendNote.hidden = isWer;
    wrap.hidden = !hasData;
    if (!hasData) return;

    caption.textContent = `${label} for each clip and model on each backend. The best has the lowest mean.`;
    const best = bestModels(matrix.variants, matrix.totals);
    const allEntries = s.entries.map((x) => x.entry);

    setChildren(
      thead,
      h(
        "tr",
        null,
        h("th", { scope: "col", class: "col-clip" }, "Clip"),
        matrix.variants.map((variant) => {
          const totals = matrix.totals[variant];
          const backends = backendLabels(variant, allEntries).join(" / ");
          const isBest = best.includes(variant);
          const text = totals ? totalsText(metric, totals) : null;
          return h(
            "th",
            { scope: "col", class: `col-model${isBest ? " is-best" : ""}` },
            h("span", { class: "model-head-name" }, getEntry(modelOf(variant)).label),
            backends ? h("span", { class: "model-head-sub" }, backends) : null,
            totals
              ? h(
                  "span",
                  { class: "model-head-totals" },
                  h(
                    "span",
                    { class: "model-head-mean" },
                    h("span", { class: "model-head-mean-label" }, "mean "),
                    formatMetric(metric, totals.mean),
                  ),
                  isBest
                    ? h("span", { class: "best-badge" }, "Best", h("span", { class: "visually-hidden" }, " (lowest mean)"))
                    : null,
                )
              : null,
            totals
              ? h(
                  "span",
                  { class: "model-head-stats" },
                  h("span", { class: "model-head-stat" }, `median ${formatMetric(metric, totals.median)},`),
                  " ",
                  h("span", { class: "model-head-stat" }, `worst ${formatMetric(metric, totals.worst)}`),
                )
              : null,
            text ? h("span", { class: "model-head-runs" }, text.runs) : null,
          );
        }),
      ),
    );

    setChildren(
      tbody,
      matrix.rows.map((row) => {
        const clip = row.clip;
        const link = h(
          "a",
          { class: "clip-link", href: clipHash(clip.id) },
          `Clip ${clip.index}`,
        );
        const tr = h(
          "tr",
          { class: "compare-row" },
          h(
            "th",
            { scope: "row", class: "col-clip" },
            link,
            h("span", { class: "clip-duration" }, formatDuration(clip.stats.durationMs)),
            h(
              "span",
              { class: "clip-tags" },
              h("span", { class: "tag" }, TYPE_LABELS[clip.tags.type]),
              h("span", { class: "tag" }, CONDITION_LABELS[clip.tags.condition]),
            ),
          ),
          matrix.variants.map((variant) => {
            const waiting = isLocalVariantKey(variant) && clip.models.includes(variant);
            const v = cellView(metric, row.cells[variant], waiting);
            return h(
              "td",
              { class: `cell cell-${v.tone} cell-${v.kind}` },
              h("span", { class: "cell-tile" }, v.text),
            );
          }),
        );
        tr.addEventListener("click", (e) => {
          if ((e.target as Element).closest("a, button")) return;
          open(clip.id);
        });
        return tr;
      }),
    );
  }

  const resultsView = h("div", { class: "compare-results" }, toolbar, filter, emptyNoClips, emptyNotProcessed, emptyFiltered, wrap);
  const resourcesView = createResourcesView(store);
  const viewName = uid("view");
  const viewInputs = new Map<CompareView, HTMLInputElement>();
  const showView = (): void => {
    resultsView.hidden = chosenView !== "results";
    resourcesView.hidden = chosenView !== "resources";
    for (const [id, input] of viewInputs) input.checked = id === chosenView;
  };
  const viewSwitch = h(
    "div",
    { class: "segmented compare-views", role: "radiogroup", "aria-label": "Compare view" },
    ...VIEWS.map((v) => {
      const input = h("input", { type: "radio", name: viewName, value: v.id, class: "visually-hidden" });
      input.addEventListener("change", () => {
        if (!input.checked) return;
        chosenView = v.id;
        showView();
      });
      viewInputs.set(v.id, input);
      return h("label", { class: "segment" }, input, h("span", null, v.label));
    }),
  );
  const root = h("div", { class: "compare-page" }, viewSwitch, resultsView, resourcesView);
  showView();
  render(store.get(), true);
  store.subscribe((s) => render(s));
  return root;
}
