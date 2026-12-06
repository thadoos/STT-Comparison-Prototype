import type { WhisperEngine } from "../engines/whisper/whisper-engine";
import { WebSpeechLive, WhisperLive, type LiveCallbacks, type LivePhase, type LiveSession, type LiveStats } from "../live/session";
import { LiveTranscript } from "../live/transcript";
import { CATALOGUE, getEntry, selectDtype } from "../models/catalogue";
import type { AppState, Store } from "../state/store";
import type { ModelId } from "../types";
import { copyToClipboard } from "./clip-actions";
import { formatMs, h, uid } from "./dom";
import { levelToUnit } from "./mic";
import type { ModelManager } from "./model-manager";
import { shortLabel } from "./model-select";

export interface LivePageDeps {
  store: Store<AppState>;
  engine: WhisperEngine;
  models: ModelManager;
  openModels(): void;
}

export interface LivePage {
  element: HTMLElement;
  heading: HTMLElement;
  /** Stops a running session at once, dropping work not yet transcribed (used when leaving the page). */
  leave(): void;
}

const LOCAL = CATALOGUE.filter((e) => e.mode === "replay").map((e) => e.id);
const SVG_NS = "http://www.w3.org/2000/svg";
/** Distance from the bottom within which the transcript keeps following new lines. */
const STICK_PX = 24;

type View =
  | { kind: "idle"; message: string; error: boolean }
  | { kind: "running"; phase: LivePhase; progress: number | null };

function micIcon(active: boolean): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute(
    "d",
    active
      ? "M7 7h10v10H7z"
      : "M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2z",
  );
  path.setAttribute("fill", "currentColor");
  svg.append(path);
  return svg;
}

function dtypeText(dtype: Record<string, string>): string {
  const enc = dtype.encoder_model ?? "fp32";
  const dec = dtype.decoder_model_merged ?? "fp32";
  return enc === dec ? enc : `${enc} encoder, ${dec} decoder`;
}

