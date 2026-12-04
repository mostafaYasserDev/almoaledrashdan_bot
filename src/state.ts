import { Database } from "bun:sqlite";
import { DB_PATH } from "./config";

const db = new Database(DB_PATH, { create: true });
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS chats (
  chat_id   TEXT PRIMARY KEY,
  session_id TEXT,
  model     TEXT,
  agent     TEXT,
  workdir   TEXT,
  last_prompt TEXT,
  voice_mode INTEGER DEFAULT 0,
  updated   INTEGER
);
CREATE TABLE IF NOT EXISTS reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  due INTEGER NOT NULL,
  text TEXT NOT NULL,
  repeat_spec TEXT,
  kind TEXT DEFAULT 'reminder',
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  content TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS shortcuts (
  chat_id TEXT NOT NULL,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY (chat_id, name)
);
CREATE TABLE IF NOT EXISTS bookmarks (
  chat_id TEXT NOT NULL,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  PRIMARY KEY (chat_id, name)
);
CREATE TABLE IF NOT EXISTS inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guest_chat_id TEXT NOT NULL,
  guest_name TEXT NOT NULL,
  guest_username TEXT,
  owner_msg_id INTEGER,
  guest_msg_id INTEGER,
  bot_msg_id INTEGER,
  direction TEXT DEFAULT 'in',
  text TEXT NOT NULL,
  status TEXT DEFAULT 'pending',
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS blocked_guests (
  guest_chat_id TEXT PRIMARY KEY,
  name TEXT,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS managed_chats (
  chat_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  active INTEGER DEFAULT 1,
  settings TEXT NOT NULL,
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS group_warns (
  chat_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  count INTEGER DEFAULT 0,
  updated INTEGER NOT NULL,
  PRIMARY KEY (chat_id, user_id)
);
CREATE TABLE IF NOT EXISTS group_filters (
  chat_id TEXT NOT NULL,
  keyword TEXT NOT NULL,
  reply TEXT NOT NULL,
  PRIMARY KEY (chat_id, keyword)
);
CREATE TABLE IF NOT EXISTS scheduled_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_chat_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  due INTEGER NOT NULL,
  repeat_spec TEXT,
  text TEXT NOT NULL,
  media_type TEXT,
  media_file_id TEXT,
  created INTEGER NOT NULL
);
`);

for (const alter of [
  "ALTER TABLE chats ADD COLUMN voice_mode INTEGER DEFAULT 0",
  "ALTER TABLE reminders ADD COLUMN repeat_spec TEXT",
  "ALTER TABLE reminders ADD COLUMN kind TEXT DEFAULT 'reminder'",
  "ALTER TABLE inbox ADD COLUMN guest_msg_id INTEGER",
  "ALTER TABLE inbox ADD COLUMN bot_msg_id INTEGER",
  "ALTER TABLE inbox ADD COLUMN direction TEXT DEFAULT 'in'",
]) {
  try {
    db.exec(alter);
  } catch {}
}

export type ChatRow = {
  chat_id: string;
  session_id: string | null;
  model: string | null;
  agent: string | null;
  workdir: string | null;
  last_prompt: string | null;
  voice_mode: number | null;
  updated: number | null;
};

export type ReminderRow = {
  id: number;
  chat_id: string;
  due: number;
  text: string;
  repeat_spec: string | null;
  kind: string | null;
  created: number;
};

export function getChat(chatId: string | number): ChatRow | null {
  return (db.query("SELECT * FROM chats WHERE chat_id = ?").get(String(chatId)) as ChatRow) ?? null;
}

export function upsertChat(chatId: string | number, patch: Partial<ChatRow>) {
  const id = String(chatId);
  const cur = getChat(id);
  const row = {
    chat_id: id,
    session_id: patch.session_id !== undefined ? patch.session_id : cur?.session_id ?? null,
    model: patch.model !== undefined ? patch.model : cur?.model ?? null,
    agent: patch.agent !== undefined ? patch.agent : cur?.agent ?? null,
    workdir: patch.workdir !== undefined ? patch.workdir : cur?.workdir ?? null,
    last_prompt: patch.last_prompt !== undefined ? patch.last_prompt : cur?.last_prompt ?? null,
    voice_mode: patch.voice_mode !== undefined ? patch.voice_mode : cur?.voice_mode ?? 0,
    updated: Date.now(),
  };
  db.query(
    `INSERT INTO chats (chat_id, session_id, model, agent, workdir, last_prompt, voice_mode, updated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET
       session_id=excluded.session_id, model=excluded.model, agent=excluded.agent,
       workdir=excluded.workdir, last_prompt=excluded.last_prompt, voice_mode=excluded.voice_mode, updated=excluded.updated`
  ).run(row.chat_id, row.session_id, row.model, row.agent, row.workdir, row.last_prompt, row.voice_mode, row.updated);
  return row;
}

export function chatForSession(sessionId: string): string | null {
  const r = db.query("SELECT chat_id FROM chats WHERE session_id = ?").get(sessionId) as { chat_id: string } | null;
  return r?.chat_id ?? null;
}

export function allChats(): ChatRow[] {
  return db.query("SELECT * FROM chats").all() as ChatRow[];
}

export function addReminder(
  chatId: string | number,
  due: number,
  text: string,
  repeatSpec: string | null = null,
  kind: "reminder" | "task" = "reminder"
): number {
  const res = db
    .query("INSERT INTO reminders (chat_id, due, text, repeat_spec, kind, created) VALUES (?, ?, ?, ?, ?, ?)")
    .run(String(chatId), due, text, repeatSpec, kind, Date.now());
  return Number(res.lastInsertRowid);
}

export function updateReminderDue(id: number, due: number) {
  db.query("UPDATE reminders SET due = ? WHERE id = ?").run(due, id);
}

export function dueReminders(now = Date.now()): ReminderRow[] {
  return db.query("SELECT * FROM reminders WHERE due <= ? ORDER BY due").all(now) as ReminderRow[];
}

export function deleteReminder(id: number, chatId?: string | number): boolean {
  const res =
    chatId !== undefined
      ? db.query("DELETE FROM reminders WHERE id = ? AND chat_id = ?").run(id, String(chatId))
      : db.query("DELETE FROM reminders WHERE id = ?").run(id);
  return res.changes > 0;
}

export function listReminders(chatId: string | number): ReminderRow[] {
  return db.query("SELECT * FROM reminders WHERE chat_id = ? ORDER BY due").all(String(chatId)) as ReminderRow[];
}

export function addMemory(chatId: string | number, content: string): number {
  const res = db
    .query("INSERT INTO memories (chat_id, content, created) VALUES (?, ?, ?)")
    .run(String(chatId), content, Date.now());
  return Number(res.lastInsertRowid);
}

export function listMemories(chatId: string | number): { id: number; content: string; created: number }[] {
  return db
    .query("SELECT id, content, created FROM memories WHERE chat_id = ? ORDER BY id DESC LIMIT 30")
    .all(String(chatId)) as { id: number; content: string; created: number }[];
}

export function deleteMemory(id: number, chatId: string | number): boolean {
  const res = db.query("DELETE FROM memories WHERE id = ? AND chat_id = ?").run(id, String(chatId));
  return res.changes > 0;
}

export function setShortcut(chatId: string | number, name: string, prompt: string) {
  db.query(
    `INSERT INTO shortcuts (chat_id, name, prompt, created) VALUES (?, ?, ?, ?)
     ON CONFLICT(chat_id, name) DO UPDATE SET prompt=excluded.prompt, created=excluded.created`
  ).run(String(chatId), name, prompt, Date.now());
}

export function getShortcut(chatId: string | number, name: string): string | null {
  const r = db
    .query("SELECT prompt FROM shortcuts WHERE chat_id = ? AND name = ?")
    .get(String(chatId), name) as { prompt: string } | null;
  return r?.prompt ?? null;
}

export function listShortcuts(chatId: string | number): { name: string; prompt: string }[] {
  return db
    .query("SELECT name, prompt FROM shortcuts WHERE chat_id = ? ORDER BY name")
    .all(String(chatId)) as { name: string; prompt: string }[];
}

export function deleteShortcut(chatId: string | number, name: string): boolean {
  const res = db.query("DELETE FROM shortcuts WHERE chat_id = ? AND name = ?").run(String(chatId), name);
  return res.changes > 0;
}

export function setBookmark(chatId: string | number, name: string, path: string) {
  db.query(
    `INSERT INTO bookmarks (chat_id, name, path) VALUES (?, ?, ?)
     ON CONFLICT(chat_id, name) DO UPDATE SET path=excluded.path`
  ).run(String(chatId), name, path);
}

export function listBookmarks(chatId: string | number): { name: string; path: string }[] {
  return db
    .query("SELECT name, path FROM bookmarks WHERE chat_id = ? ORDER BY name")
    .all(String(chatId)) as { name: string; path: string }[];
}

export function deleteBookmark(chatId: string | number, name: string): boolean {
  const res = db.query("DELETE FROM bookmarks WHERE chat_id = ? AND name = ?").run(String(chatId), name);
  return res.changes > 0;
}

export function metaGet(key: string): string | null {
  const r = db.query("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | null;
  return r?.value ?? null;
}

export function metaSet(key: string, value: string) {
  db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
}

export function closeDb() {
  db.close();
}

export type GroupSettings = {
  captcha: boolean;
  antiflood: boolean;
  cleanService: boolean;
  aiChat: boolean;
  lockLinks: boolean;
  lockUsernames: boolean;
  lockForwards: boolean;
  lockMedia: boolean;
  maxWarns: number;
  welcomeText: string | null;
  rulesText: string | null;
  blacklist: string[];
};

export const DEFAULT_GROUP_SETTINGS: GroupSettings = {
  captcha: false,
  antiflood: true,
  cleanService: true,
  aiChat: true,
  lockLinks: false,
  lockUsernames: false,
  lockForwards: false,
  lockMedia: false,
  maxWarns: 3,
  welcomeText: null,
  rulesText: null,
  blacklist: [],
};

export type ManagedChatRow = {
  chat_id: string;
  type: string;
  title: string;
  active: number;
  settings: GroupSettings;
  updated: number;
};

export function upsertManagedChat(
  chatId: string | number,
  type: string,
  title: string,
  active = 1,
  patch?: Partial<GroupSettings>
): ManagedChatRow {
  const cur = getManagedChat(chatId);
  const merged: GroupSettings = { ...DEFAULT_GROUP_SETTINGS, ...(cur?.settings ?? {}), ...(patch ?? {}) };
  const now = Date.now();
  db.query(
    `INSERT INTO managed_chats (chat_id, type, title, active, settings, updated)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET
       type=excluded.type, title=excluded.title, active=excluded.active, settings=excluded.settings, updated=excluded.updated`
  ).run(String(chatId), type, title, active, JSON.stringify(merged), now);
  return { chat_id: String(chatId), type, title, active, settings: merged, updated: now };
}

export function getManagedChat(chatId: string | number): ManagedChatRow | null {
  const r = db.query("SELECT * FROM managed_chats WHERE chat_id = ?").get(String(chatId)) as
    | { chat_id: string; type: string; title: string; active: number; settings: string; updated: number }
    | null;
  if (!r) return null;
  let parsed: Partial<GroupSettings> = {};
  try {
    parsed = JSON.parse(r.settings);
  } catch {}
  return { ...r, settings: { ...DEFAULT_GROUP_SETTINGS, ...parsed } };
}

export function listManagedChats(onlyActive = true): ManagedChatRow[] {
  const q = onlyActive
    ? "SELECT * FROM managed_chats WHERE active = 1 ORDER BY updated DESC"
    : "SELECT * FROM managed_chats ORDER BY updated DESC";
  const rows = db.query(q).all() as {
    chat_id: string;
    type: string;
    title: string;
    active: number;
    settings: string;
    updated: number;
  }[];
  return rows.map((r) => {
    let parsed: Partial<GroupSettings> = {};
    try {
      parsed = JSON.parse(r.settings);
    } catch {}
    return { ...r, settings: { ...DEFAULT_GROUP_SETTINGS, ...parsed } };
  });
}

export function addWarn(chatId: string | number, userId: string | number): number {
  const cur = getWarns(chatId, userId) + 1;
  db.query(
    `INSERT INTO group_warns (chat_id, user_id, count, updated) VALUES (?, ?, ?, ?)
     ON CONFLICT(chat_id, user_id) DO UPDATE SET count=excluded.count, updated=excluded.updated`
  ).run(String(chatId), String(userId), cur, Date.now());
  return cur;
}

export function getWarns(chatId: string | number, userId: string | number): number {
  const r = db
    .query("SELECT count FROM group_warns WHERE chat_id = ? AND user_id = ?")
    .get(String(chatId), String(userId)) as { count: number } | null;
  return r?.count ?? 0;
}

export function resetWarns(chatId: string | number, userId: string | number) {
  db.query("DELETE FROM group_warns WHERE chat_id = ? AND user_id = ?").run(String(chatId), String(userId));
}

export function setGroupFilter(chatId: string | number, keyword: string, reply: string) {
  db.query(
    `INSERT INTO group_filters (chat_id, keyword, reply) VALUES (?, ?, ?)
     ON CONFLICT(chat_id, keyword) DO UPDATE SET reply=excluded.reply`
  ).run(String(chatId), keyword.toLowerCase(), reply);
}

export function listGroupFilters(chatId: string | number): { keyword: string; reply: string }[] {
  return db
    .query("SELECT keyword, reply FROM group_filters WHERE chat_id = ? ORDER BY keyword")
    .all(String(chatId)) as { keyword: string; reply: string }[];
}

export function deleteGroupFilter(chatId: string | number, keyword: string): boolean {
  const res = db
    .query("DELETE FROM group_filters WHERE chat_id = ? AND keyword = ?")
    .run(String(chatId), keyword.toLowerCase());
  return res.changes > 0;
}

export type ScheduledPostRow = {
  id: number;
  target_chat_id: string;
  created_by: string;
  due: number;
  repeat_spec: string | null;
  text: string;
  media_type: string | null;
  media_file_id: string | null;
  created: number;
};

export function addScheduledPost(opts: {
  targetChatId: string | number;
  createdBy: string | number;
  due: number;
  repeatSpec?: string | null;
  text: string;
  mediaType?: string | null;
  mediaFileId?: string | null;
}): number {
  const res = db
    .query(
      "INSERT INTO scheduled_posts (target_chat_id, created_by, due, repeat_spec, text, media_type, media_file_id, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(
      String(opts.targetChatId),
      String(opts.createdBy),
      opts.due,
      opts.repeatSpec ?? null,
      opts.text,
      opts.mediaType ?? null,
      opts.mediaFileId ?? null,
      Date.now()
    );
  return Number(res.lastInsertRowid);
}

export function dueScheduledPosts(now = Date.now()): ScheduledPostRow[] {
  return db.query("SELECT * FROM scheduled_posts WHERE due <= ? ORDER BY due").all(now) as ScheduledPostRow[];
}

export function updateScheduledPostDue(id: number, due: number) {
  db.query("UPDATE scheduled_posts SET due = ? WHERE id = ?").run(due, id);
}

export function listScheduledPosts(targetChatId: string | number): ScheduledPostRow[] {
  return db
    .query("SELECT * FROM scheduled_posts WHERE target_chat_id = ? ORDER BY due")
    .all(String(targetChatId)) as ScheduledPostRow[];
}

export function deleteScheduledPost(id: number, targetChatId?: string | number): boolean {
  const res =
    targetChatId !== undefined
      ? db.query("DELETE FROM scheduled_posts WHERE id = ? AND target_chat_id = ?").run(id, String(targetChatId))
      : db.query("DELETE FROM scheduled_posts WHERE id = ?").run(id);
  return res.changes > 0;
}

export type InboxRow = {
  id: number;
  guest_chat_id: string;
  guest_name: string;
  guest_username: string | null;
  owner_msg_id: number | null;
  guest_msg_id: number | null;
  bot_msg_id: number | null;
  direction: string | null;
  text: string;
  status: string;
  created: number;
};

export type GuestSummary = {
  guest_chat_id: string;
  guest_name: string;
  guest_username: string | null;
  pending_count: number;
  total_count: number;
  last_at: number;
};

export function addInbox(
  guestChatId: string | number,
  guestName: string,
  guestUsername: string | null,
  text: string,
  opts?: { direction?: "in" | "out" | "ai"; guestMsgId?: number; botMsgId?: number; status?: "pending" | "replied" }
): number {
  const direction = opts?.direction ?? "in";
  const status = opts?.status ?? (direction === "in" ? "pending" : "replied");
  const res = db
    .query(
      "INSERT INTO inbox (guest_chat_id, guest_name, guest_username, guest_msg_id, bot_msg_id, direction, text, status, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(
      String(guestChatId),
      guestName,
      guestUsername,
      opts?.guestMsgId ?? null,
      opts?.botMsgId ?? null,
      direction,
      text,
      status,
      Date.now()
    );
  return Number(res.lastInsertRowid);
}

export function setInboxOwnerMsg(id: number, ownerMsgId: number) {
  db.query("UPDATE inbox SET owner_msg_id = ? WHERE id = ?").run(ownerMsgId, id);
}

export function getInboxById(id: number): InboxRow | null {
  return (db.query("SELECT * FROM inbox WHERE id = ?").get(id) as InboxRow) ?? null;
}

export function getInboxByOwnerMsg(ownerMsgId: number): InboxRow | null {
  return (db.query("SELECT * FROM inbox WHERE owner_msg_id = ?").get(ownerMsgId) as InboxRow) ?? null;
}

export function markInboxReplied(id: number) {
  db.query("UPDATE inbox SET status = 'replied' WHERE id = ?").run(id);
}

export function markGuestAllRead(guestChatId: string | number) {
  db.query("UPDATE inbox SET status = 'replied' WHERE guest_chat_id = ? AND status = 'pending'").run(
    String(guestChatId)
  );
}

export function listPendingInbox(limit = 15): InboxRow[] {
  return db
    .query("SELECT * FROM inbox WHERE status = 'pending' AND COALESCE(direction, 'in') = 'in' ORDER BY id DESC LIMIT ?")
    .all(limit) as InboxRow[];
}

export function listUniqueGuests(opts?: { limit?: number; offset?: number; onlyUnread?: boolean }): GuestSummary[] {
  const limit = opts?.limit ?? 7;
  const offset = opts?.offset ?? 0;
  const having = opts?.onlyUnread ? "HAVING pending_count > 0" : "";
  return db
    .query(
      `SELECT
         guest_chat_id,
         MAX(guest_name) AS guest_name,
         MAX(guest_username) AS guest_username,
         SUM(CASE WHEN status = 'pending' AND COALESCE(direction, 'in') = 'in' THEN 1 ELSE 0 END) AS pending_count,
         COUNT(*) AS total_count,
         MAX(created) AS last_at
       FROM inbox
       GROUP BY guest_chat_id
       ${having}
       ORDER BY last_at DESC
       LIMIT ? OFFSET ?`
    )
    .all(limit, offset) as GuestSummary[];
}

export function countUniqueGuests(onlyUnread = false): number {
  if (!onlyUnread) {
    const r = db.query("SELECT COUNT(DISTINCT guest_chat_id) AS c FROM inbox").get() as { c: number } | null;
    return r?.c ?? 0;
  }
  const r = db
    .query(
      "SELECT COUNT(*) AS c FROM (SELECT guest_chat_id FROM inbox WHERE status = 'pending' AND COALESCE(direction, 'in') = 'in' GROUP BY guest_chat_id)"
    )
    .get() as { c: number } | null;
  return r?.c ?? 0;
}

export function deleteGuestHistory(guestChatId: string | number): number {
  const res = db.query("DELETE FROM inbox WHERE guest_chat_id = ?").run(String(guestChatId));
  return res.changes;
}

export function listGuestHistory(guestChatId: string | number, limit = 20): InboxRow[] {
  const rows = db
    .query("SELECT * FROM inbox WHERE guest_chat_id = ? ORDER BY id DESC LIMIT ?")
    .all(String(guestChatId), limit) as InboxRow[];
  return rows.reverse();
}

export function getGuestMode(guestChatId: string | number): "relay" | "chat" {
  return metaGet(`guest_mode:${guestChatId}`) === "chat" ? "chat" : "relay";
}

export function setGuestMode(guestChatId: string | number, mode: "relay" | "chat") {
  metaSet(`guest_mode:${guestChatId}`, mode);
}

export type TranscriptMode = "folded" | "silent" | "full";

export function getTranscriptMode(chatId: string | number): TranscriptMode {
  const v = metaGet(`transcript_mode:${chatId}`);
  if (v === "silent" || v === "full") return v;
  return "folded";
}

export function setTranscriptMode(chatId: string | number, mode: TranscriptMode) {
  metaSet(`transcript_mode:${chatId}`, mode);
}

export function blockGuest(guestChatId: string | number, name?: string) {
  db.query(
    "INSERT INTO blocked_guests (guest_chat_id, name, created) VALUES (?, ?, ?) ON CONFLICT(guest_chat_id) DO UPDATE SET name=excluded.name"
  ).run(String(guestChatId), name ?? null, Date.now());
}

export function unblockGuest(guestChatId: string | number): boolean {
  const res = db.query("DELETE FROM blocked_guests WHERE guest_chat_id = ?").run(String(guestChatId));
  return res.changes > 0;
}

export function isGuestBlocked(guestChatId: string | number): boolean {
  const r = db.query("SELECT 1 FROM blocked_guests WHERE guest_chat_id = ?").get(String(guestChatId));
  return !!r;
}

export function listBlockedGuests(): { guest_chat_id: string; name: string | null; created: number }[] {
  return db.query("SELECT * FROM blocked_guests ORDER BY created DESC LIMIT 20").all() as {
    guest_chat_id: string;
    name: string | null;
    created: number;
  }[];
}

export type ActiveContactGuest = {
  guestChatId: string;
  guestName: string;
  bannerMsgId?: number;
  lastActivity: number;
};

export function getActiveContactGuest(ownerChatId: string | number): ActiveContactGuest | null {
  const raw = metaGet(`active_contact:${ownerChatId}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed?.guestChatId) return null;
    return { lastActivity: parsed.lastActivity ?? Date.now(), ...parsed };
  } catch {
    return null;
  }
}

export function setActiveContactGuest(
  ownerChatId: string | number,
  guest: ActiveContactGuest | null
) {
  if (!guest) {
    db.query("DELETE FROM meta WHERE key = ?").run(`active_contact:${ownerChatId}`);
    return;
  }
  metaSet(`active_contact:${ownerChatId}`, JSON.stringify(guest));
}

export function hasGuestBeenGreeted(guestChatId: string | number): boolean {
  return metaGet(`guest_greeted:${guestChatId}`) === "1";
}

export function markGuestGreeted(guestChatId: string | number) {
  metaSet(`guest_greeted:${guestChatId}`, "1");
}
