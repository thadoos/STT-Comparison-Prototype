export type Route = { page: "queue" } | { page: "results" } | { page: "live" } | { page: "clip"; clipId: string };

/**
 * Parses `location.hash`. `#/results` is the comparison page, `#/live` the live page, `#/clip/<id>` the clip detail page
 * (`#/results/<id>` is accepted as an alias), anything else is the queue.
 */
export function parseRoute(hash: string): Route {
  const path = hash.startsWith("#") ? hash.slice(1) : hash;
  const parts = path.split("/");
  // "/results" splits into ["", "results"]; a trailing slash adds an empty last part.
  if (parts[0] !== "" || parts.length > 3) return { page: "queue" };
  const kind = parts[1];
  const raw = parts[2];
  if (kind === "results" && (raw === undefined || raw === "")) return { page: "results" };
  if (kind === "live") return raw === undefined || raw === "" ? { page: "live" } : { page: "queue" };
  if (kind !== "results" && kind !== "clip") return { page: "queue" };
  if (raw === undefined || raw === "") return { page: kind === "results" ? "results" : "queue" };
  try {
    return { page: "clip", clipId: decodeURIComponent(raw) };
  } catch {
    return { page: kind === "results" ? "results" : "queue" };
  }
}

/** The hash for a clip detail link. */
export function clipHash(clipId: string): string {
  return `#/clip/${encodeURIComponent(clipId)}`;
}

/** The hash for the live page. */
export function liveHash(): string {
  return "#/live";
}

/** The hash for the comparison page. */
export function resultsHash(): string {
  return "#/results";
}
