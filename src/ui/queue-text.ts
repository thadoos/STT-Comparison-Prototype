import type { LogEntry } from "../log/schema";
import { chipStatus, type RowData } from "./result-rows";

/** What Web Speech heard for a clip: the latest finished, non-warm-up run's text, or "" when there is none. */
export function latestWebSpeechText(entries: LogEntry[]): string {
  let text = "";
  for (const e of entries) {
    if (e.model !== "web-speech" || e.run.warmup || e.error !== null) continue;
    text = e.finalText.trim();
  }
  return text;
}

/** One line for a clip's model runs, e.g. "1 running, 2 waiting, 6 done"; "" when there is nothing to say. */
export function statusSummary(rows: RowData[]): string {
  const n = { running: 0, waiting: 0, done: 0, empty: 0, failed: 0 };
  for (const r of rows) {
    const st = chipStatus(r);
    if (st.tone === "busy") n.running++;
    else if (st.tone === "ok") n.done++;
    else if (st.tone === "warn") n.empty++;
    else if (st.tone === "error") n.failed++;
    else if (st.text === "Waiting") n.waiting++;
  }
  return (Object.keys(n) as (keyof typeof n)[])
    .filter((k) => n[k] > 0)
    .map((k) => `${n[k]} ${k}`)
    .join(", ");
}
