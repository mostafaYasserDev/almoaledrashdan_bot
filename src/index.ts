import { Bot } from "grammy";
import { mkdirSync } from "node:fs";
import { CFG, setDetectedBotName, TMP_DIR } from "./config";
import { registerCommands } from "./handlers/commands";
import { handleGuestUpdate, registerContact } from "./handlers/contact";
import { eventLoop } from "./handlers/events";
import { registerFiles } from "./handlers/files";
import { registerGroupMenu, tryHandleChannelPostInput } from "./handlers/groupMenu";
import { registerGroups } from "./handlers/groups";
import { startChannelPostScheduler } from "./handlers/channels";
import { cleanupOldTmpFiles, registerMedia } from "./handlers/media";
import { registerMenu } from "./handlers/menu";
import * as oc from "./oc";
import { startReminderScheduler } from "./reminders";
import { closeDb } from "./state";
import { relaunchBot } from "./updater";

if (!CFG.token) {
  console.error("TELEGRAM_BOT_TOKEN مش موجود في .env");
  process.exit(1);
}
if (!CFG.allowed.length) {
  console.error("ALLOWED_USERS مش مضبوط في .env — يجب تحديد معرف مستخدم واحد على الأقل.");
  process.exit(1);
}
mkdirSync(TMP_DIR, { recursive: true });

const bot = new Bot(CFG.token);

const ac = new AbortController();
let testServer: ReturnType<typeof Bun.serve> | null = null;
let stopReminders: (() => void) | null = null;
let stopChannelPosts: (() => void) | null = null;
let tmpCleanupTimer: ReturnType<typeof setInterval> | null = null;

const shutdown = async (sig: string, exitProcess = true) => {
  console.log(`Shutting down (${sig})…`);
  ac.abort();
  stopReminders?.();
  stopChannelPosts?.();
  if (tmpCleanupTimer) clearInterval(tmpCleanupTimer);
  testServer?.stop();
  await bot.stop();
  closeDb();
  if (exitProcess) process.exit(0);
};

const triggerRestart = () => {
  void relaunchBot(() => shutdown("RESTART", false));
};

// Group & Channel handlers run in their own isolated chat types
registerGroups(bot);
registerGroupMenu(bot);

// Private chat isolation: Owner vs Guest (with /manage & channel post allowed for group/channel admins)
bot.use(async (ctx, next) => {
  if (ctx.chat?.type && ctx.chat.type !== "private") return;
  const uid = ctx.from?.id ?? ctx.messageReaction?.user?.id;
  if (!uid) return;
  if (!CFG.allowed.includes(uid)) {
    const text = ctx.message?.text?.trim() ?? "";
    const cbData = ctx.callbackQuery?.data ?? "";
    if (
      /^\/(manage|chsched|start\s+manage_)(\s|$|_)/i.test(text) ||
      /^(menu:groups|menu:close|gcancelinput|gpanel:|glocks:|gtog:|gwarns:|grules:|gsetrules:|gclrrules:|gwelcome:|gsetwel:|gclrwel:|gfilters:|gaddflt:|gdelflt:|gblack:|gaddblk:|gdelblk:|cpanel:|chpost:|chnewsched:|chtime:|chsched:|chdel:)/.test(
        cbData
      ) ||
      (await tryHandleChannelPostInput(bot, ctx))
    ) {
      await next();
      return;
    }
    await handleGuestUpdate(bot, ctx);
    return;
  }
  await next();
});

registerMenu(bot, triggerRestart);
registerContact(bot);
registerCommands(bot, triggerRestart);
registerFiles(bot);
registerMedia(bot);

bot.catch((err) => {
  console.error("bot error:", err.error);
});

// ─────────────────────────────── local test/health API ───────────────────────────────

const TEST_SECRET = process.env.TEST_SECRET || "";

function fakeUpdate(body: any): any {
  const uid = CFG.allowed[0];
  const base: any = {
    message_id: Math.floor(Math.random() * 1e9),
    date: Math.floor(Date.now() / 1000),
    chat: { id: uid, type: "private", first_name: "SelfTest" },
    from: { id: uid, is_bot: false, first_name: "SelfTest", language_code: "ar" },
  };
  if (body.file_id) {
    if (body.kind === "voice") base.voice = { file_id: body.file_id, duration: 5, mime_type: "audio/ogg" };
    else base.audio = { file_id: body.file_id, duration: 5, mime_type: "audio/mpeg" };
    if (body.text) base.caption = body.text;
  } else {
    base.text = body.text ?? "اختبار";
  }
  return { update_id: Math.floor(Math.random() * 1e9), message: base };
}

