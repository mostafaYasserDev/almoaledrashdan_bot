import { InlineKeyboard, InputFile, type Bot, type Context } from "grammy";
import { statSync } from "node:fs";
import { basename } from "node:path";
import { CFG, getBotName, setTtsStyle } from "../config";
import { esc, truncate } from "../format";
import { clearParked, parkedUntil, shortModel, unpark } from "../models";
import * as oc from "../oc";
import { parseSchedule, parseWhen } from "../reminders";
import { activeTurns, ensureSession, permIndex, queues, runPrompt, sessionChatCache, withChatLock } from "../runtime";
import * as state from "../state";
import { getGitDiffSummary, getSystemReport } from "../system";
import { buildFilesView } from "./files";
import { exitLiveChat } from "./contact";
import { buildGroupPanel, clearPendingInput } from "./groupMenu";
import { isChatAdmin } from "./groups";
import { dispatchMediaDirectives, sendMediaFile } from "../mediaBridge";
import { findFiles, killProcessByPid, listTopProcesses, openTargetOnDevice } from "../deviceControl";
import { applyUpdate, checkForUpdates, scheduleServiceRestart } from "../updater";

const findCache = new Map<string, string>();
let findSeq = 0;

async function buildProcessesView() {
  const procs = await listTopProcesses(8);
  const lines = [
    "<b>📊 أكثر البرامج والعمليات استهلاكاً للذاكرة</b>",
    "━━━━━━━━━━━━━━━",
    ...procs.map((p) => `• <b>${esc(p.name)}</b> (<code>${p.pid}</code>) — <b>${p.memMb} MB</b>${p.cpu !== "—" ? ` • CPU ${esc(p.cpu)}` : ""}`),
  ];
  const kb = new InlineKeyboard();
  for (const p of procs.slice(0, 6)) {
    kb.text(`🛑 إيقاف ${truncate(p.name, 16)} (${p.pid})`, `act:kill:${p.pid}`).row();
  }
  kb.text("🔄 تحديث القائمة", "act:ps")
    .row()
    .text("🔙 رجوع للقائمة", "menu:sys")
    .row()
    .text("✖️ إغلاق", "menu:close");
  return { text: lines.join("\n"), reply_markup: kb };
}

function buildHelpText(): string {
  return `<b>🤖 ${esc(getBotName())} — تحت أمرك</b>

ابعت أي طلب بالعربي أو فويس أو صور، وأنا أبدأ التنفيذ على جهازك فوراً.

<b>الأوامر الأساسية:</b>
/menu — لوحة التحكم الشاملة (كل المزايا في أزرار)
/new — جلسة جديدة
/files — متصفح الملفات
/abort — إيقاف المهمة الحالية
/status — الحالة العامة
/help — المساعدة

<i>💡 كل الأدوات التانية (الموديلات، التذكيرات، الذاكرة، الاختصارات، صحة اللاب، ورسائل الزوار) موجودة جوا /menu بدون زحمة.</i>`;
}

async function stopActiveTurn(sessionId: string, reason: string) {
  const t = activeTurns.get(sessionId);
  await oc.interruptSession(sessionId).catch(() => {});
  if (t) await t.fail(reason);
}

async function formatJobsReport(): Promise<string> {
  const jobs = await oc.listJobs();
  const running = jobs.filter((j) => j.status === "running");
  const finished = jobs.filter((j) => ["completed", "error", "cancelled"].includes(j.status)).slice(0, 10);
  if (!running.length && !finished.length) return "✅ مفيش مهام خلفية حالياً.";
  const lines: string[] = ["<b>⚙️ المهام الخلفية</b>"];
  if (running.length) {
    lines.push("\n<b>شغالة دلوقتي:</b>");
    for (const j of running.slice(0, 10)) {
      const title = j.title || j.command || j.description || j.kind;
      lines.push(`• ⏳ <code>${esc(String(j.id).slice(0, 12))}</code> — ${esc(truncate(String(title), 70))}`);
    }
  }
  if (finished.length) {
    lines.push("\n<b>آخر المهام المنتهية:</b>");
    for (const j of finished) {
      const icon = j.status === "completed" ? "✅" : j.status === "cancelled" ? "🛑" : "⚠️";
      const title = j.title || j.command || j.description || j.kind;
      lines.push(`• ${icon} <code>${esc(String(j.id).slice(0, 12))}</code> — ${esc(truncate(String(title), 70))}`);
    }
  }
  return lines.join("\n");
}

function buildModelView(chatId: number) {
  const row = state.getChat(chatId);
  const cur = row?.model || CFG.defaultModel;
  const kb = new InlineKeyboard();
  let anyParked = false;
  CFG.models.forEach((m, i) => {
    const parked = parkedUntil(m) ? "⏳ " : "";
    if (parked) anyParked = true;
    kb.text(`${m === cur ? "✅ " : parked}${shortModel(m)}`, `m:${i}`);
    if (i % 2 === 1) kb.row();
  });
  if (CFG.models.length % 2 === 1) kb.row();
  if (anyParked) kb.text("♻️ فك حظر الموقوفة", "act:unpark").row();
  kb.text("🔙 رجوع", "menu:ai");
  return {
    text: `<b>🧠 الموديل الحالي:</b> <code>${esc(cur)}</code>\nاختار البديل:`,
    reply_markup: kb,
  };
}

function buildAgentView(chatId: number) {
  const row = state.getChat(chatId);
  const cur = row?.agent || CFG.defaultAgent;
  const kb = new InlineKeyboard();
  for (const a of CFG.agents) {
    kb.text(`${a === cur ? "✅ " : ""}${a}`, `a:${a}`).row();
  }
  kb.text("🔙 رجوع", "menu:ai");
  return {
    text: `<b>🕵️ الوكيل الحالي:</b> <code>${esc(cur)}</code>\nاختار الوكيل:`,
    reply_markup: kb,
  };
}

