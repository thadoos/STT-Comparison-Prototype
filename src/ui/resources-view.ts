import { summariseResources, type ResourceSummaryRow } from "../metrics/resource-summary";
import { variantShortLabel } from "../models/variant";
import { legacyOf, type AppState, type Store } from "../state/store";
import { h, setChildren } from "./dom";

const COLUMNS: { label: string; hint: string }[] = [
  { label: "Model", hint: "" },
  { label: "Runs (count)", hint: "Runs with measurements" },
  { label: "Peak heap (MB)", hint: "Mean of each run's peak JS heap in MB. Excludes WASM and GPU memory." },
  { label: "Heap growth (MB)", hint: "Mean heap at the end minus at the start of a run, MB." },
  { label: "Worst freeze (ms)", hint: "The longest the page was unresponsive in any run, ms." },
  { label: "Long tasks (ms per run)", hint: "Mean time per run spent in main-thread tasks over 50 ms, ms." },
  { label: "Slow frames (per run)", hint: "Mean number of animation frames over 50 ms per run." },
  { label: "CPU pressure (highest)", hint: "Highest CPU pressure level Chrome reported." },
];

const num = (n: number | null, digits = 0): string => {
  if (n === null) return "n/a";
  const text = n.toFixed(digits);
  // A value that rounds to zero must not read "-0".
  return Number(text) === 0 ? (0).toFixed(digits) : text;
};

function cells(r: ResourceSummaryRow): string[] {
  const lag = r.lagRuns === 0;
  return [
    variantShortLabel(r.variant),
    r.lagRuns === r.runs ? String(r.runs) : `${r.runs} (${r.lagRuns} with tab visible)`,
    num(r.heapPeakMb),
    r.heapGrowthMb === null ? "n/a" : `${Math.round(r.heapGrowthMb) > 0 ? "+" : ""}${num(r.heapGrowthMb)}`,
    lag ? "n/a" : num(r.worstFreezeMs),
    lag ? "n/a" : num(r.meanLongTaskMs),
    lag ? "n/a" : num(r.meanSlowFrames, 1),
    r.cpuPressurePeak ?? "n/a",
  ];
}

/** Per-model memory and lag across the measured runs. Lower is lighter on the device. */
export function createResourcesView(store: Store<AppState>): HTMLElement {
  const empty = h(
    "p",
    { class: "empty-state" },
    "No measurements yet. Process clips to measure memory and lag. Runs from before measuring was added have none.",
  );
  const note = h(
    "p",
    { class: "legend-note" },
    "Measured in the browser while each model ran. Keep the tab visible during a batch: background tabs are throttled, so those runs are left out of the lag figures. Chrome does not expose GPU memory. n/a means the browser could not measure it.",
  );
  const thead = h("thead", null, h("tr", null, ...COLUMNS.map((c) => h("th", { scope: "col", title: c.hint }, c.label))));
  const tbody = h("tbody");
  const wrap = h(
    "div",
    { class: "table-wrap compare-wrap", tabindex: 0, role: "region", "aria-label": "Resource use table, scrolls horizontally" },
    h("table", { class: "compare-table resources-table" }, h("caption", { class: "visually-hidden" }, "Memory and lag for each model"), thead, tbody),
  );
  let prev: AppState["entries"] | null = null;
  const render = (s: AppState): void => {
    if (prev === s.entries) return;
    prev = s.entries;
    const rows = summariseResources(
      s.entries.map((x) => x.entry),
      legacyOf(s),
    );
    empty.hidden = rows.length > 0;
    note.hidden = rows.length === 0;
    wrap.hidden = rows.length === 0;
    setChildren(
      tbody,
      rows.map((r) =>
        h(
          "tr",
          null,
          ...cells(r).map((text, i) => (i === 0 ? h("th", { scope: "row" }, text) : h("td", { class: "resources-cell" }, text))),
        ),
      ),
    );
  };
  render(store.get());
  store.subscribe(render);
  return h("div", { class: "resources-view" }, empty, note, wrap);
}
