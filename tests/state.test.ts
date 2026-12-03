import { afterAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const testDb = join(tmpdir(), `oc-tg-test-${Date.now()}.db`);
process.env.DB_PATH = testDb;

const state = await import("../src/state");

describe("state", () => {
  afterAll(() => {
    state.closeDb();
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        unlinkSync(testDb + suffix);
      } catch {}
    }
  });

  test("upsertChat and getChat", () => {
    state.upsertChat(100, { session_id: "s1", model: "m1" });
    const row = state.getChat(100);
    expect(row?.session_id).toBe("s1");
    expect(row?.model).toBe("m1");
    expect(state.chatForSession("s1")).toBe("100");
  });

  test("deleteReminder enforces chat ownership", () => {
    state.addReminder(100, Date.now() - 1000, "test reminder");
    const list = state.listReminders(100);
    expect(list.length).toBe(1);
    const id = list[0].id;

    // Different chat cannot delete
    expect(state.deleteReminder(id, 999)).toBe(false);
    expect(state.listReminders(100).length).toBe(1);

    // Owner chat can delete
    expect(state.deleteReminder(id, 100)).toBe(true);
    expect(state.listReminders(100).length).toBe(0);
  });

  test("memories, shortcuts, and bookmarks", () => {
    const memId = state.addMemory(100, "يفضل TypeScript");
    expect(state.listMemories(100).some((m) => m.id === memId)).toBe(true);
    expect(state.deleteMemory(memId, 100)).toBe(true);

    state.setShortcut(100, "st", "git status");
    expect(state.getShortcut(100, "st")).toBe("git status");
    expect(state.deleteShortcut(100, "st")).toBe(true);

    state.setBookmark(100, "bot", "/tmp");
    expect(state.listBookmarks(100)).toEqual([{ name: "bot", path: "/tmp" }]);
    expect(state.deleteBookmark(100, "bot")).toBe(true);
  });

  test("inbox and blocked_guests", () => {
    const id = state.addInbox(99999, "أحمد", "@ahmed", "أهلاً يا مصطفى");
    const msgId = Math.floor(Date.now() % 1_000_000_000);
    state.setInboxOwnerMsg(id, msgId);
    const byMsg = state.getInboxByOwnerMsg(msgId);
    expect(byMsg?.id).toBe(id);
    expect(byMsg?.status).toBe("pending");

    state.markInboxReplied(id);
    expect(state.getInboxById(id)?.status).toBe("replied");

    state.blockGuest(99999, "أحمد");
    expect(state.isGuestBlocked(99999)).toBe(true);
    expect(state.unblockGuest(99999)).toBe(true);
    expect(state.isGuestBlocked(99999)).toBe(false);
  });

  test("listUniqueGuests, listGuestHistory (in/ai/out), and markGuestAllRead", () => {
    const gid = `g_${Date.now()}`;
    state.addInbox(gid, "سعيد", "@saeed", "سلام عليكم", { direction: "in" });
    state.addInbox(gid, "سعيد", "@saeed", "أهلاً بك يا سعيد!", { direction: "ai", status: "replied" });
    state.addInbox(gid, "سعيد", "@saeed", "وعليكم السلام", { direction: "out", status: "replied" });

    const guests = state.listUniqueGuests({ limit: 20 });
    const g = guests.find((x) => x.guest_chat_id === gid);
    expect(g?.pending_count).toBe(1);
    expect(g?.total_count).toBe(3);
    expect(state.countUniqueGuests(true)).toBeGreaterThanOrEqual(1);

    const hist = state.listGuestHistory(gid, 10);
    expect(hist.map((h) => h.direction)).toEqual(["in", "ai", "out"]);

    state.markGuestAllRead(gid);
    const updated = state.listUniqueGuests({ limit: 20 }).find((x) => x.guest_chat_id === gid);
    expect(updated?.pending_count).toBe(0);

    expect(state.deleteGuestHistory(gid)).toBe(3);
    expect(state.listGuestHistory(gid, 10).length).toBe(0);
  });

  test("managed_chats, group_warns, group_filters, and scheduled_posts", () => {
    const cid = -100999;
    const mc = state.upsertManagedChat(cid, "supergroup", "جروب تجريبي", 1, { lockLinks: true });
    expect(mc.settings.lockLinks).toBe(true);
    expect(state.listManagedChats(true).some((c) => c.chat_id === String(cid))).toBe(true);

    expect(state.addWarn(cid, 123)).toBe(1);
    expect(state.addWarn(cid, 123)).toBe(2);
    state.resetWarns(cid, 123);
    expect(state.getWarns(cid, 123)).toBe(0);

    state.setGroupFilter(cid, "السعر", "السعر 100 جنيه");
    expect(state.listGroupFilters(cid).length).toBe(1);
    expect(state.deleteGroupFilter(cid, "السعر")).toBe(true);

    const pid = state.addScheduledPost({
      targetChatId: cid,
      createdBy: 1,
      due: Date.now() - 1000,
      text: "منشور مجدول",
    });
    expect(state.dueScheduledPosts().some((p) => p.id === pid)).toBe(true);
    expect(state.deleteScheduledPost(pid, cid)).toBe(true);
  });
});