/** The Live page: one model, transcribing the microphone as you talk. Nothing is stored. */
export function createLivePage(deps: LivePageDeps): LivePage {
  const { store, engine, models } = deps;
  const transcript = new LiveTranscript();
  let selected: ModelId | null = null;
  let session: LiveSession | null = null;
  /** The model of the running session. */
  let sessionModel: ModelId | null = null;
  /** Line ids of each session are offset so they never collide with earlier sessions. */
  let idBase = 0;
  let view: View = { kind: "idle", message: "Ready. Select Start and talk.", error: false };
  let stats: LiveStats = { loadMs: null, decodeMs: null, endToFinalMs: null, rtf: null };

  // ---------- Elements ----------
  const heading = h("h2", { id: "live-heading", class: "page-title", tabindex: -1 }, "Live");
  const optionsId = uid("live-models");
  const options = h("div", { class: "live-options", role: "radiogroup", "aria-labelledby": optionsId });
  const modelsHint = h(
    "div",
    { class: "live-hint" },
    h("p", { class: "muted" }, "To use a model that is not downloaded, download it in Models first."),
    h("button", { type: "button", class: "button button-small", onclick: () => deps.openModels() }, "Open Models"),
  );
  const reasonId = uid("live-reason");
  const reason = h("p", { id: reasonId, class: "live-reason muted", hidden: true });
  const button = h("button", {
    type: "button",
    class: "mic",
    "aria-pressed": "false",
    "aria-label": "Start live transcription",
    onclick: () => toggle(),
  });
  const status = h("p", { class: "live-status", role: "status", "aria-live": "polite", "aria-atomic": "true" });
  const speech = h("span", { class: "live-speech", "aria-hidden": "true", hidden: true }, "Speech detected");
  const backend = h("span", { class: "badge live-backend" });
  const micArea = h(
    "div",
    { class: "mic-area live-mic" },
    button,
    h("div", { class: "live-indicators" }, backend, speech),
    status,
    reason,
  );

  const lines = h("div", {
    class: "live-lines",
    role: "log",
    "aria-live": "off",
    "aria-label": "Transcript",
    tabindex: 0,
  });
  const empty = h("p", { class: "empty-state live-empty" }, "Select Start and talk. The text appears here as you speak.");
  const announcer = h("div", { class: "visually-hidden", "aria-live": "polite", "aria-atomic": "false" });
  const copyButton = h(
    "button",
    { type: "button", class: "button button-small", onclick: () => copy() },
    "Copy transcript",
  );
  const clearButton = h(
    "button",
    { type: "button", class: "button button-small button-text", onclick: () => clear() },
    "Clear",
  );
  const copyNote = h("span", { class: "muted live-copy-note", role: "status" });
  const stat = (label: string) => {
    const dd = h("dd", null, "");
    return { dd, el: h("div", { class: "metric" }, h("dt", null, label), dd) };
  };
  const statLoad = stat("Model load");
  const statDecode = stat("Last decode");
  const statDelay = stat("End of speech to text");
  const statRtf = stat("Real-time factor");
  const statsRow = h(
    "dl",
    { class: "result-metrics live-stats", "aria-label": "Latency" },
    statLoad.el,
    statDecode.el,
    statDelay.el,
    statRtf.el,
  );

  const element = h(
    "section",
    { class: "live-page", "aria-labelledby": "live-heading", hidden: true },
    h(
      "div",
      { class: "page-intro" },
      heading,
      h("p", { class: "page-sub" }, "Try one model in real time: talk, and its transcript appears as you go. Nothing is saved."),
    ),
    h(
      "div",
      { class: "recorder live-controls" },
      h("h3", { id: optionsId, class: "section-label" }, "Model"),
      options,
      modelsHint,
      micArea,
    ),
    h(
      "section",
      { class: "live-transcript", "aria-label": "Live transcript" },
      h(
        "div",
        { class: "live-transcript-header" },
        h("h3", { class: "live-transcript-title" }, "Transcript"),
        h("div", { class: "live-transcript-actions" }, copyNote, copyButton, clearButton),
      ),
      lines,
      empty,
      announcer,
      statsRow,
    ),
  );

  // ---------- Model availability ----------
  function available(s: AppState, id: ModelId): boolean {
    if (id === "web-speech") return s.webSpeechSupported;
    return s.modelStates[id].cached && s.modelStates[id].downloading === null;
  }

  function choose(s: AppState): void {
    if (session) return;
    if (selected && available(s, selected)) return;
    const loaded = engine.loadedModel;
    const cached = LOCAL.filter((id) => available(s, id));
    selected = loaded && cached.includes(loaded) ? loaded : (cached[0] ?? (s.webSpeechSupported ? "web-speech" : null));
  }

  /** Why Start is unavailable, or null. */
  function startBlocked(s: AppState): string | null {
    if (s.recording) return "Stop the recording on the Record page first.";
    if (s.queueRunning) return "Live is unavailable while the queue is processing clips.";
    if (s.micBusy) return "Please wait.";
    if (selected === null) return "No model is available. Download a Whisper model in Models.";
    if (selected !== "web-speech") {
      const why = models.blockedReason();
      if (why) return why;
    }
    return null;
  }

  // ---------- Rendering ----------
  let renderedOptions = "";
  function renderOptions(s: AppState): void {
    const ids: ModelId[] = [...LOCAL, "web-speech"];
    const items = ids.map((id) => {
      let note: string;
      if (id === "web-speech") note = s.webSpeechSupported ? "Browser" : "Not supported";
      else if (s.modelStates[id].downloading !== null) note = `Downloading ${Math.round((s.modelStates[id].downloading ?? 0) * 100)}%`;
      else if (s.modelStates[id].cached) note = "Downloaded";
      else note = "Not downloaded";
      return { id, note, ok: available(s, id) };
    });
    const key = JSON.stringify([items, selected, session !== null]);
    if (key === renderedOptions) return;
    renderedOptions = key;
    const focused = document.activeElement instanceof HTMLInputElement && options.contains(document.activeElement)
      ? document.activeElement.value
      : null;
    options.replaceChildren(
      ...items.map(({ id, note, ok }) => {
        const input = h("input", {
          type: "radio",
          name: "live-model",
          value: id,
          checked: selected === id,
          disabled: !ok || session !== null,
          onchange: () => {
            selected = id;
            render();
          },
        });
        return h(
          "label",
          { class: `live-option${ok ? "" : " is-unavailable"}` },
          input,
          h("span", { class: "live-option-name" }, shortLabel(id)),
          h("span", { class: "live-option-note" }, note),
        );
      }),
    );
    if (focused) options.querySelector<HTMLInputElement>(`input[value="${focused}"]`)?.focus();
    modelsHint.hidden = LOCAL.every((id) => s.modelStates[id].cached);
  }

  function renderBackend(s: AppState): void {
    const id = sessionModel ?? selected;
    if (id === null) {
      backend.hidden = true;
      return;
    }
    backend.hidden = false;
    if (id === "web-speech") {
      backend.textContent = "Cloud";
      backend.title = "Web Speech usually sends audio to the browser vendor's servers.";
      return;
    }
    backend.title = "";
    // Once loaded, the engine's own backend and dtype; before, the ones it will choose.
    if (engine.loadedModel === id && engine.backend && engine.dtype) {
      backend.textContent = `${engine.backend === "webgpu" ? "WebGPU" : "WASM"}, ${dtypeText(engine.dtype)}`;
    } else if (s.backend) {
      const b = s.backend;
      backend.textContent = `${b.backend === "webgpu" ? "WebGPU" : "WASM"}, ${dtypeText(selectDtype(id, b.backend, b.hasShaderF16))}`;
    } else {
      backend.textContent = "Checking backend";
    }
  }

  function phaseText(phase: LivePhase, progress: number | null): string {
    const id = sessionModel;
    const label = id ? getEntry(id).label : "the model";
    switch (phase) {
      case "loading":
        if (id === "web-speech") return "Starting Web Speech.";
        return progress === null ? `Loading ${label}.` : `Loading ${label}, ${Math.round(progress * 100)}%.`;
      case "warming":
        return `Preparing ${label}.`;
      case "listening":
        return "Listening.";
      case "finishing":
        return "Finishing the last words.";
    }
  }

  let lastStatus = "";
  function renderStatus(): void {
    const text = view.kind === "idle" ? view.message : phaseText(view.phase, view.progress);
    status.classList.toggle("is-error", view.kind === "idle" && view.error);
    // Loading progress is shown but announced only when the step changes, not every percent.
    if (text !== lastStatus) {
      lastStatus = text;
      status.textContent = text;
    }
  }

  function render(): void {
    const s = store.get();
    choose(s);
    renderOptions(s);
    renderBackend(s);
    const running = session !== null;
    const finishing = running && view.kind === "running" && view.phase === "finishing";
    const why = running ? null : startBlocked(s);
    button.setAttribute("aria-pressed", String(running));
    button.setAttribute("aria-label", running ? "Stop live transcription" : "Start live transcription");
    button.classList.toggle("recording", running && !finishing);
    button.setAttribute("aria-disabled", String(why !== null || finishing));
    if (why === null) button.removeAttribute("aria-describedby");
    else button.setAttribute("aria-describedby", reasonId);
    const iconActive = running;
    if (button.dataset.icon !== String(iconActive)) {
      button.dataset.icon = String(iconActive);
      button.replaceChildren(micIcon(iconActive));
    }
    reason.hidden = why === null;
    reason.textContent = why ?? "";
    renderStatus();
    const hasText = transcript.lines.length > 0;
    copyButton.disabled = !transcript.lines.some((l) => l.final);
    clearButton.disabled = !hasText;
    empty.hidden = hasText;
    const whisper = (sessionModel ?? selected) !== "web-speech";
    statsRow.hidden = !whisper || (stats.loadMs === null && stats.decodeMs === null);
    statLoad.dd.textContent = stats.loadMs === null ? "n/a" : stats.loadMs === 0 ? "already loaded" : formatMs(stats.loadMs);
    statDecode.dd.textContent = stats.decodeMs === null ? "n/a" : formatMs(stats.decodeMs);
    statDelay.dd.textContent = stats.endToFinalMs === null ? "n/a" : formatMs(stats.endToFinalMs);
    statRtf.dd.textContent = stats.rtf === null ? "n/a" : `${stats.rtf.toFixed(2)}x`;
  }

  // ---------- Transcript ----------
  const lineEls = new Map<number, HTMLElement>();
  let stick = true;
  lines.addEventListener("scroll", () => {
    stick = lines.scrollTop + lines.clientHeight >= lines.scrollHeight - STICK_PX;
  });

  function renderLines(): void {
    const current = transcript.lines;
    const keep = new Set(current.map((l) => l.id));
    for (const [id, el] of lineEls) {
      if (!keep.has(id)) {
        el.remove();
        lineEls.delete(id);
      }
    }
    let prev: HTMLElement | null = null;
    for (const line of current) {
      let el = lineEls.get(line.id);
      if (!el) {
        el = h("p", { class: "live-line" });
        lineEls.set(line.id, el);
      }
      if (el.textContent !== line.text) el.textContent = line.text;
      el.classList.toggle("is-partial", !line.final);
      // Partials are visual only; committed lines are announced separately.
      if (prev === null ? lines.firstChild !== el : prev.nextSibling !== el) {
        if (prev === null) lines.prepend(el);
        else prev.after(el);
      }
      prev = el;
    }
    if (stick) lines.scrollTop = lines.scrollHeight;
    render();
  }

  function announceLine(text: string): void {
    const p = h("p", null, text);
    announcer.append(p);
    // Keep the region small; the visible log holds the full text.
    while (announcer.childElementCount > 3) announcer.firstElementChild?.remove();
  }

  async function copy(): Promise<void> {
    const text = transcript.text();
    if (!text) return;
    try {
      await copyToClipboard(text);
      copyNote.textContent = "Copied.";
    } catch {
      copyNote.textContent = "Could not copy.";
    }
    setTimeout(() => (copyNote.textContent = ""), 2500);
  }

  function clear(): void {
    transcript.clear();
    stick = true;
    renderLines();
    copyNote.textContent = "Transcript cleared.";
    setTimeout(() => (copyNote.textContent = ""), 2500);
  }

  // ---------- Session ----------
  function start(): void {
    const s = store.get();
    const why = startBlocked(s);
    if (why !== null || selected === null) {
      view = { kind: "idle", message: why ?? "No model is available.", error: false };
      lastStatus = "";
      render();
      return;
    }
    const model = selected;
    idBase += 1_000_000;
    const base = idBase;
    stats = { loadMs: null, decodeMs: null, endToFinalMs: null, rtf: null };
    sessionModel = model;
    view = { kind: "running", phase: "loading", progress: null };
    let current: LiveSession | null = null;
    const alive = () => session === current && current !== null;
    const callbacks: LiveCallbacks = {
      phase(phase, progress = null) {
        if (!alive()) return;
        view = { kind: "running", phase, progress };
        render();
      },
      speech(active) {
        if (alive()) speech.hidden = !active;
      },
      partial(id, text) {
        if (alive() && transcript.partial(base + id, text)) renderLines();
      },
      commit(id, text) {
        if (!alive()) return;
        transcript.commit(base + id, text);
        if (text.trim()) announceLine(text);
        renderLines();
      },
      stats(patch) {
        if (!alive()) return;
        stats = { ...stats, ...patch };
        render();
      },
      level(rms) {
        if (alive()) micArea.style.setProperty("--level", levelToUnit(rms).toFixed(3));
      },
      ended(error) {
        if (session !== current) return;
        session = null;
        sessionModel = null;
        speech.hidden = true;
        micArea.style.setProperty("--level", "0");
        transcript.dropPartials();
        view = error ? { kind: "idle", message: error, error: true } : { kind: "idle", message: "Stopped.", error: false };
        store.set({ liveActive: false });
        renderLines();
      },
    };
    current =
      model === "web-speech"
        ? new WebSpeechLive(s.settings.webSpeechLang, callbacks)
        : new WhisperLive(
            {
              engine,
              modelId: model,
              capture: s.settings.capture,
              isCached: (id) => models.isCached(id),
              timeoutMs: (durationMs) => {
                const st = store.get().settings;
                return Math.max(st.timeoutMinMs, st.timeoutMultiplier * durationMs);
              },
            },
            callbacks,
          );
    session = current;
    store.set({ liveActive: true });
    render();
    void current.start();
  }

  function toggle(): void {
    if (session) {
      if (view.kind === "running" && view.phase === "finishing") return;
      session.stop(true);
      return;
    }
    start();
  }

  store.subscribe(() => render());
  render();

  return {
    element,
    heading,
    leave() {
      session?.stop(false);
    },
  };
}
