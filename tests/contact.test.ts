import { describe, expect, test } from "bun:test";
import { checkGuestRateLimit, isGuestBlockedCommand, isNoiseSpam, parseSuggestedReplies } from "../src/handlers/contact";

describe("contact", () => {
  test("isNoiseSpam detects dots, punctuation, and empty text", () => {
    expect(isNoiseSpam(".")).toBe(true);
    expect(isNoiseSpam("...")).toBe(true);
    expect(isNoiseSpam("؟؟!")).toBe(true);
    expect(isNoiseSpam("   ")).toBe(true);
    expect(isNoiseSpam("أ")).toBe(true);
    expect(isNoiseSpam("السلام عليكم")).toBe(false);
    expect(isNoiseSpam("تمام")).toBe(false);
  });

  test("isGuestBlockedCommand blocks owner commands but allows /start and /help", () => {
    expect(isGuestBlockedCommand("/menu")).toBe(true);
    expect(isGuestBlockedCommand("/sys")).toBe(true);
    expect(isGuestBlockedCommand("/new")).toBe(true);
    expect(isGuestBlockedCommand("/start")).toBe(false);
    expect(isGuestBlockedCommand("/help")).toBe(false);
    expect(isGuestBlockedCommand("مرحبا")).toBe(false);
  });

  test("checkGuestRateLimit allows normal chat and blocks flooding (>12/min)", () => {
    const guestId = 777889;
    const t0 = 2_000_000;
    for (let i = 0; i < 12; i++) {
      expect(checkGuestRateLimit(guestId, t0 + i * 1000)).toBe(true);
    }
    expect(checkGuestRateLimit(guestId, t0 + 13_000)).toBe(false);
    // After 1 minute window passes -> allowed again
    expect(checkGuestRateLimit(guestId, t0 + 65_000)).toBe(true);
  });

  test("parseSuggestedReplies parses JSON and numbered lists", () => {
    expect(parseSuggestedReplies('{"replies": ["تمام", "تحت أمرك"]}')).toEqual(["تمام", "تحت أمرك"]);
    expect(parseSuggestedReplies('1. تمام يا هند\n2. تحت أمرك')).toEqual(["تمام يا هند", "تحت أمرك"]);
  });
});
