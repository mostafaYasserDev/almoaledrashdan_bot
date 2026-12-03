import { InlineKeyboard, type Bot, type Context } from "grammy";
import { CFG } from "../config";
import { esc, truncate } from "../format";
import { parseSchedule } from "../reminders";
import * as state from "../state";
import { isChatAdmin } from "./groups";

type PendingInput =
  | { kind: "channel_post"; chatId: string }
  | { kind: "channel_sched_time"; chatId: string }
  | { kind: "channel_sched_body"; chatId: string; due: number; repeatSpec: string | null }
  | { kind: "rules"; chatId: string }
  | { kind: "welcome"; chatId: string }
  | { kind: "filter"; chatId: string }
  | { kind: "blacklist"; chatId: string };

const pendingInputs = new Map<number, PendingInput>(); // adminUserId -> pending input

export async function getAdminManagedChats(bot: Bot, userId: number): Promise<state.ManagedChatRow[]> {
  const all = state.listManagedChats(true);
  if (CFG.allowed.includes(userId)) return all;
  const allowed: state.ManagedChatRow[] = [];
  for (const c of all) {
    if (await isChatAdmin(bot, c.chat_id, userId)) {
      allowed.push(c);
    }
  }
  return allowed;
}

async function buildManagedListView(bot: Bot, userId: number) {
  const chats = await getAdminManagedChats(bot, userId);
  const kb = new InlineKeyboard();
  for (const c of chats) {
    const icon = c.type === "channel" ? "📢" : "👥";
    const cb = c.type === "channel" ? `cpanel:${c.chat_id}` : `gpanel:${c.chat_id}`;
    kb.text(`${icon} ${truncate(c.title, 28)}`, cb).row();
  }
  if (CFG.allowed.includes(userId)) {
    kb.text("🔙 رجوع", "menu:main");
  } else {
    kb.text("✖️ إغلاق", "menu:close");
  }
  const text = chats.length
    ? "<b>🛡️ الجروبات والقنوات المُدارة</b>\nاختار الجروب أو القناة لضبط إعداداتها:"
    : "<b>🛡️ الجروبات والقنوات</b>\nمفيش جروبات أو قنوات مضاف ليها البوت كمشرف حالياً.\nأضفني كمشرف في جروبك أو قناتك وهتظهر هنا فوراً.";
  return { text, reply_markup: kb };
}

export function buildGroupPanel(chat: state.ManagedChatRow) {
  const s = chat.settings;
  const onOff = (v: boolean) => (v ? "✅" : "❌");
  const kb = new InlineKeyboard()
    .text(`${onOff(s.captcha)} CAPTCHA الدخول`, `gtog:${chat.chat_id}:captcha`)
    .text(`${onOff(s.antiflood)} منع الإغراق`, `gtog:${chat.chat_id}:antiflood`)
    .row()
    .text(`${onOff(s.cleanService)} حذف رسائل الدخول`, `gtog:${chat.chat_id}:cleanService`)
    .text(`${onOff(s.aiChat)} ذكاء رشدان`, `gtog:${chat.chat_id}:aiChat`)
    .row()
    .text("🔒 الأقفال", `glocks:${chat.chat_id}`)
    .text(`⚠️ التحذيرات: ${s.maxWarns}`, `gwarns:${chat.chat_id}`)
    .row()
    .text("📜 القوانين", `grules:${chat.chat_id}`)
    .text("👋 الترحيب", `gwelcome:${chat.chat_id}`)
    .row()
    .text("⚡ الفلاتر التلقائية", `gfilters:${chat.chat_id}`)
    .text("🚫 كلمات محظورة", `gblack:${chat.chat_id}`)
    .row()
    .text("🔙 رجوع", "menu:groups");

  return {
    text: `<b>👥 إدارة الجروب: ${esc(chat.title)}</b>\nاضغط على أي خيار لتفعيله أو تعديله:`,
    reply_markup: kb,
  };
}

