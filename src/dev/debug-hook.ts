import { resampleTo16k } from "../audio/resample";
import { computeStats } from "../audio/stats";
import { decodeWav } from "../audio/wav";
import type { AppState, Store } from "../state/store";
import { isWhisperVariantKey } from "../models/variant";
import { DEFAULT_TAGS, type Clip } from "../types";
import { buildClip } from "../ui/recording";

interface SttDebug {
  addClipFromUrl(url: string, referenceText?: string): Promise<string>;
  addClip(pcm16k: Float32Array, referenceText?: string): Promise<string>;
  state(): unknown;
}

declare global {
  interface Window {
    __sttDebug?: SttDebug;
  }
}

/**
 * Development only: adds clips without a microphone, through the same path as a recording.
 * Samples in `dev-samples/` are served at `/dev-samples/<name>.wav` by the development server.
 */
export function registerDebugHook(store: Store<AppState>, saveClip: (clip: Clip) => Promise<void>): void {
  async function addClip(pcm16k: Float32Array, referenceText = ""): Promise<string> {
    const clip = buildClip(store, {
      pcm16k,
      stats: computeStats(pcm16k, 16000),
      capture: { echoCancellation: null, noiseSuppression: null, autoGainControl: null, sampleRate: 16000, nativeSampleRate: 16000 },
      // Web Speech needs a live microphone, so debug clips have no entry for it.
      models: store.get().settings.selectedModels.filter(isWhisperVariantKey),
      referenceText,
      // Marks debug clips so they can be told apart from recordings.
      tags: { ...DEFAULT_TAGS, note: "debug" },
    });
    await saveClip(clip);
    return clip.id;
  }

  window.__sttDebug = {
    addClip,
    async addClipFromUrl(url, referenceText) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Could not fetch ${url}: ${res.status}`);
      const { pcm, sampleRate } = decodeWav(await res.arrayBuffer());
      return addClip(sampleRate === 16000 ? pcm : await resampleTo16k(pcm, sampleRate), referenceText);
    },
    state: () => store.get(),
  };
}
