import { getEntry } from "../../models/catalogue";
import type { ModelId } from "../../types";

/** Whisper's native window. Longer clips are chunked so the whole clip is transcribed. */
const WINDOW_MS = 30000;

export function whisperGenerateOptions(id: ModelId, durationMs: number): Record<string, unknown> {
  const options: Record<string, unknown> = { ...getEntry(id).generate };
  if (durationMs > WINDOW_MS) {
    options.chunk_length_s = 30;
    options.stride_length_s = 5;
  }
  options.return_timestamps = false;
  return options;
}