function buildLocksPanel(chat: state.ManagedChatRow) {
  const s = chat.settings;
  const lock = (v: boolean) => (v ? "🔒 مقفول" : "🔓 مفتوح");
  const kb = new InlineKeyboard()
    .text(`الروابط: ${lock(s.lockLinks)}`, `gtog:${chat.chat_id}:lockLinks`)
    .row()
    .text(`المعرفات @: ${lock(s.lockUsernames)}`, `gtog:${chat.chat_id}:lockUsernames`)
    .row()
    .text(`التوجيه: ${lock(s.lockForwards)}`, `gtog:${chat.chat_id}:lockForwards`)
    .row()
    .text(`الوسائط: ${lock(s.lockMedia)}`, `gtog:${chat.chat_id}:lockMedia`)
    .row()
    .text("🔙 رجوع للجروب", `gpanel:${chat.chat_id}`);

  return {
    text: `<b>🔒 أقفال جروب: ${esc(chat.title)}</b>\nالرسائل المخالفة للأقفال بتتحذف تلقائياً (عدا المشرفين):`,
    reply_markup: kb,
  };
}

function buildRulesPanel(chat: state.ManagedChatRow) {
  const kb = new InlineKeyboard().text("✏️ تعديل القوانين", `gsetrules:${chat.chat_id}`);
  if (chat.settings.rulesText) kb.text("🗑️ مسح", `gclrrules:${chat.chat_id}`);
  kb.row().text("🔙 رجوع للجروب", `gpanel:${chat.chat_id}`);
  return {
    text: `<b>📜 قوانين جروب: ${esc(chat.title)}</b>\n\n${chat.settings.rulesText ? esc(chat.settings.rulesText) : "<i>لم يتم تحديد قوانين بعد.</i>"}`,
    reply_markup: kb,
  };
}

function buildWelcomePanel(chat: state.ManagedChatRow) {
  const kb = new InlineKeyboard().text("✏️ تعديل الترحيب", `gsetwel:${chat.chat_id}`);
  if (chat.settings.welcomeText) kb.text("🗑️ مسح", `gclrwel:${chat.chat_id}`);
  kb.row().text("🔙 رجوع للجروب", `gpanel:${chat.chat_id}`);
  return {
    text: `<b>👋 رسالة الترحيب لجروب: ${esc(chat.title)}</b>\n\n${chat.settings.welcomeText ? esc(chat.settings.welcomeText) : "<i>لا توجد رسالة ترحيب مخصصة.</i>"}\n\n<i>المتغيرات المتاحة: {name} • {mention} • {group}</i>`,
    reply_markup: kb,
  };
}

function buildFiltersPanel(chat: state.ManagedChatRow) {
  const list = state.listGroupFilters(chat.chat_id);
  const kb = new InlineKeyboard().text("➕ إضافة فلتر جديد", `gaddflt:${chat.chat_id}`).row();
  const lines = [`<b>⚡ الفلاتر التلقائية لجروب: ${esc(chat.title)}</b>`];
  if (!list.length) {
    lines.push("\nلا توجد فلاتر محفوظة.");
  } else {
    for (const f of list.slice(0, 10)) {
      lines.push(`• <code>${esc(f.keyword)}</code> ← ${esc(truncate(f.reply, 40))}`);
      kb.text(`🗑️ حذف "${truncate(f.keyword, 18)}"`, `gdelflt:${chat.chat_id}:${f.keyword}`).row();
    }
  }
  kb.text("🔙 رجوع للجروب", `gpanel:${chat.chat_id}`);
  return { text: lines.join("\n"), reply_markup: kb };
}

function buildBlacklistPanel(chat: state.ManagedChatRow) {
  const list = chat.settings.blacklist;
  const kb = new InlineKeyboard().text("➕ إضافة كلمة محظورة", `gaddblk:${chat.chat_id}`).row();
  const lines = [`<b>🚫 الكلمات المحظورة لجروب: ${esc(chat.title)}</b>`];
  if (!list.length) {
    lines.push("\nالقائمة فارغة.");
  } else {
    list.slice(0, 12).forEach((w, idx) => {
      lines.push(`• <code>${esc(w)}</code>`);
      kb.text(`🗑️ ${truncate(w, 16)}`, `gdelblk:${chat.chat_id}:${idx}`);
      if (idx % 2 === 1) kb.row();
    });
    if (list.length % 2 === 1) kb.row();
  }
  kb.text("🔙 رجوع للجروب", `gpanel:${chat.chat_id}`);
  return { text: lines.join("\n"), reply_markup: kb };
}

