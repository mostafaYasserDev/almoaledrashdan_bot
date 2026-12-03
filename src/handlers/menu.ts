import { InlineKeyboard, type Bot } from "grammy";
import { CFG, getBotName } from "../config";
import { esc, truncate } from "../format";
import * as state from "../state";
import { isContactEnabled, setContactEnabled } from "./contact";
import { clearPendingInput } from "./groupMenu";

function mainMenuView() {
  const kb = new InlineKeyboard()
    .text("🤖 الذكاء والموديلات", "menu:ai")
    .text("📂 الملفات والنظام", "menu:sys")
    .row()
    .text("⏰ التذكيرات والذاكرة", "menu:prod")
    .text("📬 رسائل الزوار", "menu:contact")
    .row()
    .text("🛡️ الجروبات والقنوات", "menu:groups")
    .text("✖️ إغلاق", "menu:close");
  return {
    text: `<b>🎛️ لوحة تحكم ${esc(getBotName())}</b>\nاختار القسم اللي عايزه بدون حفظ أوامر:`,
    reply_markup: kb,
  };
}

function voiceModeLabel(mode?: number | null): string {
  if (mode === 2) return "🔊 الصوت: دائماً";
  if (mode === 0) return "🔇 الصوت: مغلق";
  return "🎙️ الصوت: تلقائي";
}

function aiMenuView(chatId: number) {
  const row = state.getChat(chatId);
  const voiceLabel = voiceModeLabel(row?.voice_mode ?? 1);
  const tMode = state.getTranscriptMode(chatId);
  const tLabel =
    tMode === "folded" ? "📝 التفريغ: مطوي" : tMode === "silent" ? "📝 التفريغ: صامت" : "📝 التفريغ: ظاهر";
  const kb = new InlineKeyboard()
    .text("🧠 تغيير الموديل", "act:model")
    .text("🕵️ تغيير الوكيل", "act:agent")
    .row()
    .text("📜 الجلسات السابقة", "act:sessions")
    .text(voiceLabel, "act:voice")
    .row()
    .text(tLabel, "act:transcript_mode")
    .text("🎙️ محادثة Live", "act:livevoice")
    .row()
    .text("📤 تصدير المحادثة", "act:export")
    .text("🆕 جلسة جديدة", "act:new")
    .row()
    .text("🔙 رجوع", "menu:main");
  return {
    text: `<b>🤖 الذكاء والموديلات</b>\nالموديل: <code>${esc(row?.model || CFG.defaultModel)}</code>\nالوكيل: <code>${esc(row?.agent || CFG.defaultAgent)}</code>`,
    reply_markup: kb,
  };
}

function sysMenuView(chatId: number) {
  const row = state.getChat(chatId);
  const kb = new InlineKeyboard()
    .text("📂 متصفح الملفات", "act:files")
    .text("📌 المشاريع المحفوظة", "act:bookmarks")
    .row()
    .text("🖥️ صحة اللاب", "act:sys")
    .text("📝 تعديلات Git", "act:diff")
    .row()
    .text("⚙️ المهام الخلفية", "act:jobs")
    .text("⬇️ تحديث البوت", "act:check_update")
    .row()
    .text("🔄 إعادة تشغيل البوت", "act:restart")
    .text("🔙 رجوع", "menu:main");
  return {
    text: `<b>📂 الملفات والنظام</b>\nمجلد العمل: <code>${esc(row?.workdir || CFG.workdir)}</code>`,
    reply_markup: kb,
  };
}

function prodMenuView(chatId: number) {
  const rems = state.listReminders(chatId).length;
  const mems = state.listMemories(chatId).length;
  const scs = state.listShortcuts(chatId).length;
  const kb = new InlineKeyboard()
    .text(`⏰ التذكيرات (${rems})`, "act:reminders")
    .text(`🧠 الذاكرة (${mems})`, "act:memory")
    .row()
    .text(`⚡ الاختصارات (${scs})`, "act:shortcuts")
    .text("📋 الطابور", "act:queue")
    .row()
    .text("🔙 رجوع", "menu:main");
  return {
    text: "<b>⏰ التذكيرات والذاكرة والاختصارات</b>\nلإضافة جديد اكتب: <code>/remind</code> أو <code>/remember</code> أو <code>/shortcut</code>",
    reply_markup: kb,
  };
}

