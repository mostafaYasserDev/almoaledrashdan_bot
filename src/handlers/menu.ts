import { InlineKeyboard, type Bot } from "grammy";
import { CFG, getBotName, setEdgeVoice, setTtsStyle } from "../config";
import { esc, truncate } from "../format";
import { shortModel } from "../models";
import * as state from "../state";
import { isContactEnabled, setContactEnabled } from "./contact";
import { clearPendingInput } from "./groupMenu";

function voiceModeLabel(mode?: number | null): string {
  if (mode === 2) return "🔊 الرد الصوتي: دائماً";
  if (mode === 1) return "🎙️ الرد الصوتي: عند الفويس";
  return "🔇 الرد الصوتي: مغلق";
}

function mainMenuView(chatId?: number) {
  const row = chatId ? state.getChat(chatId) : null;
  const unread = state.countUniqueGuests(true);
  const rems = chatId ? state.listReminders(chatId).length : 0;
  const vLabel = voiceModeLabel(row?.voice_mode ?? 0);
  const model = shortModel(row?.model || CFG.defaultModel);

  const kb = new InlineKeyboard()
    .text("🤖 الذكاء والموديلات والصوت", "menu:ai")
    .row()
    .text("📂 الملفات والنظام", "menu:sys")
    .text("⏰ التذكيرات والذاكرة", "menu:prod")
    .row()
    .text(unread > 0 ? `🔴 رسائل الزوار (${unread})` : "📬 رسائل الزوار", "menu:contact")
    .text("🛡️ الجروبات والقنوات", "menu:groups")
    .row()
    .text("🆕 التحديثات والإضافات الجديدة", "act:check_update")
    .row()
    .text("✖️ إغلاق القائمة", "menu:close");
  return {
    text: [
      `<b>🎛️ لوحة تحكم ${esc(getBotName())}</b>`,
      `━━━━━━━━━━━━━━━`,
      `🧠 <code>${esc(model)}</code>  •  ${vLabel}`,
      `📬 غير مقروء: <b>${unread}</b>  •  ⏰ التذكيرات: <b>${rems}</b>`,
    ].join("\n"),
    reply_markup: kb,
  };
}

function ttsStyleLabel(): string {
  return CFG.ttsStyle === "egyptian" ? "🗣️ اللهجة: مصري" : "🗣️ اللهجة: فصحى";
}

function edgeVoiceLabel(): string {
  if (CFG.edgeVoice === "ar-EG-ShakirNeural") return "🎙️ الصوت: شاكر";
  if (CFG.edgeVoice === "ar-SY-LaithNeural") return "🎙️ الصوت: ليث";
  return "🎙️ الصوت: سلمى";
}

function aiMenuView(chatId: number) {
  const row = state.getChat(chatId);
  const voiceLabel = voiceModeLabel(row?.voice_mode ?? 0);
  const tMode = state.getTranscriptMode(chatId);
  const tLabel =
    tMode === "folded" ? "📝 التفريغ: مطوي" : tMode === "silent" ? "📝 التفريغ: صامت" : "📝 التفريغ: ظاهر";
  const kb = new InlineKeyboard()
    .text("🧠 تغيير الموديل", "act:model")
    .text("🕵️ تغيير الوكيل", "act:agent")
    .row()
    .text(voiceLabel, "act:voice")
    .text(ttsStyleLabel(), "act:tts_style")
    .row()
    .text(edgeVoiceLabel(), "act:edge_voice")
    .text(tLabel, "act:transcript_mode")
    .row()
    .text("📜 الجلسات السابقة", "act:sessions")
    .text("📤 تصدير المحادثة", "act:export")
    .row()
    .text("🆕 بدء جلسة جديدة", "act:new")
    .row()
    .text("🔙 رجوع للقائمة", "menu:main")
    .row()
    .text("✖️ إغلاق", "menu:close");
  return {
    text: [
      `<b>🤖 الذكاء والموديلات والصوت</b>`,
      `━━━━━━━━━━━━━━━`,
      `الموديل: <code>${esc(row?.model || CFG.defaultModel)}</code>`,
      `الوكيل: <code>${esc(row?.agent || CFG.defaultAgent)}</code>`,
      `الوضع الصوتي: ${voiceLabel}`,
      `💡 <i>الرد الصوتي يحدد متى يرد البوت بريكورد: (مغلق = نص فقط، عند الفويس = يرد بريكورد على الفويسات، دائماً = ريكورد لكل رد).</i>`,
    ].join("\n"),
    reply_markup: kb,
  };
}

