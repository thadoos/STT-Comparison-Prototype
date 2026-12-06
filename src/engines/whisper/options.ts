import { getEntry } from "../../models/catalogue";
import { getFamily } from "../../models/families";
import type { ModelId } from "../../types";

/** Thin delegate to the model's family, kept until the engine moves to families. */
export function whisperGenerateOptions(id: ModelId, durationMs: number): Record<string, unknown> {
  const entry = getEntry(id);
  if (!entry.family) throw new Error(`Model has no family: ${id}`);
  return getFamily(entry.family).generateOptions(entry, durationMs);
}
