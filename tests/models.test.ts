import { describe, expect, test } from "bun:test";
import { clearParked, isRateLimit, nextModel, park, parkedUntil, parseModel, unpark } from "../src/models";

describe("models", () => {
  test("parseModel splits provider and id", () => {
    expect(parseModel("google/gemini-4-hydrogen")).toEqual({
      provider: "google",
      id: "gemini-4-hydrogen",
    });
    expect(parseModel("deepseek-free")).toEqual({
      provider: "opencode",
      id: "deepseek-free",
    });
  });

  test("park, parkedUntil, unpark, and nextModel", () => {
    clearParked();
    const first = "opencode/deepseek-v4.1-flash-free";
    park(first, 60_000);
    expect(parkedUntil(first)).toBeGreaterThan(Date.now());
    const nxt = nextModel(first, []);
    expect(nxt).not.toBeNull();
    expect(nxt).not.toBe(first);
    unpark(first);
    expect(parkedUntil(first)).toBe(0);
  });

  test("isRateLimit detects 429 and quota errors", () => {
    expect(isRateLimit({ status: 429 })).toBe(true);
    expect(isRateLimit({ message: "RESOURCE_EXHAUSTED" })).toBe(true);
    expect(isRateLimit({ message: "SyntaxError" })).toBe(false);
  });
});