function sysMenuView(chatId: number) {
  const row = state.getChat(chatId);
  const kb = new InlineKeyboard()
    .text("📂 متصفح الملفات", "act:files")
    .text("📌 المشاريع المحفوظة", "act:bookmarks")
    .row()
    .text("🖥️ صحة الجهاز", "act:sys")
    .text("📝 تعديلات Git", "act:diff")
    .row()
    .text("⚙️ المهام الخلفية", "act:jobs")
    .text("📸 لقطة شاشة", "act:screenshot")
    .row()
    .text("📊 العمليات الثقيلة (PS)", "act:ps")
    .text("🔄 إعادة تشغيل البوت", "act:restart")
    .row()
    .text("🔙 رجوع للقائمة", "menu:main")
    .row()
    .text("✖️ إغلاق", "menu:close");
  return {
    text: `<b>📂 الملفات والنظام</b>\n━━━━━━━━━━━━━━━\nمجلد العمل: <code>${esc(row?.workdir || CFG.workdir)}</code>`,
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
    .text("🔙 رجوع للقائمة", "menu:main")
    .row()
    .text("✖️ إغلاق", "menu:close");
  return {
    text: "<b>⏰ التذكيرات والذاكرة والاختصارات</b>\n━━━━━━━━━━━━━━━\nلإضافة جديد اكتب: <code>/remind</code> أو <code>/remember</code> أو <code>/shortcut</code>",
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
  kb.text("🔙 رجوع للقائمة", "menu:main").row().text("✖️ إغلاق", "menu:close");
  return {
    text: `<b>📬 بوابة التواصل والزوار</b>\n━━━━━━━━━━━━━━━\nالحالة: ${enabled ? "مفتوحة 🔓" : "مغلقة 🔒"} | الزوار: ${totalGuests} | غير مقروء: ${totalUnread}\n\n<i>اضغط على أي زائر لعرض محادثته بالكامل:</i>`,
    reply_markup: kb,
  };
}

export function registerMenu(bot: Bot, onRestart?: () => void) {
  bot.command("menu", async (ctx) => {
    if (ctx.from?.id) await clearPendingInput(bot, ctx.from.id);
    const v = mainMenuView(ctx.chat.id);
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
        : mainMenuView(chatId);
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
    const cur = row?.voice_mode ?? 0;
    const next = cur === 0 ? 1 : cur === 1 ? 2 : 0;
    state.upsertChat(ctx.chat!.id, { voice_mode: next });
    const v = aiMenuView(ctx.chat!.id);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    const msg =
      next === 2
        ? "🔊 الرد الصوتي: دائماً (ريكورد لكل رسالة)"
        : next === 1
          ? "🎙️ الرد الصوتي: عند الفويس فقط (ريكورد عند إرسال فويس)"
          : "🔇 الرد الصوتي: مغلق (رسائل نصية فقط)";
    await ctx.answerCallbackQuery(msg);
  });

  bot.callbackQuery("act:tts_style", async (ctx) => {
    const next = CFG.ttsStyle === "egyptian" ? "fusha" : "egyptian";
    setTtsStyle(next);
    const v = aiMenuView(ctx.chat!.id);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery(next === "egyptian" ? "🗣️ النطق الآن: مصري" : "🗣️ النطق الآن: فصحى واضحة");
  });

  bot.callbackQuery("act:edge_voice", async (ctx) => {
    const cur = CFG.edgeVoice;
    const next =
      cur === "ar-EG-SalmaNeural"
        ? "ar-EG-ShakirNeural"
        : cur === "ar-EG-ShakirNeural"
          ? "ar-SY-LaithNeural"
          : "ar-EG-SalmaNeural";
    setEdgeVoice(next);
    const v = aiMenuView(ctx.chat!.id);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    const label = next === "ar-EG-SalmaNeural" ? "سلمى (مصرية ناعمة)" : next === "ar-EG-ShakirNeural" ? "شاكر (مصري)" : "ليث (فصحى هادئة)";
    await ctx.answerCallbackQuery(`🎙️ تم اختيار صوت: ${label}`);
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
