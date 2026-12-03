import { describe, expect, test } from "bun:test";
import { checkGroupFlood, checkLocks, formatWelcome, GROUP_ANON_BOT_ID, isContextAdmin } from "../src/handlers/groups";
import { DEFAULT_GROUP_SETTINGS } from "../src/state";

describe("groups", () => {
  test("checkLocks enforces links, usernames, forwards, media, and blacklist", () => {
    expect(
      checkLocks({ text: "ادخل على https://spam.com" }, { ...DEFAULT_GROUP_SETTINGS, lockLinks: true })
    ).toBe("الروابط مقفولة");

    expect(
      checkLocks({ text: "كلم @spammer" }, { ...DEFAULT_GROUP_SETTINGS, lockUsernames: true })
    ).toBe("المعرفات مقفولة");

    expect(
      checkLocks({ forward_origin: { type: "user" } }, { ...DEFAULT_GROUP_SETTINGS, lockForwards: true })
    ).toBe("التوجيه مقفول");

    expect(
      checkLocks({ photo: [{}] }, { ...DEFAULT_GROUP_SETTINGS, lockMedia: true })
    ).toBe("الوسائط مقفولة");

    expect(
      checkLocks({ text: "عرض خاص مجاني" }, { ...DEFAULT_GROUP_SETTINGS, blacklist: ["مجاني"] })
    ).toBe("كلمة محظورة");

    expect(checkLocks({ text: "السلام عليكم" }, DEFAULT_GROUP_SETTINGS)).toBeNull();
  });

  test("checkGroupFlood triggers after >6 messages in 5s", () => {
    const t0 = 5_000_000;
    for (let i = 0; i < 6; i++) {
      expect(checkGroupFlood(-1001, 555, t0 + i * 200)).toBe(false);
    }
    expect(checkGroupFlood(-1001, 555, t0 + 1500)).toBe(true);
  });

  test("formatWelcome substitutes name, mention, and group", () => {
    const out = formatWelcome("أهلاً {mention} في {group} يا {name}", { first_name: "أحمد", id: 42 }, "المبرمجين");
    expect(out).toContain('<a href="tg://user?id=42">أحمد</a>');
    expect(out).toContain("المبرمجين");
  });

  test("isContextAdmin recognizes anonymous group admins and sender_chat", async () => {
    const fakeBot = {} as any;
    expect(await isContextAdmin(fakeBot, -1001, GROUP_ANON_BOT_ID, -1001)).toBe(true);
    expect(await isContextAdmin(fakeBot, -1001, 12345, -1001)).toBe(true);
  });
});
