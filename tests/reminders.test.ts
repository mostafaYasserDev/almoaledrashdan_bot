import { describe, expect, test } from "bun:test";
import { nextRepeatDue, parseSchedule, parseWhen } from "../src/reminders";

describe("reminders parseWhen", () => {
  const base = new Date("2026-12-03T10:00:00");

  test("parses minutes and hours", () => {
    expect(parseWhen("10m", base)).toBe(base.getTime() + 10 * 60_000);
    expect(parseWhen("2س", base)).toBe(base.getTime() + 2 * 3_600_000);
  });

  test("parses HH:MM for today or tomorrow", () => {
    const laterToday = parseWhen("11:30", base);
    expect(laterToday).toBe(new Date("2026-12-03T11:30:00").getTime());

    const tomorrow = parseWhen("09:30", base);
    expect(tomorrow).toBe(new Date("2026-12-04T09:30:00").getTime());
  });

  test("rejects invalid times", () => {
    expect(parseWhen("25:99", base)).toBeNull();
    expect(parseWhen("invalid", base)).toBeNull();
  });

  test("parses recurring daily and every schedules", () => {
    const daily = parseSchedule("daily@09:00", base);
    expect(daily?.repeatSpec).toBe("daily@09:00");
    expect(daily?.due).toBe(new Date("2026-12-04T09:00:00").getTime());

    const every = parseSchedule("every@2h", base);
    expect(every?.repeatSpec).toBe("every@2h");
    expect(every?.due).toBe(base.getTime() + 2 * 3_600_000);

    const next = nextRepeatDue("daily@09:00", base);
    expect(next).toBe(new Date("2026-12-04T09:00:00").getTime());
  });
});