function contactMenuView(onlyUnread = false, page = 0) {
  const PAGE_SIZE = 7;
  const enabled = isContactEnabled();
  const totalGuests = state.countUniqueGuests(onlyUnread);
  const totalPages = Math.max(1, Math.ceil(totalGuests / PAGE_SIZE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const guests = state.listUniqueGuests({ limit: PAGE_SIZE, offset: safePage * PAGE_SIZE, onlyUnread });
  const blocked = state.listBlockedGuests();
  const totalUnread = state.countUniqueGuests(true);
  const filterTag = onlyUnread ? "unread" : "all";

  const kb = new InlineKeyboard()
    .text(enabled ? "🔓 استقبال الزوار: مفتوح" : "🔒 استقبال الزوار: مغلق", "act:toggle_contact")
    .row()
    .text(onlyUnread ? "📋 الكل" : "✅ الكل", `menu:contact:all:0`)
    .text(onlyUnread ? "✅ غير مقروء فقط" : `🔴 غير مقروء (${totalUnread})`, `menu:contact:unread:0`)
    .row();

  for (const g of guests) {
    const badge = g.pending_count > 0 ? `🔴 (${g.pending_count}) ` : "💬 ";
    kb.text(`${badge}${truncate(g.guest_name, 22)} [${g.total_count}]`, `cview:${g.guest_chat_id}`).row();
  }

  if (totalPages > 1) {
    if (safePage > 0) kb.text("⬅️ السابق", `menu:contact:${filterTag}:${safePage - 1}`);
    kb.text(`${safePage + 1} / ${totalPages}`, "noop");
    if (safePage < totalPages - 1) kb.text("التالي ➡️", `menu:contact:${filterTag}:${safePage + 1}`);
    kb.row();
  }

  if (blocked.length) {
    kb.text(`🚫 المحظورين (${blocked.length})`, "act:blocked").row();
  }
  kb.text("🔙 رجوع", "menu:main");
  return {
    text: `<b>📬 بوابة التواصل والزوار</b>\nالحالة: ${enabled ? "مفتوحة 🔓" : "مغلقة 🔒"} | الزوار: ${totalGuests} | غير مقروء: ${totalUnread}\n\n<i>اضغط على أي زائر لعرض محادثته بالكامل:</i>`,
    reply_markup: kb,
  };
}

export function registerMenu(bot: Bot, onRestart?: () => void) {
  bot.command("menu", async (ctx) => {
    if (ctx.from?.id) await clearPendingInput(bot, ctx.from.id);
    const v = mainMenuView();
    await ctx.reply(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup });
  });

  bot.callbackQuery(/^menu:(main|ai|sys|prod|contact)(?::(all|unread):(\d+))?$/, async (ctx) => {
    await clearPendingInput(bot, ctx.from.id);
    const tab = ctx.match[1];
    const onlyUnread = ctx.match[2] === "unread";
    const page = Number(ctx.match[3] ?? 0);
    const chatId = ctx.chat!.id;
    const v =
      tab === "ai"
        ? aiMenuView(chatId)
        : tab === "sys"
        ? sysMenuView(chatId)
        : tab === "prod"
        ? prodMenuView(chatId)
        : tab === "contact"
        ? contactMenuView(onlyUnread, page)
        : mainMenuView();
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery("menu:close", async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.deleteMessage().catch(() => {});
  });

  bot.callbackQuery("noop", (ctx) => ctx.answerCallbackQuery());

  bot.callbackQuery("act:toggle_contact", async (ctx) => {
    setContactEnabled(!isContactEnabled());
    const v = contactMenuView();
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery(isContactEnabled() ? "🟢 تم فتح التواصل" : "🔴 تم إغلاق التواصل");
  });

  bot.callbackQuery("act:blocked", async (ctx) => {
    const list = state.listBlockedGuests();
    if (!list.length) return void (await ctx.answerCallbackQuery("مفيش حد محظور"));
    const kb = new InlineKeyboard();
    for (const b of list) {
      kb.text(`🔓 فك حظر ${truncate(b.name || b.guest_chat_id, 22)}`, `cunblock:${b.guest_chat_id}`).row();
    }
    kb.text("🔙 رجوع", "menu:contact");
    await ctx.editMessageText("<b>🚫 قائمة المحظورين</b>", { parse_mode: "HTML", reply_markup: kb }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery("act:voice", async (ctx) => {
    const row = state.getChat(ctx.chat!.id);
    const cur = row?.voice_mode ?? 1;
    const next = cur === 1 ? 2 : cur === 2 ? 0 : 1;
    state.upsertChat(ctx.chat!.id, { voice_mode: next });
    const v = aiMenuView(ctx.chat!.id);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    const msg =
      next === 2
        ? "🔊 الصوت: دائماً (يرد بصوت على كل رسالة)"
        : next === 1
          ? "🎙️ الصوت: تلقائي (يرد بريكورد على الفويس)"
          : "🔇 تم إغلاق الرد الصوتي";
    await ctx.answerCallbackQuery(msg);
  });

  bot.callbackQuery("act:transcript_mode", async (ctx) => {
    const cur = state.getTranscriptMode(ctx.chat!.id);
    const next: state.TranscriptMode = cur === "folded" ? "silent" : cur === "silent" ? "full" : "folded";
    state.setTranscriptMode(ctx.chat!.id, next);
    const v = aiMenuView(ctx.chat!.id);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    const label = next === "folded" ? "مطوي أعلى الرد" : next === "silent" ? "صامت تماماً" : "ظاهر كرسالة";
    await ctx.answerCallbackQuery(`📝 وضع التفريغ: ${label}`);
  });

  bot.callbackQuery("act:restart", async (ctx) => {
    await ctx.answerCallbackQuery("🔄 جاري إعادة التشغيل…");
    await ctx.reply("🔄 حاضر، هعمل إعادة تشغيل وراجعلك في ثواني…");
    setTimeout(() => onRestart?.(), 500);
  });
}
