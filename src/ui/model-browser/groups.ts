import { getEntry, localFamilyGroups } from "../../models/catalogue";
import type { FamilyId } from "../../models/families";
import { modelOf } from "../../models/variant";
import type { ModelState } from "../../state/store";
import type { ModelId, VariantKey } from "../../types";
import { formatBytes } from "../dom";

/** Rail entries: the local model families, plus Web Speech where the mode offers it. */
export type BrowserFamilyId = FamilyId | "web-speech";

export interface BrowserModel {
  id: ModelId;
  label: string;
  shortLabel: string;
}

export interface BrowserFamily {
  id: BrowserFamilyId;
  label: string;
  models: BrowserModel[];
}

const toModel = (e: { id: ModelId; label: string; shortLabel: string }): BrowserModel => ({
  id: e.id,
  label: e.label,
  shortLabel: e.shortLabel,
});

/** Families in catalogue order; Web Speech last when `includeWebSpeech`. */
export function browserFamilies(includeWebSpeech: boolean): BrowserFamily[] {
  const families: BrowserFamily[] = localFamilyGroups().map(({ family, entries }) => ({
    id: family.id,
    label: family.label,
    models: entries.map(toModel),
  }));
  if (includeWebSpeech) families.push({ id: "web-speech", label: "Web Speech", models: [toModel(getEntry("web-speech"))] });
  return families;
}

/** The rail entry a variant belongs to. */
export function familyIdOf(key: VariantKey): BrowserFamilyId {
  const entry = getEntry(modelOf(key));
  return entry.family ?? "web-speech";
}

/** Selected variants per family (families with none are left out). */
export function selectedCounts(selected: readonly VariantKey[]): Partial<Record<BrowserFamilyId, number>> {
  const out: Partial<Record<BrowserFamilyId, number>> = {};
  for (const key of selected) {
    const id = familyIdOf(key);
    out[id] = (out[id] ?? 0) + 1;
  }
  return out;
}

export interface VariantStatus {
  text: string;
  /** "ready" can be used, "busy" is in progress or unknown, "missing" needs a download, "unavailable" cannot run here. */
  tone: "ready" | "busy" | "missing" | "unavailable";
}

/** One line of status for a local variant, shared by the select and manage views. */
export function variantStatus(opts: {
  state: ModelState;
  ready: boolean;
  mb: number | null;
  unavailable: string | null;
}): VariantStatus {
  const { state, ready, mb, unavailable } = opts;
  if (state.downloading !== null) return { text: `Downloading ${Math.round(state.downloading * 100)}%`, tone: "busy" };
  if (state.queued) return { text: "Queued", tone: "busy" };
  if (unavailable !== null) return { text: unavailable, tone: "unavailable" };
  if (state.cached) return { text: `Downloaded, ${formatBytes(state.bytes)}`, tone: "ready" };
  if (!ready) return { text: "Checking", tone: "busy" };
  return { text: mb ? `Not downloaded, about\u00a0${mb}\u00a0MB` : "Not downloaded", tone: "missing" };
}