function buildChannelPanel(chat: state.ManagedChatRow) {
  const posts = state.listScheduledPosts(chat.chat_id);
  const kb = new InlineKeyboard()
    .text("✍️ نشر منشور الآن", `chpost:${chat.chat_id}`)
    .text("⏰ جدولة منشور جديد", `chnewsched:${chat.chat_id}`)
    .row()
    .text(`📋 المنشورات المجدولة (${posts.length})`, `chsched:${chat.chat_id}`)
    .row()
    .text("🔙 رجوع", "menu:groups");

  return {
    text: `<b>📢 إدارة القناة: ${esc(chat.title)}</b>\nاختار ما تريد فعله:`,
    reply_markup: kb,
  };
}

function buildChannelSchedPresets(chat: state.ManagedChatRow) {
  const kb = new InlineKeyboard()
    .text("بعد 10 دقائق", `chtime:${chat.chat_id}:10m`)
    .text("بعد ساعة", `chtime:${chat.chat_id}:1h`)
    .row()
    .text("يومياً 09:00 ص", `chtime:${chat.chat_id}:daily@09:00`)
    .text("كل 6 ساعات", `chtime:${chat.chat_id}:every@6h`)
    .row()
    .text("⏱️ وقت مخصص", `chtime:${chat.chat_id}:custom`)
    .text("🔙 رجوع", `cpanel:${chat.chat_id}`);
  return {
    text: `<b>⏰ جدولة منشور لقناة: ${esc(chat.title)}</b>\nاختار توقيت النشر:`,
    reply_markup: kb,
  };
}

function buildChannelSchedView(chat: state.ManagedChatRow) {
  const posts = state.listScheduledPosts(chat.chat_id);
  const kb = new InlineKeyboard();
  const lines = [`<b>📋 المنشورات المجدولة لقناة ${esc(chat.title)}</b>`];
  if (!posts.length) {
    lines.push("\nمفيش منشورات مجدولة حالياً.");
  } else {
    for (const p of posts) {
      const rep = p.repeat_spec ? ` [${p.repeat_spec}]` : "";
      lines.push(`#${p.id} — ${esc(new Date(p.due).toLocaleString("ar-EG"))}${esc(rep)} — ${esc(truncate(p.text, 50))}`);
      kb.text(`🗑️ حذف #${p.id}`, `chdel:${chat.chat_id}:${p.id}`).row();
    }
  }
  kb.text("🔙 رجوع للقناة", `cpanel:${chat.chat_id}`);
  return { text: lines.join("\n"), reply_markup: kb };
}

