import { describe, expect, it } from "vitest";
import { whisperGenerateOptions } from "../../src/engines/whisper/options";

describe("whisperGenerateOptions", () => {
  it("does not chunk short clips and disables timestamps", () => {
    const o = whisperGenerateOptions("whisper-tiny.en", 5000);
    expect(o).not.toHaveProperty("chunk_length_s");
    expect(o).not.toHaveProperty("stride_length_s");
    expect(o.return_timestamps).toBe(false);
  });
  it("does not chunk a clip of exactly 30 s", () => {
    expect(whisperGenerateOptions("whisper-base.en", 30000)).not.toHaveProperty("chunk_length_s");
  });
  it("chunks clips longer than 30 s", () => {
    const o = whisperGenerateOptions("whisper-tiny.en", 45000);
    expect(o.chunk_length_s).toBe(30);
    expect(o.stride_length_s).toBe(5);
    expect(o.return_timestamps).toBe(false);
  });
  it("includes catalogue generate options for turbo", () => {
    const o = whisperGenerateOptions("whisper-large-v3-turbo", 5000);
    expect(o.language).toBe("en");
    expect(o.task).toBe("transcribe");
    expect(o.return_timestamps).toBe(false);
  });
  it("adds no language option for english-only models", () => {
    expect(whisperGenerateOptions("whisper-small.en", 5000)).not.toHaveProperty("language");
  });
});