if (TEST_SECRET) {
  testServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 7071,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/health") {
        return Response.json({ ok: true, uptime: process.uptime(), pid: process.pid });
      }
      if (url.pathname === "/test" && req.method === "POST") {
        if (req.headers.get("x-test-secret") !== TEST_SECRET) {
          return new Response("forbidden", { status: 403 });
        }
        const body = await req.json().catch(() => ({}));
        await bot.handleUpdate(fakeUpdate(body));
        return Response.json({ ok: true });
      }
      return new Response("not found", { status: 404 });
    },
  });
  console.log("test api on 127.0.0.1:7071");
}

// ─────────────────────────────── startup & shutdown ───────────────────────────────

const PRIVATE_COMMANDS = [
  { command: "menu", description: "لوحة التحكم الشاملة" },
  { command: "new", description: "جلسة جديدة" },
  { command: "files", description: "متصفح الملفات" },
  { command: "abort", description: "إيقاف المهمة" },
  { command: "status", description: "الحالة العامة" },
  { command: "help", description: "المساعدة" },
];

const GROUP_COMMANDS = [
  { command: "mod", description: "لوحة الإشراف السريعة (بالرد على رسالة)" },
  { command: "rules", description: "عرض قوانين الجروب" },
  { command: "summary", description: "تلخيص آخر النقاشات" },
  { command: "manage", description: "ضبط إعدادات الجروب في الخاص" },
];

async function syncCommands() {
  const scopes = [
    { type: "default" as const },
    { type: "all_private_chats" as const },
    { type: "all_group_chats" as const },
    { type: "all_chat_administrators" as const },
  ];
  for (const scope of scopes) {
    for (const language_code of [undefined, "en", "ar"] as const) {
      await bot.api.deleteMyCommands({ scope, language_code }).catch(() => {});
    }
  }
  await bot.api.setMyCommands(PRIVATE_COMMANDS, { scope: { type: "all_private_chats" } });
  await bot.api.setMyCommands(PRIVATE_COMMANDS, { scope: { type: "all_private_chats" }, language_code: "ar" });
  await bot.api.setMyCommands(GROUP_COMMANDS, { scope: { type: "all_group_chats" } });
  await bot.api.setMyCommands(GROUP_COMMANDS, { scope: { type: "all_group_chats" }, language_code: "ar" });
}

async function main() {
  try {
    await bot.init();
    if (bot.botInfo?.first_name) setDetectedBotName(bot.botInfo.first_name);
  } catch (e: any) {
    console.error("bot.init:", e?.message ?? e);
  }

  try {
    const s = await oc.svc();
    console.log("OpenCode service:", s.url);
  } catch (e: any) {
    console.error("OpenCode service unavailable:", e.message);
  }

  try {
    await syncCommands();
  } catch (e) {
    console.error("syncCommands:", e);
  }

  void eventLoop(bot, ac.signal);
  stopReminders = startReminderScheduler(bot);
  stopChannelPosts = startChannelPostScheduler(bot);
  tmpCleanupTimer = setInterval(() => cleanupOldTmpFiles(), 15 * 60_000);

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  if (process.env.SELFTEST === "1") {
    const uid = CFG.allowed[0];
    setTimeout(() => {
      const update: any = {
        update_id: 990001,
        message: {
          message_id: 990001,
          date: Math.floor(Date.now() / 1000),
          chat: { id: uid, type: "private", first_name: "SelfTest" },
          from: { id: uid, is_bot: false, first_name: "SelfTest", language_code: "ar" },
          text: process.env.SELFTEST_TEXT || "اختبار: قول جملة ترحيب قصيرة بالعربي",
        },
      };
      bot.handleUpdate(update).catch((e) => console.error("selftest:", e));
    }, 4000);
  }

  console.log("Bot starting…");
  await bot.start({
    allowed_updates: ["message", "callback_query", "message_reaction", "my_chat_member", "chat_member", "channel_post"],
  });
}

main().catch((e) => {
  console.error("fatal:", e);
  process.exit(1);
});