export async function tryHandleChannelPostInput(bot: Bot, ctx: Context): Promise<boolean> {
  const uid = ctx.from?.id;
  const msg = ctx.message;
  if (!uid || !msg || ctx.chat?.type !== "private") return false;
  const pending = pendingInputs.get(uid);
  if (!pending) return false;

  const text = msg.text?.trim() ?? msg.caption?.trim() ?? "";
  if (text === "إلغاء" || text === "/cancel") {
    pendingInputs.delete(uid);
    await ctx.reply("تم الإلغاء.");
    return true;
  }

  if (!(await isChatAdmin(bot, pending.chatId, uid))) {
    pendingInputs.delete(uid);
    await ctx.reply("⚠️ مفيش صلاحية لإدارة الشات ده.");
    return true;
  }

  if (pending.kind === "rules") {
    pendingInputs.delete(uid);
    const chat = state.getManagedChat(pending.chatId);
    if (chat && text) {
      const updated = state.upsertManagedChat(chat.chat_id, chat.type, chat.title, chat.active, { rulesText: text });
      const v = buildRulesPanel(updated);
      await ctx.reply(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup });
    }
    return true;
  }

  if (pending.kind === "welcome") {
    pendingInputs.delete(uid);
    const chat = state.getManagedChat(pending.chatId);
    if (chat && text) {
      const updated = state.upsertManagedChat(chat.chat_id, chat.type, chat.title, chat.active, { welcomeText: text });
      const v = buildWelcomePanel(updated);
      await ctx.reply(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup });
    }
    return true;
  }

  if (pending.kind === "filter") {
    const parts = text.split("|").map((s) => s.trim());
    if (parts.length < 2 || !parts[0] || !parts[1]) {
      await ctx.reply("⚠️ ابعت الفلتر بالصيغة دي:\n<code>الكلمة | الرد التلقائي</code>", { parse_mode: "HTML" });
      return true;
    }
    pendingInputs.delete(uid);
    state.setGroupFilter(pending.chatId, parts[0], parts.slice(1).join(" | "));
    const chat = state.getManagedChat(pending.chatId);
    if (chat) {
      const v = buildFiltersPanel(chat);
      await ctx.reply(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup });
    }
    return true;
  }

  if (pending.kind === "blacklist") {
    pendingInputs.delete(uid);
    const chat = state.getManagedChat(pending.chatId);
    if (chat && text) {
      const words = [...new Set([...chat.settings.blacklist, text.toLowerCase()])];
      const updated = state.upsertManagedChat(chat.chat_id, chat.type, chat.title, chat.active, { blacklist: words });
      const v = buildBlacklistPanel(updated);
      await ctx.reply(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup });
    }
    return true;
  }

  if (pending.kind === "channel_sched_time") {
    const sched = parseSchedule(text);
    if (!sched) {
      await ctx.reply("⚠️ مش فاهم الوقت. أمثلة: <code>10m</code> أو <code>2h</code> أو <code>09:30</code> أو <code>daily@09:00</code>", {
        parse_mode: "HTML",
      });
      return true;
    }
    pendingInputs.set(uid, {
      kind: "channel_sched_body",
      chatId: pending.chatId,
      due: sched.due,
      repeatSpec: sched.repeatSpec,
    });
    await ctx.reply("✍️ تمام! ابعت دلوقتي نص المنشور أو الصورة اللي عايز جدولتها:");
    return true;
  }

  if (pending.kind === "channel_sched_body") {
    pendingInputs.delete(uid);
    const mediaType = msg.photo?.length ? "photo" : msg.document ? "document" : null;
    const mediaFileId = msg.photo?.length
      ? msg.photo[msg.photo.length - 1].file_id
      : msg.document?.file_id ?? null;
    if (!text && !mediaFileId) {
      await ctx.reply("⚠️ ابعت نص أو صورة للمنشور.");
      return true;
    }
    state.addScheduledPost({
      targetChatId: pending.chatId,
      createdBy: uid,
      due: pending.due,
      repeatSpec: pending.repeatSpec,
      text: text || "",
      mediaType,
      mediaFileId,
    });
    const chat = state.getManagedChat(pending.chatId);
    await ctx.reply(`✅ تم جدولة المنشور في <b>${esc(new Date(pending.due).toLocaleString("ar-EG"))}</b>`, {
      parse_mode: "HTML",
      reply_markup: chat ? buildChannelPanel(chat).reply_markup : undefined,
    });
    return true;
  }

  // channel_post (immediate)
  pendingInputs.delete(uid);
  try {
    if (msg.photo?.length) {
      await bot.api.sendPhoto(pending.chatId, msg.photo[msg.photo.length - 1].file_id, {
        caption: text || undefined,
      });
    } else if (msg.document) {
      await bot.api.sendDocument(pending.chatId, msg.document.file_id, {
        caption: text || undefined,
      });
    } else if (text) {
      await bot.api.sendMessage(pending.chatId, text);
    } else {
      return false;
    }
    await ctx.reply("✅ تم نشر المنشور في القناة بنجاح!");
  } catch (e: any) {
    await ctx.reply(`⚠️ فشل النشر في القناة: ${truncate(e?.message ?? String(e), 150)}`);
  }
  return true;
}