async function buildSessionsView(chatId: number) {
  const cur = state.getChat(chatId)?.session_id;
  const list = await oc.listSessions(10).catch(() => []);
  const kb = new InlineKeyboard();
  for (const s of list) {
    const mark = s.id === cur ? "✅ " : "";
    const localTitle = state.metaGet(`session_title:${s.id}`);
    const displayTitle =
      s.title && !s.title.startsWith("تليجرام ") ? s.title : localTitle || s.title || s.id;
    kb.text(`${mark}${truncate(displayTitle, 38)}`, `s:${s.id}`).row();
  }
  kb.text("🔄 تحديث", "act:sessions")
    .row()
    .text("🔙 رجوع للقائمة", "menu:ai")
    .row()
    .text("✖️ إغلاق", "menu:close");
  return {
    text: list.length ? "<b>📜 الجلسات السابقة</b>\nاختار جلسة للتبديل:" : "مفيش جلسات حالياً.",
    reply_markup: kb,
  };
}

function buildRemindersView(chatId: number) {
  const list = state.listReminders(chatId);
  const kb = new InlineKeyboard();
  const lines = ["<b>⏰ التذكيرات والمهام المجدولة</b>"];
  if (!list.length) {
    lines.push("\nمفيش تذكيرات حالياً.\nللإضافة: <code>/remind 10m نص</code> أو <code>/automate daily@09:00 مهمة</code>");
  } else {
    for (const r of list) {
      const icon = r.kind === "task" ? "🤖" : "⏰";
      const rep = r.repeat_spec ? ` [${r.repeat_spec}]` : "";
      lines.push(`${icon} #${r.id} — ${esc(new Date(r.due).toLocaleString("ar-EG"))}${esc(rep)} — ${esc(truncate(r.text, 55))}`);
      kb.text(`🗑️ حذف #${r.id}`, `delrem:${r.id}`).row();
    }
  }
  kb.text("🔙 رجوع", "menu:prod");
  return { text: lines.join("\n"), reply_markup: kb };
}

function buildMemoryView(chatId: number) {
  const list = state.listMemories(chatId);
  const kb = new InlineKeyboard();
  const lines = ["<b>🧠 الذاكرة الدائمة</b>"];
  if (!list.length) {
    lines.push("\nالذاكرة فاضية لسه.\nللإضافة: <code>/remember نص المعلومة</code>");
  } else {
    for (const m of list) {
      lines.push(`#${m.id} — ${esc(truncate(m.content, 110))}`);
      kb.text(`🗑️ #${m.id}`, `delmem:${m.id}`);
    }
    kb.row();
  }
  kb.text("🔙 رجوع", "menu:prod");
  return { text: lines.join("\n"), reply_markup: kb };
}

function buildShortcutsView(chatId: number) {
  const list = state.listShortcuts(chatId);
  const kb = new InlineKeyboard();
  if (!list.length) {
    kb.text("🔙 رجوع", "menu:prod");
    return {
      text: "<b>⚡ الاختصارات</b>\nمفيش اختصارات حالياً.\nللإضافة: <code>/shortcut اسم الطلب</code>",
      reply_markup: kb,
    };
  }
  for (const s of list) {
    kb.text(`⚡ ${truncate(s.name, 18)}`, `sc:${s.name}`).text("🗑️", `delsc:${s.name}`).row();
  }
  kb.text("🔙 رجوع", "menu:prod");
  return { text: "<b>⚡ الاختصارات المحفوظة</b>\nاضغط ⚡ للتشغيل أو 🗑️ للحذف:", reply_markup: kb };
}

function buildBookmarksView(chatId: number) {
  const list = state.listBookmarks(chatId);
  const kb = new InlineKeyboard();
  if (!list.length) {
    kb.text("🔙 رجوع", "menu:sys");
    return {
      text: "<b>📌 المشاريع المحفوظة</b>\nمفيش مشاريع محفوظة.\nللإضافة: <code>/bookmark اسم المسار</code> أو من متصفح الملفات.",
      reply_markup: kb,
    };
  }
  for (const b of list) {
    kb.text(`📌 ${truncate(b.name, 18)}`, `bm:${b.name}`).text("🗑️", `delbm:${b.name}`).row();
  }
  kb.text("🔙 رجوع", "menu:sys");
  return { text: "<b>📌 المشاريع المحفوظة</b>\nاضغط للانتقال أو 🗑️ للحذف:", reply_markup: kb };
}

function buildQueueView(chatId: number) {
  const q = queues.get(chatId) ?? [];
  const kb = new InlineKeyboard();
  if (q.length) kb.text("🧹 مسح الطابور", "act:clear_queue").row();
  kb.text("🔙 رجوع", "menu:prod");
  const text = q.length
    ? ["<b>📋 الطابور الحالي</b>", ...q.map((x, i) => `${i + 1}. ${esc(truncate(x.text, 80))}`)].join("\n")
    : "<b>📋 الطابور</b>\nالطابور فاضي ✅";
  return { text, reply_markup: kb };
}

async function renderView(
  ctx: Context,
  view: { text: string; reply_markup?: InlineKeyboard },
  editInPlace: boolean
) {
  if (editInPlace && ctx.callbackQuery?.message) {
    await ctx
      .editMessageText(view.text, { parse_mode: "HTML", reply_markup: view.reply_markup })
      .catch(() => {});
  } else {
    await ctx.reply(view.text, { parse_mode: "HTML", reply_markup: view.reply_markup });
  }
}

