import { execFileSync } from "node:child_process";

export interface GitInfo {
  /** Short SHA of HEAD, or null when git or the repository is unavailable. */
  shortSha(): string | null;
  /** True when the working tree has uncommitted changes. */
  isDirty(): boolean;
}

/**
 * Identifies the build: `<package version>+<sha>`. The SHA is Vercel's `VERCEL_GIT_COMMIT_SHA`
 * (`COMMIT_REF` as the Netlify fallback; first 7 characters) when set, otherwise the local git HEAD with `-dirty` when the tree has changes,
 * otherwise `unknown`.
 */
export function resolveAppVersion(pkgVersion: string, commitRef: string | undefined, git: GitInfo): string {
  const ref = commitRef?.trim();
  if (ref) return `${pkgVersion}+${ref.slice(0, 7)}`;
  const sha = git.shortSha();
  if (sha === null) return `${pkgVersion}+unknown`;
  return `${pkgVersion}+${sha}${git.isDirty() ? "-dirty" : ""}`;
}

function git(args: string[]): string | null {
  try {
    return execFileSync("git", args, { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

export const localGit: GitInfo = {
  shortSha: () => git(["rev-parse", "--short=7", "HEAD"]) || null,
  isDirty: () => (git(["status", "--porcelain"]) ?? "") !== "",
};
