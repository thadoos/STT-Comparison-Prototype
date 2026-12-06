import { wasmThreads } from "../../device/device-info";
import { describeAvailableBackends } from "../../device/backends";
import { NORMALISER_VERSION } from "../../metrics/normalise";
import type { AppState, Store } from "../../state/store";
import { APP_VERSION, TRANSFORMERS_VERSION } from "../../version";
import { createPanel, type Panel } from "../dialog";
import { h, setChildren } from "../dom";

function yesNo(v: boolean): string {
  return v ? "Yes" : "No";
}

/** Device information (spec section 15). */
export function createInfoPanel(store: Store<AppState>): Panel {
  const panel = createPanel("Device information", { onOpen: () => render(store.get()) });

  function render(s: AppState): void {
    const d = s.device;
    const b = s.backendDetected;
    const isolated = globalThis.crossOriginIsolated === true;
    const rows: [string, string][] = [
      ["Session", s.sessionId],
      ["Available backends", describeAvailableBackends(b)],
      ["GPU adapter", d?.gpuAdapter ?? "Not available"],
      ["16-bit float shaders", b ? yesNo(b.hasShaderF16) : ""],
      ["WASM threads", `${wasmThreads()} (used by WASM models only)`],
      ["Cross-origin isolated", yesNo(isolated)],
      ["Web Speech API", s.webSpeechSupported ? "Supported" : "Not supported"],
      ["Platform", d?.platform ?? ""],
      ["Device memory", d?.memoryGb != null ? `About ${d.memoryGb} GB` : "Not reported"],
      ["Logical cores", d?.cores != null ? String(d.cores) : "Not reported"],
      ["Persistent storage", d ? yesNo(d.storagePersisted) : ""],
      ["User agent", d?.userAgent ?? navigator.userAgent],
      ["App version", APP_VERSION],
      ["Transformers.js version", TRANSFORMERS_VERSION],
      ["Normaliser version", NORMALISER_VERSION],
    ];
    setChildren(
      panel.body,
      h("dl", { class: "info-list" }, ...rows.flatMap(([k, v]) => [h("dt", null, k), h("dd", null, v)])),
    );
  }

  return panel;
}