export function registerCommands(bot: Bot, onRestart?: () => void) {
  bot.command("start", async (ctx) => {
    const arg = (ctx.match ?? "").trim();
    if (arg.startsWith("manage_")) {
      const chatId = arg.slice(7);
      if (await isChatAdmin(bot, chatId, ctx.from!.id)) {
        const chat = state.getManagedChat(chatId);
        if (chat) {
          const v = buildGroupPanel(chat);
          return void (await ctx.reply(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }));
        }
      }
      return void (await ctx.reply("⚠️ لازم تكون مشرف في الجروب ده أو تضيفني كمشرف فيه الأول."));
    }
    await ctx.reply(buildHelpText(), { parse_mode: "HTML" });
  });
  bot.command("help", (ctx) => ctx.reply(buildHelpText(), { parse_mode: "HTML" }));
  bot.command("id", (ctx) => ctx.reply(`رقم الشات: <code>${ctx.chat.id}</code>`, { parse_mode: "HTML" }));

  bot.command("new", async (ctx) => {
    if (ctx.from?.id) await clearPendingInput(bot, ctx.from.id);
    await exitLiveChat(bot, ctx.chat.id);
    await withChatLock(ctx.chat.id, async () => {
      const row = state.getChat(ctx.chat.id);
      queues.delete(ctx.chat.id);
      if (row?.session_id) {
        await stopActiveTurn(row.session_id, "تم إلغاء المهمة لبدء جلسة جديدة");
      }
      const model = row?.model || CFG.defaultModel;
      const agent = row?.agent || CFG.defaultAgent;
      const workdir = row?.workdir || CFG.workdir;
      try {
        const s = await oc.createSession({ directory: workdir, model, agent, title: `تليجرام ${ctx.chat.id}` });
        sessionChatCache.set(s.id, String(ctx.chat.id));
        state.upsertChat(ctx.chat.id, { session_id: s.id });
        await ctx.reply("🆕 فتحنا صفحة جديدة على بياض! ابعت طلبك وعلى بركة الله.");
      } catch (e: any) {
        await ctx.reply(`⚠️ ${e.message}`);
      }
    });
  });

  bot.command("model", async (ctx) => renderView(ctx, buildModelView(ctx.chat.id), false));
  bot.command("agent", async (ctx) => renderView(ctx, buildAgentView(ctx.chat.id), false));

  bot.command("dir", async (ctx) => {
    const arg = (ctx.match ?? "").trim();
    const row = state.getChat(ctx.chat.id);
    if (!arg) {
      await ctx.reply(`📂 مجلد العمل: <code>${esc(row?.workdir || CFG.workdir)}</code>`, { parse_mode: "HTML" });
      return;
    }
    const path = arg.replace(/^~(?=\/|$)/, process.env.HOME || "");
    try {
      const st = statSync(path);
      if (!st.isDirectory()) throw new Error("مش مجلد");
    } catch {
      await ctx.reply("⚠️ المسار مش موجود أو مش مجلد.");
      return;
    }
    await withChatLock(ctx.chat.id, async () => {
      const latest = state.getChat(ctx.chat.id);
      queues.delete(ctx.chat.id);
      if (latest?.session_id) {
        await stopActiveTurn(latest.session_id, "تم إلغاء المهمة لتغيير مجلد العمل");
      }
      try {
        const s = await oc.createSession({
          directory: path,
          model: latest?.model || CFG.defaultModel,
          agent: latest?.agent || CFG.defaultAgent,
          title: `تليجرام ${ctx.chat.id}`,
        });
        sessionChatCache.set(s.id, String(ctx.chat.id));
        state.upsertChat(ctx.chat.id, { workdir: path, session_id: s.id });
        await ctx.reply(`📂 تمام يا ريس، شدّينا الرحال وبنشتغل من <code>${esc(path)}</code>`, { parse_mode: "HTML" });
      } catch (e: any) {
        await ctx.reply(`⚠️ فشل إنشاء الجلسة في المجلد الجديد: ${e.message}`);
      }
    });
  });

  bot.command("status", async (ctx) => {
    const row = state.getChat(ctx.chat.id);
    const sid = row?.session_id;
    const busy = sid ? activeTurns.has(sid) : false;
    const lines = [
      "<b>📊 الحالة العامة</b>",
      `الموديل: <code>${esc(row?.model || CFG.defaultModel)}</code>`,
      `الوكيل: <code>${esc(row?.agent || CFG.defaultAgent)}</code>`,
      `المجلد: <code>${esc(row?.workdir || CFG.workdir)}</code>`,
      `الجلسة: <code>${sid ? esc(sid.slice(0, 18)) + "…" : "—"}</code>`,
      `الرد الصوتي: ${(row?.voice_mode ?? 0) === 2 ? "دائماً 🔊" : (row?.voice_mode ?? 0) === 1 ? "عند الفويس فقط 🎙️" : "مغلق 🔇 (نص فقط)"}`,
      `مشغول: ${busy ? "نعم ⏳" : "لا ✅"}`,
      `الطابور: ${queues.get(ctx.chat.id)?.length ?? 0}`,
    ];
    await ctx.reply(lines.join("\n"), { parse_mode: "HTML" });
  });

  bot.command("sys", async (ctx) => {
    await ctx.replyWithChatAction("typing");
    const kb = new InlineKeyboard().text("🔄 تحديث", "act:sys").text("🔙 القائمة", "menu:sys");
    await ctx.reply(await getSystemReport(), { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("diff", async (ctx) => {
    const row = state.getChat(ctx.chat.id);
    const kb = new InlineKeyboard().text("🔄 تحديث", "act:diff").text("🔙 القائمة", "menu:sys");
    await ctx.reply(await getGitDiffSummary(row?.workdir || CFG.workdir), { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("export", async (ctx) => {
    const row = state.getChat(ctx.chat.id);
    if (!row?.session_id) return void (await ctx.reply("مفيش جلسة حالية لتصديرها."));
    try {
      const msgs = await oc.getSessionMessages(row.session_id);
      if (!msgs.length) return void (await ctx.reply("الجلسة لسه فاضية."));
      const lines = [`# تصدير جلسة ${getBotName()} (${row.session_id})\n`];
      for (const m of msgs) {
        const role = m?.info?.role === "user" ? "👤 المستخدم" : `🤖 ${getBotName()}`;
        const parts = Array.isArray(m?.parts)
          ? m.parts.filter((p: any) => p?.type === "text" && p?.text).map((p: any) => p.text).join("\n")
          : "";
        if (parts) lines.push(`## ${role}\n\n${parts}\n`);
      }
      const buf = Buffer.from(lines.join("\n---\n\n"), "utf8");
      await ctx.replyWithDocument(new InputFile(buf, `chat-${row.session_id.slice(0, 10)}.md`));
    } catch (e: any) {
      await ctx.reply(`⚠️ تعذّر التصدير: ${e.message}`);
    }
  });

  bot.command("voice", async (ctx) => {
    const arg = (ctx.match ?? "").trim().toLowerCase();
    if (arg === "fusha" || arg === "فصحى") {
      setTtsStyle("fusha");
      return void (await ctx.reply("🗣️ تم ضبط نطق الريكوردات على <b>العربية الفصحى الواضحة</b>.", { parse_mode: "HTML" }));
    }
    if (arg === "egyptian" || arg === "مصري") {
      setTtsStyle("egyptian");
      return void (await ctx.reply("🗣️ تم ضبط نطق الريكوردات على <b>اللهجة المصرية</b>.", { parse_mode: "HTML" }));
    }
    const row = state.getChat(ctx.chat.id);
    const cur = row?.voice_mode ?? 0;
    let next: number;
    if (arg === "auto" || arg === "تلقائي" || arg === "voice") next = 1;
    else if (arg === "on" || arg === "تشغيل" || arg === "always") next = 2;
    else if (arg === "off" || arg === "إيقاف") next = 0;
    else next = cur === 0 ? 1 : cur === 1 ? 2 : 0;
    state.upsertChat(ctx.chat.id, { voice_mode: next });
    const msg =
      next === 2
        ? "🔊 <b>الرد الصوتي: دائماً</b>\nسأرسل لك ريكورد صوتي مع كل رد (نص أو فويس)."
        : next === 1
          ? "🎙️ <b>الرد الصوتي: عند الفويس فقط</b>\nإذا أرسلت لي فويس سأرد عليك بريكورد، وإذا أرسلت نصاً سأرد بنص فقط."
          : "🔇 <b>الرد الصوتي: مغلق</b>\nسنكتفي بالرسائل النصية فقط (ويمكنك تغييره في أي وقت عبر /voice).";
    await ctx.reply(msg, { parse_mode: "HTML" });
  });

  bot.command(["screenshot", "ss"], async (ctx) => {
    await ctx.replyWithChatAction("upload_photo");
    await dispatchMediaDirectives(bot, ctx.chat.id, "[TG_SCREENSHOT]");
  });

  bot.command("find", async (ctx) => {
    const query = (ctx.match ?? "").trim();
    if (!query) {
      return void (await ctx.reply("الصيغة: <code>/find اسم_الملف</code>\nمثال: <code>/find report</code>", { parse_mode: "HTML" }));
    }
    await ctx.replyWithChatAction("typing");
    const row = state.getChat(ctx.chat.id);
    const hits = findFiles(query, row?.workdir || CFG.workdir, 8);
    if (!hits.length) {
      return void (await ctx.reply(`🔍 لم أجد ملفات تطابق: <code>${esc(query)}</code>`, { parse_mode: "HTML" }));
    }
    const kb = new InlineKeyboard();
    const lines = [`<b>🔍 نتائج البحث عن:</b> <code>${esc(query)}</code>`, "━━━━━━━━━━━━━━━"];
    for (const full of hits) {
      const id = String(++findSeq);
      findCache.set(id, full);
      if (findCache.size > 300) {
        const first = findCache.keys().next().value;
        if (first) findCache.delete(first);
      }
      lines.push(`• <code>${esc(full)}</code>`);
      kb.text(`📤 ${truncate(basename(full), 28)}`, `act:fsend:${id}`).row();
    }
    kb.text("✖️ إغلاق", "menu:close");
    await ctx.reply(lines.join("\n"), { parse_mode: "HTML", reply_markup: kb });
  });

  bot.command("ps", async (ctx) => {
    await ctx.replyWithChatAction("typing");
    try {
      const v = await buildProcessesView();
      await ctx.reply(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup });
    } catch (e: any) {
      await ctx.reply(`⚠️ تعذّر عرض العمليات:\n<code>${esc(truncate(e?.message ?? String(e), 250))}</code>`, { parse_mode: "HTML" });
    }
  });

  bot.command("kill", async (ctx) => {
    const pid = Number((ctx.match ?? "").trim());
    if (!pid) return void (await ctx.reply("الصيغة: <code>/kill 1234</code>", { parse_mode: "HTML" }));
    try {
      await killProcessByPid(pid);
      await ctx.reply(`🛑 تم إرسال أمر إيقاف للعملية <code>${pid}</code>.`, { parse_mode: "HTML" });
    } catch (e: any) {
      await ctx.reply(`⚠️ تعذّر إيقاف العملية:\n<code>${esc(truncate(e?.message ?? String(e), 250))}</code>`, { parse_mode: "HTML" });
    }
  });

  bot.command("open", async (ctx) => {
    const target = (ctx.match ?? "").trim();
    if (!target) {
      return void (await ctx.reply("الصيغة: <code>/open https://google.com</code> أو مسار ملف/تطبيق.", { parse_mode: "HTML" }));
    }
    try {
      await openTargetOnDevice(target);
      await ctx.reply(`🚀 تم فتح: <code>${esc(target)}</code>`, { parse_mode: "HTML" });
    } catch (e: any) {
      await ctx.reply(`⚠️ تعذّر الفتح على الجهاز:\n<code>${esc(truncate(e?.message ?? String(e), 250))}</code>`, { parse_mode: "HTML" });
    }
  });

  bot.command("update", async (ctx) => {
    await ctx.replyWithChatAction("typing");
    try {
      const info = await checkForUpdates();
      if (info.behind === 0) {
        return void (await ctx.reply(`✅ أنت على أحدث إصدار بالفعل (<code>${esc(info.currentSha)}</code>).`, { parse_mode: "HTML" }));
      }
      const list = info.commits.map((c) => `• <code>${esc(c)}</code>`).join("\n");
      const kb = new InlineKeyboard().text("⬇️ تثبيت التحديث الآن", "act:do_update");
      await ctx.reply(
        `🆕 <b>يوجد ${info.behind} تحديث جديد</b> (<code>${esc(info.currentSha)}</code> ← <code>${esc(info.remoteSha)}</code>)\n\n${list}`,
        { parse_mode: "HTML", reply_markup: kb }
      );
    } catch (e: any) {
      await ctx.reply(`⚠️ تعذّر فحص التحديثات: ${esc(e?.message ?? String(e))}`, { parse_mode: "HTML" });
    }
  });

  bot.command("remember", async (ctx) => {
    const text = (ctx.match ?? "").trim();
    if (!text) return void (await ctx.reply("الصيغة: <code>/remember أنا بشتغل دايماً بـ Bun و TypeScript</code>", { parse_mode: "HTML" }));
    const id = state.addMemory(ctx.chat.id, text);
    await ctx.reply(`🧠 حفظتها في الدفتر (#${id}). هتكون في بالي في كل جلسة جديدة.`);
  });

  bot.command("memory", async (ctx) => renderView(ctx, buildMemoryView(ctx.chat.id), false));

  bot.command("forget", async (ctx) => {
    const id = Number((ctx.match ?? "").trim());
    if (!id) return void (await ctx.reply("الصيغة: <code>/forget 3</code>", { parse_mode: "HTML" }));
    const ok = state.deleteMemory(id, ctx.chat.id);
    await ctx.reply(ok ? "🗑️ مسحتها من الدفتر." : "⚠️ المعلومة دي مش موجودة.");
  });

  bot.command("shortcut", async (ctx) => {
    const raw = (ctx.match ?? "").trim();
    if (!raw) return void (await renderView(ctx, buildShortcutsView(ctx.chat.id), false));
    const m = raw.match(/^(\S+)\s+([\s\S]+)$/);
    if (!m) return void (await ctx.reply("الصيغة: <code>/shortcut اسم الطلب</code>", { parse_mode: "HTML" }));
    state.setShortcut(ctx.chat.id, m[1], m[2].trim());
    await ctx.reply(`⚡ تمام، حفظت الاختصار <code>${esc(m[1])}</code>. شغّله بـ <code>/run ${esc(m[1])}</code>`, { parse_mode: "HTML" });
  });

  bot.command("run", async (ctx) => {
    const name = (ctx.match ?? "").trim();
    if (!name) return void (await ctx.reply("الصيغة: <code>/run اسم_الاختصار</code>", { parse_mode: "HTML" }));
    const prompt = state.getShortcut(ctx.chat.id, name);
    if (!prompt) return void (await ctx.reply(`⚠️ مفيش اختصار بالاسم <code>${esc(name)}</code>.`, { parse_mode: "HTML" }));
    await runPrompt(bot, ctx.chat.id, prompt);
  });

  bot.command("queue", async (ctx) => {
    const arg = (ctx.match ?? "").trim().toLowerCase();
    if (arg === "clear" || arg === "مسح") {
      queues.delete(ctx.chat.id);
      return void (await ctx.reply("🧹 تم مسح الطابور."));
    }
    await renderView(ctx, buildQueueView(ctx.chat.id), false);
  });

  bot.command("abort", async (ctx) => {
    if (ctx.from?.id) await clearPendingInput(bot, ctx.from.id);
    const row = state.getChat(ctx.chat.id);
    if (!row?.session_id) return void (await ctx.reply("مفيش جلسة شغالة."));
    try {
      await stopActiveTurn(row.session_id, "تم الإيقاف ✋");
      await ctx.reply("✋ أوقفت المهمة.");
    } catch (e: any) {
      await ctx.reply(`⚠️ ${e.message}`);
    }
  });

  bot.command("retry", async (ctx) => {
    const row = state.getChat(ctx.chat.id);
    if (!row?.last_prompt) return void (await ctx.reply("مفيش طلب سابق."));
    await runPrompt(bot, ctx.chat.id, row.last_prompt);
  });

  bot.command("jobs", async (ctx) => {
    try {
      const kb = new InlineKeyboard().text("🔄 تحديث", "act:jobs").text("🔙 القائمة", "menu:sys");
      await ctx.reply(await formatJobsReport(), { parse_mode: "HTML", reply_markup: kb });
    } catch (e: any) {
      await ctx.reply(`⚠️ ${e.message}`);
    }
  });

  bot.command("sessions", async (ctx) => renderView(ctx, await buildSessionsView(ctx.chat.id), false));

  bot.command("remind", async (ctx) => {
    const raw = (ctx.match ?? "").trim();
    const m = raw.match(/^(\S+)\s+([\s\S]+)$/);
    if (!m) {
      return void (await ctx.reply(
        "الصيغة: <code>/remind 10m نص</code> أو متكرر: <code>/remind daily@09:00 نص</code> أو <code>/remind every@2h نص</code>",
        { parse_mode: "HTML" }
      ));
    }
    const sched = parseSchedule(m[1]);
    if (!sched) {
      return void (await ctx.reply("مش فاهم الوقت. أمثلة: <code>10m</code> أو <code>2h</code> أو <code>09:30</code> أو <code>daily@09:00</code> أو <code>every@2h</code>", { parse_mode: "HTML" }));
    }
    state.addReminder(ctx.chat.id, sched.due, m[2].trim(), sched.repeatSpec, "reminder");
    const rep = sched.repeatSpec ? ` (متكرر: ${sched.repeatSpec})` : "";
    await ctx.reply(`⏰ تمام يا ريس، هفكرك في <b>${esc(new Date(sched.due).toLocaleString("ar-EG"))}</b>${esc(rep)}`, { parse_mode: "HTML" });
  });

  bot.command("automate", async (ctx) => {
    const raw = (ctx.match ?? "").trim();
    const m = raw.match(/^(\S+)\s+([\s\S]+)$/);
    if (!m) {
      return void (await ctx.reply("الصيغة: <code>/automate daily@09:00 اعمل فحص لمساحة القرص وابعتلي ملخص</code>", { parse_mode: "HTML" }));
    }
    const sched = parseSchedule(m[1]);
    if (!sched) return void (await ctx.reply("⚠️ صيغة الوقت غير واضحة. مثال: <code>10m</code> أو <code>daily@09:00</code>", { parse_mode: "HTML" }));
    state.addReminder(ctx.chat.id, sched.due, m[2].trim(), sched.repeatSpec, "task");
    await ctx.reply(`🤖 تم جدولة المهمة للتنفيذ التلقائي في <b>${esc(new Date(sched.due).toLocaleString("ar-EG"))}</b>`, { parse_mode: "HTML" });
  });

  bot.command("reminders", async (ctx) => renderView(ctx, buildRemindersView(ctx.chat.id), false));

  bot.command("delremind", async (ctx) => {
    const id = Number((ctx.match ?? "").trim());
    if (!id) return void (await ctx.reply("الصيغة: /delremind 3"));
    const deleted = state.deleteReminder(id, ctx.chat.id);
    await ctx.reply(deleted ? "🗑️ اتحذف." : "⚠️ التذكير مش موجود أو مش بتاعك.");
  });

  bot.command("restart", async (ctx) => {
    await ctx.reply("🔄 حاضر، هعمل إعادة تشغيل وراجعلك في ثواني…");
    setTimeout(() => onRestart?.(), 500);
  });

  bot.command("exit", async (ctx) => {
    const exited = await exitLiveChat(bot, ctx.chat.id);
    if (!exited) return void (await ctx.reply(`أنت بالفعل في شات ${getBotName()}.`));
  });

  // ─────────────────────────────── callbacks ───────────────────────────────

  bot.callbackQuery(/^m:(\d+)$/, async (ctx) => {
    const idx = Number(ctx.match[1]);
    const model = CFG.models[idx];
    if (!model) return void (await ctx.answerCallbackQuery("موديل غير معروف"));
    try {
      const { sessionId } = await ensureSession(ctx.chat!.id);
      await oc.switchModel(sessionId, model);
      unpark(model);
      state.upsertChat(ctx.chat!.id, { model });
      await ctx.answerCallbackQuery(`✅ ${shortModel(model)}`);
      await renderView(ctx, buildModelView(ctx.chat!.id), true);
    } catch (e: any) {
      await ctx.answerCallbackQuery("⚠️ فشل التغيير");
      await ctx.reply(`⚠️ ${e.message}`);
    }
  });

  bot.callbackQuery(/^a:(.+)$/, async (ctx) => {
    const agent = ctx.match[1];
    try {
      const { sessionId } = await ensureSession(ctx.chat!.id);
      await oc.switchAgent(sessionId, agent);
      state.upsertChat(ctx.chat!.id, { agent });
      await ctx.answerCallbackQuery(`✅ ${agent}`);
      await renderView(ctx, buildAgentView(ctx.chat!.id), true);
    } catch (e: any) {
      await ctx.answerCallbackQuery("⚠️ فشل");
      await ctx.reply(`⚠️ ${e.message}`);
    }
  });

  bot.callbackQuery(/^s:(.+)$/, async (ctx) => {
    const sid = ctx.match[1];
    await withChatLock(ctx.chat!.id, async () => {
      const cur = state.getChat(ctx.chat!.id);
      if (cur?.session_id && cur.session_id !== sid && activeTurns.has(cur.session_id)) {
        await stopActiveTurn(cur.session_id, "تم التبديل لجلسة أخرى");
      }
      let patch: Partial<state.ChatRow> = { session_id: sid };
      try {
        const remote = await oc.getSession(sid);
        if (remote?.model?.providerID && remote?.model?.id) {
          patch.model = `${remote.model.providerID}/${remote.model.id}`;
        }
        if (remote?.agent) patch.agent = remote.agent;
        if (remote?.directory) patch.workdir = remote.directory;
      } catch {}
      state.upsertChat(ctx.chat!.id, patch);
      sessionChatCache.set(sid, String(ctx.chat!.id));
      await ctx.answerCallbackQuery("✅ تم التبديل للجلسة");
      await renderView(ctx, await buildSessionsView(ctx.chat!.id), true);
    });
  });

  bot.callbackQuery(/^abort:(.+)$/, async (ctx) => {
    const sid = ctx.match[1];
    await stopActiveTurn(sid, "تم الإيقاف ✋");
    await ctx.answerCallbackQuery("✋ تم الإيقاف");
  });

  bot.callbackQuery(
    /^act:(model|agent|sessions|export|new|files|bookmarks|sys|diff|jobs|reminders|memory|shortcuts|queue|unpark|clear_queue)$/,
    async (ctx) => {
      const act = ctx.match[1];
      const chatId = ctx.chat!.id;
      const row = state.getChat(chatId);

      if (act === "unpark") {
        clearParked();
        await ctx.answerCallbackQuery("♻️ تم فك حظر كل الموديلات");
        return void (await renderView(ctx, buildModelView(chatId), true));
      }
      if (act === "clear_queue") {
        queues.delete(chatId);
        await ctx.answerCallbackQuery("🧹 تم مسح الطابور");
        return void (await renderView(ctx, buildQueueView(chatId), true));
      }

      await ctx.answerCallbackQuery();

      if (act === "model") return void (await renderView(ctx, buildModelView(chatId), true));
      if (act === "agent") return void (await renderView(ctx, buildAgentView(chatId), true));
      if (act === "sessions") return void (await renderView(ctx, await buildSessionsView(chatId), true));
      if (act === "reminders") return void (await renderView(ctx, buildRemindersView(chatId), true));
      if (act === "memory") return void (await renderView(ctx, buildMemoryView(chatId), true));
      if (act === "shortcuts") return void (await renderView(ctx, buildShortcutsView(chatId), true));
      if (act === "bookmarks") return void (await renderView(ctx, buildBookmarksView(chatId), true));
      if (act === "queue") return void (await renderView(ctx, buildQueueView(chatId), true));

      if (act === "files") {
        try {
          return void (await renderView(ctx, buildFilesView(row?.workdir || CFG.workdir), true));
        } catch {
          return void (await ctx.reply("⚠️ مقدرتش أفتح مجلد العمل الحالي."));
        }
      }

      if (act === "new") {
        await exitLiveChat(bot, chatId);
        await withChatLock(chatId, async () => {
          if (row?.session_id) await stopActiveTurn(row.session_id, "تم إلغاء المهمة لبدء جلسة جديدة");
          const s = await oc.createSession({
            directory: row?.workdir || CFG.workdir,
            model: row?.model || CFG.defaultModel,
            agent: row?.agent || CFG.defaultAgent,
            title: `تليجرام ${chatId}`,
          });
          sessionChatCache.set(s.id, String(chatId));
          state.upsertChat(chatId, { session_id: s.id });
          const kb = new InlineKeyboard().text("🔙 رجوع", "menu:ai");
          await renderView(ctx, { text: "🆕 فتحنا صفحة جديدة على بياض! ابعت طلبك.", reply_markup: kb }, true);
        });
        return;
      }

      if (act === "sys") {
        const kb = new InlineKeyboard().text("🔄 تحديث", "act:sys").text("🔙 رجوع", "menu:sys");
        return void (await renderView(ctx, { text: await getSystemReport(), reply_markup: kb }, true));
      }

      if (act === "diff") {
        const kb = new InlineKeyboard().text("🔄 تحديث", "act:diff").text("🔙 رجوع", "menu:sys");
        return void (await renderView(
          ctx,
          { text: await getGitDiffSummary(row?.workdir || CFG.workdir), reply_markup: kb },
          true
        ));
      }

      if (act === "jobs") {
        const kb = new InlineKeyboard().text("🔄 تحديث", "act:jobs").text("🔙 رجوع", "menu:sys");
        try {
          return void (await renderView(ctx, { text: await formatJobsReport(), reply_markup: kb }, true));
        } catch (e: any) {
          return void (await renderView(ctx, { text: `⚠️ ${esc(e.message)}`, reply_markup: kb }, true));
        }
      }

      if (act === "export") {
        if (!row?.session_id) return void (await ctx.reply("مفيش جلسة حالية لتصديرها."));
        const msgs = await oc.getSessionMessages(row.session_id).catch(() => []);
        if (!msgs.length) return void (await ctx.reply("الجلسة لسه فاضية."));
        const lines = [`# تصدير جلسة ${getBotName()} (${row.session_id})\n`];
        for (const m of msgs) {
          const role = m?.info?.role === "user" ? "👤 المستخدم" : `🤖 ${getBotName()}`;
          const parts = Array.isArray(m?.parts)
            ? m.parts.filter((p: any) => p?.type === "text" && p?.text).map((p: any) => p.text).join("\n")
            : "";
          if (parts) lines.push(`## ${role}\n\n${parts}\n`);
        }
        return void (await ctx.replyWithDocument(
          new InputFile(Buffer.from(lines.join("\n---\n\n"), "utf8"), `chat-${row.session_id.slice(0, 10)}.md`)
        ));
      }
    }
  );

  bot.callbackQuery(/^sc:(.+)$/, async (ctx) => {
    const prompt = state.getShortcut(ctx.chat!.id, ctx.match[1]);
    if (!prompt) return void (await ctx.answerCallbackQuery("غير موجود"));
    await ctx.answerCallbackQuery("⚡ جاري التنفيذ…");
    await runPrompt(bot, ctx.chat!.id, prompt);
  });

  bot.callbackQuery(/^delsc:(.+)$/, async (ctx) => {
    const ok = state.deleteShortcut(ctx.chat!.id, ctx.match[1]);
    await ctx.answerCallbackQuery(ok ? "🗑️ تم الحذف" : "غير موجود");
    await renderView(ctx, buildShortcutsView(ctx.chat!.id), true);
  });

  bot.callbackQuery(/^delbm:(.+)$/, async (ctx) => {
    const ok = state.deleteBookmark(ctx.chat!.id, ctx.match[1]);
    await ctx.answerCallbackQuery(ok ? "🗑️ تم الحذف" : "غير موجود");
    await renderView(ctx, buildBookmarksView(ctx.chat!.id), true);
  });

  bot.callbackQuery(/^delmem:(\d+)$/, async (ctx) => {
    const ok = state.deleteMemory(Number(ctx.match[1]), ctx.chat!.id);
    await ctx.answerCallbackQuery(ok ? "🗑️ تم الحذف" : "غير موجود");
    await renderView(ctx, buildMemoryView(ctx.chat!.id), true);
  });

  bot.callbackQuery(/^snooze:(10m|1h)$/, async (ctx) => {
    const dur = ctx.match[1];
    const due = parseWhen(dur);
    const msgText = ctx.callbackQuery.message?.text ?? "تذكير";
    const clean = msgText.replace(/^⏰\s*تذكير من [^\n]+\n?/, "").trim() || "تذكير";
    if (due) {
      state.addReminder(ctx.chat!.id, due, clean, null, "reminder");
      await ctx.answerCallbackQuery(`⏰ تم التأجيل ${dur === "10m" ? "10 دقائق" : "ساعة"}`);
      await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    }
  });

  bot.callbackQuery(/^delrem:(\d+)$/, async (ctx) => {
    const id = Number(ctx.match[1]);
    const deleted = state.deleteReminder(id, ctx.chat!.id);
    await ctx.answerCallbackQuery(deleted ? "🗑️ اتحذف" : "غير موجود");
    if (deleted) {
      await renderView(ctx, buildRemindersView(ctx.chat!.id), true);
    }
  });

  bot.callbackQuery(/^p:([^:]+):(once|always|reject)$/, async (ctx) => {
    const key = ctx.match[1];
    const decision = ctx.match[2] as "once" | "always" | "reject";
    const entry = permIndex.get(key);
    if (!entry) return void (await ctx.answerCallbackQuery("الطلب انتهى"));
    try {
      await oc.replyPermission(entry.sessionID, entry.requestID, decision);
      permIndex.delete(key);
      const label = decision === "once" ? "✅ مسموح مرة" : decision === "always" ? "♾️ مسموح دائمًا" : "❌ مرفوض";
      await ctx.answerCallbackQuery(label);
      await ctx.editMessageText(label);
    } catch {
      await ctx.answerCallbackQuery("⚠️ فشل");
    }
  });

  bot.callbackQuery("act:screenshot", async (ctx) => {
    await ctx.answerCallbackQuery("📸 جاري التقاط الشاشة...");
    await ctx.replyWithChatAction("upload_photo").catch(() => {});
    await dispatchMediaDirectives(bot, ctx.chat!.id, "[TG_SCREENSHOT]");
  });

  bot.callbackQuery("act:check_update", async (ctx) => {
    await ctx.answerCallbackQuery("🔍 جاري فحص التحديثات...");
    try {
      const info = await checkForUpdates();
      if (info.behind === 0) {
        const kb = new InlineKeyboard()
          .text("🔄 إعادة الفحص", "act:check_update")
          .row()
          .text("🔙 رجوع للقائمة", "menu:main")
          .row()
          .text("✖️ إغلاق", "menu:close");
        const msg = [
          `<b>✅ أنت على أحدث إصدار</b>`,
          `━━━━━━━━━━━━━━━`,
          `الإصدار الحالي: <code>${esc(info.currentSha)}</code>`,
          info.lastCommit ? `آخر تحديث مثبّت:\n• <code>${esc(info.lastCommit)}</code>` : "",
        ]
          .filter(Boolean)
          .join("\n");
        return void (await ctx.editMessageText(msg, { parse_mode: "HTML", reply_markup: kb }).catch(() =>
          ctx.reply(msg, { parse_mode: "HTML", reply_markup: kb })
        ));
      }
      const list = info.commits.map((c) => `• <code>${esc(c)}</code>`).join("\n");
      const kb = new InlineKeyboard()
        .text("✅ تأكيد وتثبيت التحديث الآن", "act:do_update")
        .row()
        .text("🔙 رجوع للقائمة", "menu:main")
        .row()
        .text("✖️ إغلاق", "menu:close");
      const msg = [
        `🆕 <b>يتوفر تحديث جديد (${info.behind})</b>`,
        `الإصدار: <code>${esc(info.currentSha)}</code> ← <code>${esc(info.remoteSha)}</code>`,
        `━━━━━━━━━━━━━━━`,
        `<b>✨ التغييرات والإضافات الجديدة:</b>`,
        list,
      ].join("\n");
      await ctx.editMessageText(msg, { parse_mode: "HTML", reply_markup: kb }).catch(() =>
        ctx.reply(msg, { parse_mode: "HTML", reply_markup: kb })
      );
    } catch (e: any) {
      await ctx.reply(`⚠️ تعذّر الفحص: <code>${esc(truncate(e?.message ?? String(e), 300))}</code>`, { parse_mode: "HTML" });
    }
  });

  bot.callbackQuery("act:do_update", async (ctx) => {
    await ctx.answerCallbackQuery("⬇️ جاري التحديث...");
    await ctx.editMessageText("⏳ جاري تنزيل التحديثات وتثبيت الحزم...").catch(() => {});
    const res = await applyUpdate();
    if (!res.ok) {
      return void (await ctx.editMessageText(`⚠️ تعذّر التحديث:\n<code>${esc(truncate(res.output, 500))}</code>`, { parse_mode: "HTML" }).catch(() => {}));
    }
    await ctx.editMessageText("✅ تم تنزيل التحديث بنجاح! جاري إعادة تشغيل البوت الآن...").catch(() => {});
    if (onRestart) setTimeout(() => onRestart(), 800);
    else scheduleServiceRestart();
  });

  bot.callbackQuery("act:ps", async (ctx) => {
    await ctx.answerCallbackQuery("🔄 جاري تحديث العمليات...");
    try {
      const v = await buildProcessesView();
      await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() =>
        ctx.reply(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup })
      );
    } catch (e: any) {
      await ctx.reply(`⚠️ تعذّر عرض العمليات:\n<code>${esc(truncate(e?.message ?? String(e), 250))}</code>`, { parse_mode: "HTML" });
    }
  });

  bot.callbackQuery(/^act:kill:(\d+)$/, async (ctx) => {
    const pid = Number(ctx.match[1]);
    try {
      await killProcessByPid(pid);
      await ctx.answerCallbackQuery(`🛑 تم إيقاف ${pid}`);
      const v = await buildProcessesView();
      await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    } catch (e: any) {
      await ctx.answerCallbackQuery("⚠️ فشل الإيقاف");
      await ctx.reply(`⚠️ تعذّر إيقاف العملية ${pid}:\n<code>${esc(truncate(e?.message ?? String(e), 220))}</code>`, { parse_mode: "HTML" });
    }
  });

  bot.callbackQuery(/^act:fsend:(\d+)$/, async (ctx) => {
    const full = findCache.get(ctx.match[1]);
    if (!full) return void (await ctx.answerCallbackQuery("انتهت صلاحية القائمة، أعد /find"));
    await ctx.answerCallbackQuery("📤 جاري الإرسال...");
    await sendMediaFile(bot, ctx.chat!.id, full, "auto");
  });
}
