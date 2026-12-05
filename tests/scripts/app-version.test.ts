import { describe, expect, it } from "vitest";
import { resolveAppVersion, type GitInfo } from "../../scripts/app-version";

const git = (sha: string | null, dirty = false): GitInfo => ({ shortSha: () => sha, isDirty: () => dirty });

describe("resolveAppVersion", () => {
  it("uses the first 7 characters of COMMIT_REF when set", () => {
    expect(resolveAppVersion("0.1.0", "abcdef0123456789", git("1111111", true))).toBe("0.1.0+abcdef0");
  });
  it("falls back to the local git sha", () => {
    expect(resolveAppVersion("0.1.0", undefined, git("1234567"))).toBe("0.1.0+1234567");
    expect(resolveAppVersion("0.1.0", "", git("1234567"))).toBe("0.1.0+1234567");
  });
  it("marks a dirty working tree", () => {
    expect(resolveAppVersion("0.1.0", undefined, git("1234567", true))).toBe("0.1.0+1234567-dirty");
  });
  it("uses unknown without git", () => {
    expect(resolveAppVersion("0.1.0", undefined, git(null, true))).toBe("0.1.0+unknown");
  });
});
