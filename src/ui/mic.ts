import type { AppState, Store } from "../state/store";
import { formatClock, h } from "./dom";

const SVG_NS = "http://www.w3.org/2000/svg";

function icon(recording: boolean): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute(
    "d",
    recording
      ? "M7 7h10v10H7z"
      : "M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2z",
  );
  path.setAttribute("fill", "currentColor");
  svg.append(path);
  return svg;
}

/** Maps an RMS level to 0..1 on a -60..0 dBFS scale. */
export function levelToUnit(rms: number): number {
  if (rms <= 0) return 0;
  const db = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (db + 60) / 60));
}

function micHint(s: AppState): string {
  if (s.liveActive && !s.recording) return "Live is running. Stop it on the Live page to record.";
  if (s.micBusy) return s.recording ? "Saving the clip." : "Please wait.";
  return s.recording ? "Recording. Select the button again to stop." : "Select the button to start recording.";
}

/** The central microphone button with level meter, elapsed time and live Web Speech text. */
export function createMic(store: Store<AppState>, onToggle: () => void): HTMLElement {
  const button = h("button", {
    type: "button",
    class: "mic",
    "aria-pressed": "false",
    "aria-label": "Start recording",
    onclick: onToggle,
  });
  const meterFill = h("div", { class: "meter-fill" });
  const meter = h("div", { class: "meter", "aria-hidden": "true" }, meterFill);
  const elapsed = h("span", { class: "elapsed", "aria-label": "Elapsed time" }, "00:00");
  const hint = h("p", { class: "mic-hint" }, "Select the button to start recording.");
  const live = h("p", { class: "live-text", hidden: true });
  const liveLabel = h("span", { class: "visually-hidden" }, "Web Speech live transcript: ");
  const liveError = h("p", { class: "notice notice-warning", hidden: true });

  const root = h(
    "section",
    { class: "mic-area", "aria-label": "Recording" },
    button,
    h("div", { class: "mic-meta" }, meter, elapsed),
    hint,
    live,
    liveError,
  );

  let prev: AppState | null = null;
  const render = (s: AppState): void => {
    if (!prev || prev.recording !== s.recording || prev.micBusy !== s.micBusy || prev.liveActive !== s.liveActive) {
      const blocked = s.micBusy || (s.liveActive && !s.recording);
      button.setAttribute("aria-pressed", String(s.recording));
      button.setAttribute("aria-label", s.recording ? "Stop recording" : "Start recording");
      button.classList.toggle("recording", s.recording);
      // aria-disabled keeps keyboard focus on the button; the click handler ignores busy clicks.
      button.setAttribute("aria-disabled", String(blocked));
      button.replaceChildren(icon(s.recording));
      hint.textContent = micHint(s);
    }
    if (!prev || prev.level !== s.level || prev.recording !== s.recording) {
      const unit = s.recording ? levelToUnit(s.level) : 0;
      root.style.setProperty("--level", unit.toFixed(3));
      meterFill.style.transform = `scaleX(${unit.toFixed(3)})`;
    }
    if (!prev || prev.elapsedMs !== s.elapsedMs) elapsed.textContent = formatClock(s.elapsedMs);
    if (!prev || prev.liveText !== s.liveText) {
      live.hidden = s.liveText.length === 0;
      live.replaceChildren(liveLabel, s.liveText);
    }
    if (!prev || prev.liveError !== s.liveError) {
      liveError.hidden = s.liveError === null;
      liveError.textContent = s.liveError ?? "";
    }
    prev = s;
  };
  render(store.get());
  store.subscribe(render);
  return root;
}