export function registerGroupMenu(bot: Bot) {
  const priv = bot.chatType("private");

  priv.command("manage", async (ctx) => {
    const view = await buildManagedListView(bot, ctx.from.id);
    await ctx.reply(view.text, { parse_mode: "HTML", reply_markup: view.reply_markup });
  });

  priv.command("chsched", async (ctx) => {
    const raw = (ctx.match ?? "").trim();
    const m = raw.match(/^(-?\d+)\s+(\S+)\s+([\s\S]+)$/);
    if (!m) {
      return void (await ctx.reply("استخدم زر «جدولة منشور جديد» من داخل /manage أسهل وأسرع!"));
    }
    const targetId = m[1];
    if (!(await isChatAdmin(bot, targetId, ctx.from.id))) {
      return void (await ctx.reply("⚠️ مفيش صلاحية لإدارة القناة دي."));
    }
    const sched = parseSchedule(m[2]);
    if (!sched) return void (await ctx.reply("⚠️ صيغة الوقت غير واضحة."));
    state.addScheduledPost({
      targetChatId: targetId,
      createdBy: ctx.from.id,
      due: sched.due,
      repeatSpec: sched.repeatSpec,
      text: m[3].trim(),
    });
    await ctx.reply(`✅ تم جدولة المنشور للقناة في <b>${esc(new Date(sched.due).toLocaleString("ar-EG"))}</b>`, {
      parse_mode: "HTML",
    });
  });

  priv.callbackQuery("menu:groups", async (ctx) => {
    const view = await buildManagedListView(bot, ctx.from.id);
    await ctx.editMessageText(view.text, { parse_mode: "HTML", reply_markup: view.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  priv.callbackQuery(/^gpanel:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    const chat = state.getManagedChat(chatId);
    if (!chat) return void (await ctx.answerCallbackQuery("الجروب غير موجود"));
    const v = buildGroupPanel(chat);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  priv.callbackQuery(/^glocks:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    const chat = state.getManagedChat(chatId);
    if (!chat) return void (await ctx.answerCallbackQuery("الجروب غير موجود"));
    const v = buildLocksPanel(chat);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  priv.callbackQuery(/^gtog:(-?\d+):(captcha|antiflood|cleanService|aiChat|lockLinks|lockUsernames|lockForwards|lockMedia)$/, async (ctx) => {
    const chatId = ctx.match[1];
    const field = ctx.match[2] as keyof state.GroupSettings;
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    const chat = state.getManagedChat(chatId);
    if (!chat) return void (await ctx.answerCallbackQuery("الجروب غير موجود"));
    const updated = state.upsertManagedChat(chatId, chat.type, chat.title, chat.active, {
      [field]: !chat.settings[field],
    });
    const isLock = field.startsWith("lock");
    const v = isLock ? buildLocksPanel(updated) : buildGroupPanel(updated);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery("✅ تم التحديث");
  });

  priv.callbackQuery(/^gwarns:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    const chat = state.getManagedChat(chatId);
    if (!chat) return void (await ctx.answerCallbackQuery("الجروب غير موجود"));
    const next = chat.settings.maxWarns === 3 ? 5 : chat.settings.maxWarns === 5 ? 2 : 3;
    const updated = state.upsertManagedChat(chatId, chat.type, chat.title, chat.active, { maxWarns: next });
    const v = buildGroupPanel(updated);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery(`⚠️ حد التحذيرات: ${next}`);
  });

  priv.callbackQuery(/^grules:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    const chat = state.getManagedChat(chatId);
    if (!chat) return void (await ctx.answerCallbackQuery("الجروب غير موجود"));
    const v = buildRulesPanel(chat);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  priv.callbackQuery(/^gsetrules:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    pendingInputs.set(ctx.from.id, { kind: "rules", chatId });
    await ctx.answerCallbackQuery();
    await ctx.reply("✍️ ابعت نص القوانين الجديد دلوقتي (أو اكتب إلغاء):");
  });

  priv.callbackQuery(/^gclrrules:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    const chat = state.getManagedChat(chatId);
    if (!chat) return;
    const updated = state.upsertManagedChat(chatId, chat.type, chat.title, chat.active, { rulesText: null });
    const v = buildRulesPanel(updated);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery("🗑️ تم مسح القوانين");
  });

  priv.callbackQuery(/^gwelcome:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    const chat = state.getManagedChat(chatId);
    if (!chat) return void (await ctx.answerCallbackQuery("الجروب غير موجود"));
    const v = buildWelcomePanel(chat);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  priv.callbackQuery(/^gsetwel:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    pendingInputs.set(ctx.from.id, { kind: "welcome", chatId });
    await ctx.answerCallbackQuery();
    await ctx.reply("✍️ ابعت رسالة الترحيب الجديدة (تقدر تستخدم {name} و {mention} و {group}):");
  });

  priv.callbackQuery(/^gclrwel:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    const chat = state.getManagedChat(chatId);
    if (!chat) return;
    const updated = state.upsertManagedChat(chatId, chat.type, chat.title, chat.active, { welcomeText: null });
    const v = buildWelcomePanel(updated);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery("🗑️ تم مسح الترحيب");
  });

  priv.callbackQuery(/^gfilters:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    const chat = state.getManagedChat(chatId);
    if (!chat) return void (await ctx.answerCallbackQuery("الجروب غير موجود"));
    const v = buildFiltersPanel(chat);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  priv.callbackQuery(/^gaddflt:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    pendingInputs.set(ctx.from.id, { kind: "filter", chatId });
    await ctx.answerCallbackQuery();
    await ctx.reply("✍️ ابعت الفلتر بالصيغة:\n<code>الكلمة | الرد التلقائي</code>", { parse_mode: "HTML" });
  });

  priv.callbackQuery(/^gdelflt:(-?\d+):(.+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    state.deleteGroupFilter(chatId, ctx.match[2]);
    const chat = state.getManagedChat(chatId);
    if (chat) {
      const v = buildFiltersPanel(chat);
      await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    }
    await ctx.answerCallbackQuery("🗑️ تم الحذف");
  });

  priv.callbackQuery(/^gblack:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    const chat = state.getManagedChat(chatId);
    if (!chat) return void (await ctx.answerCallbackQuery("الجروب غير موجود"));
    const v = buildBlacklistPanel(chat);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  priv.callbackQuery(/^gaddblk:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    pendingInputs.set(ctx.from.id, { kind: "blacklist", chatId });
    await ctx.answerCallbackQuery();
    await ctx.reply("✍️ ابعت الكلمة الممنوعة دلوقتي:");
  });

  priv.callbackQuery(/^gdelblk:(-?\d+):(\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    const idx = Number(ctx.match[2]);
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    const chat = state.getManagedChat(chatId);
    if (!chat) return;
    const words = chat.settings.blacklist.filter((_, i) => i !== idx);
    const updated = state.upsertManagedChat(chatId, chat.type, chat.title, chat.active, { blacklist: words });
    const v = buildBlacklistPanel(updated);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery("🗑️ تم الحذف");
  });

  priv.callbackQuery(/^cpanel:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    const chat = state.getManagedChat(chatId);
    if (!chat) return void (await ctx.answerCallbackQuery("القناة غير موجودة"));
    const v = buildChannelPanel(chat);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  priv.callbackQuery(/^chpost:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    pendingInputs.set(ctx.from.id, { kind: "channel_post", chatId });
    await ctx.answerCallbackQuery();
    await ctx.reply("✍️ ابعت نص المنشور أو الصورة أو الملف دلوقتي وهنشره في القناة فوراً.");
  });

  priv.callbackQuery(/^chnewsched:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    const chat = state.getManagedChat(chatId);
    if (!chat) return void (await ctx.answerCallbackQuery("القناة غير موجودة"));
    const v = buildChannelSchedPresets(chat);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  priv.callbackQuery(/^chtime:(-?\d+):(.+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    const spec = ctx.match[2];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    if (spec === "custom") {
      pendingInputs.set(ctx.from.id, { kind: "channel_sched_time", chatId });
      await ctx.answerCallbackQuery();
      await ctx.reply("⏱️ اكتب التوقيت المطلوب (مثال: <code>30m</code> أو <code>21:00</code> أو <code>daily@09:00</code>):", {
        parse_mode: "HTML",
      });
      return;
    }
    const sched = parseSchedule(spec);
    if (!sched) return void (await ctx.answerCallbackQuery("⚠️ وقت غير صالح"));
    pendingInputs.set(ctx.from.id, {
      kind: "channel_sched_body",
      chatId,
      due: sched.due,
      repeatSpec: sched.repeatSpec,
    });
    await ctx.answerCallbackQuery();
    await ctx.reply("✍️ تمام! ابعت دلوقتي نص المنشور أو الصورة اللي عايز جدولتها:");
  });

  priv.callbackQuery(/^chsched:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    const chat = state.getManagedChat(chatId);
    if (!chat) return void (await ctx.answerCallbackQuery("القناة غير موجودة"));
    const v = buildChannelSchedView(chat);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  priv.callbackQuery(/^chdel:(-?\d+):(\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    const postId = Number(ctx.match[2]);
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    state.deleteScheduledPost(postId, chatId);
    const chat = state.getManagedChat(chatId);
    if (chat) {
      const v = buildChannelSchedView(chat);
      await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    }
    await ctx.answerCallbackQuery("🗑️ تم الحذف");
  });
}
