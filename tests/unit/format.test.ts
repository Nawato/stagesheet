import { describe, expect, it } from "vitest";

import {
  durationInputValue,
  formatBreakDuration,
  formatCapo,
  formatDuration,
  formatRuntime,
  parseDuration,
} from "../../src/format";

describe("parseDuration", () => {
  it("parses mm:ss, h:mm:ss, and plain seconds", () => {
    expect(parseDuration("4:05")).toBe(245);
    expect(parseDuration("1:02:03")).toBe(3723);
    expect(parseDuration("30")).toBe(30);
    expect(parseDuration(" 4:05 ")).toBe(245);
    expect(parseDuration("0:00")).toBe(0);
  });

  it("returns null for empty or invalid input", () => {
    for (const value of ["", "   ", "4:", ":30", "1::2", "1:2:3:4", "abc", "4:5x", "-1"]) {
      expect(parseDuration(value), value).toBeNull();
    }
  });
});

describe("duration formatting", () => {
  it("formats durations with h:mm:ss only past an hour", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(undefined)).toBe("—");
    expect(formatDuration(Number.NaN)).toBe("—");
    expect(formatDuration(-1)).toBe("—");
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(65)).toBe("1:05");
    expect(formatDuration(3600)).toBe("1:00:00");
    expect(formatDuration(3661)).toBe("1:01:01");
  });

  it("formats compact runtime totals in minutes/hours", () => {
    expect(formatRuntime(0)).toBe("0 min");
    expect(formatRuntime(1800)).toBe("30 min");
    expect(formatRuntime(3600)).toBe("1 h");
    expect(formatRuntime(5400)).toBe("1 h 30 min");
  });

  it("keeps seconds for short breaks and mixed minute/second values", () => {
    expect(formatBreakDuration(null)).toBe("—");
    expect(formatBreakDuration(-1)).toBe("—");
    expect(formatBreakDuration(0)).toBe("0 sec");
    expect(formatBreakDuration(11)).toBe("11 sec");
    expect(formatBreakDuration(600)).toBe("10 min");
    expect(formatBreakDuration(65)).toBe("1 min 5 sec");
    expect(formatBreakDuration(3599)).toBe("59 min 59 sec");
  });

  it("renders duration input values as mm:ss", () => {
    expect(durationInputValue(null)).toBe("");
    expect(durationInputValue(0)).toBe("0:00");
    expect(durationInputValue(245)).toBe("4:05");
    expect(durationInputValue(3600)).toBe("60:00");
  });

  it("formats capo labels without double-prefixing", () => {
    expect(formatCapo(null)).toBeNull();
    expect(formatCapo("   ")).toBeNull();
    expect(formatCapo("2")).toBe("Capo 2");
    expect(formatCapo("  Half step ")).toBe("Capo Half step");
    expect(formatCapo("Capo 2")).toBe("Capo 2");
    expect(formatCapo("capo2")).toBe("capo2");
  });
});
