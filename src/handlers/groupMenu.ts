import { InlineKeyboard, type Bot, type Context } from "grammy";
import { CFG } from "../config";
import { esc, truncate } from "../format";
import { parseSchedule } from "../reminders";
import * as state from "../state";
import { isChatAdmin } from "./groups";

const pendingChannelPost = new Map<number, string>(); // adminUserId -> targetChannelId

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

function buildGroupPanel(chat: state.ManagedChatRow) {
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
    .text(`⚠️ حد التحذيرات: ${s.maxWarns}`, `gwarns:${chat.chat_id}`)
    .row()
    .text("🔙 رجوع", "menu:groups");

  return {
    text: `<b>👥 إدارة الجروب: ${esc(chat.title)}</b>\nاضغط على أي خيار لتفعيله أو تعطيله:`,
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

function buildChannelPanel(chat: state.ManagedChatRow) {
  const posts = state.listScheduledPosts(chat.chat_id);
  const kb = new InlineKeyboard()
    .text("✍️ نشر منشور الآن", `chpost:${chat.chat_id}`)
    .text(`⏰ المجدولة (${posts.length})`, `chsched:${chat.chat_id}`)
    .row()
    .text("🔙 رجوع", "menu:groups");

  return {
    text: `<b>📢 إدارة القناة: ${esc(chat.title)}</b>\n\nلجدولة منشور:\n<code>/chsched ${chat.chat_id} 10m نص المنشور</code>\n(أو <code>daily@09:00</code>)`,
    reply_markup: kb,
  };
}

function buildChannelSchedView(chat: state.ManagedChatRow) {
  const posts = state.listScheduledPosts(chat.chat_id);
  const kb = new InlineKeyboard();
  const lines = [`<b>⏰ المنشورات المجدولة لقناة ${esc(chat.title)}</b>`];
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
  const targetChannelId = pendingChannelPost.get(uid);
  if (!targetChannelId) return false;
  pendingChannelPost.delete(uid);

  if (!(await isChatAdmin(bot, targetChannelId, uid))) {
    await ctx.reply("⚠️ مفيش صلاحية للنشر في القناة دي.");
    return true;
  }

  const text = msg.text?.trim() ?? msg.caption?.trim() ?? "";
  try {
    if (msg.photo?.length) {
      await bot.api.sendPhoto(targetChannelId, msg.photo[msg.photo.length - 1].file_id, {
        caption: text || undefined,
      });
    } else if (msg.document) {
      await bot.api.sendDocument(targetChannelId, msg.document.file_id, {
        caption: text || undefined,
      });
    } else if (text) {
      await bot.api.sendMessage(targetChannelId, text);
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
      return void (await ctx.reply("الصيغة: <code>/chsched -100123456 10m نص المنشور</code>", { parse_mode: "HTML" }));
    }
    const targetId = m[1];
    if (!(await isChatAdmin(bot, targetId, ctx.from.id))) {
      return void (await ctx.reply("⚠️ مفيش صلاحية لإدارة القناة دي."));
    }
    const sched = parseSchedule(m[2]);
    if (!sched) return void (await ctx.reply("⚠️ صيغة الوقت غير واضحة. مثال: <code>10m</code> أو <code>daily@09:00</code>", { parse_mode: "HTML" }));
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
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) {
      return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    }
    const chat = state.getManagedChat(chatId);
    if (!chat) return void (await ctx.answerCallbackQuery("الجروب غير موجود"));
    const v = buildGroupPanel(chat);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  priv.callbackQuery(/^glocks:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) {
      return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    }
    const chat = state.getManagedChat(chatId);
    if (!chat) return void (await ctx.answerCallbackQuery("الجروب غير موجود"));
    const v = buildLocksPanel(chat);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  priv.callbackQuery(/^gtog:(-?\d+):(captcha|antiflood|cleanService|aiChat|lockLinks|lockUsernames|lockForwards|lockMedia)$/, async (ctx) => {
    const chatId = ctx.match[1];
    const field = ctx.match[2] as keyof state.GroupSettings;
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) {
      return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    }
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
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) {
      return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    }
    const chat = state.getManagedChat(chatId);
    if (!chat) return void (await ctx.answerCallbackQuery("الجروب غير موجود"));
    const next = chat.settings.maxWarns === 3 ? 5 : chat.settings.maxWarns === 5 ? 2 : 3;
    const updated = state.upsertManagedChat(chatId, chat.type, chat.title, chat.active, { maxWarns: next });
    const v = buildGroupPanel(updated);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery(`⚠️ حد التحذيرات: ${next}`);
  });

  priv.callbackQuery(/^cpanel:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) {
      return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    }
    const chat = state.getManagedChat(chatId);
    if (!chat) return void (await ctx.answerCallbackQuery("القناة غير موجودة"));
    const v = buildChannelPanel(chat);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  priv.callbackQuery(/^chpost:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) {
      return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    }
    pendingChannelPost.set(ctx.from.id, chatId);
    await ctx.answerCallbackQuery();
    await ctx.reply("✍️ ابعت نص المنشور أو الصورة أو الملف دلوقتي وهنشره في القناة فوراً.");
  });

  priv.callbackQuery(/^chsched:(-?\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) {
      return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    }
    const chat = state.getManagedChat(chatId);
    if (!chat) return void (await ctx.answerCallbackQuery("القناة غير موجودة"));
    const v = buildChannelSchedView(chat);
    await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  priv.callbackQuery(/^chdel:(-?\d+):(\d+)$/, async (ctx) => {
    const chatId = ctx.match[1];
    const postId = Number(ctx.match[2]);
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) {
      return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    }
    state.deleteScheduledPost(postId, chatId);
    const chat = state.getManagedChat(chatId);
    if (chat) {
      const v = buildChannelSchedView(chat);
      await ctx.editMessageText(v.text, { parse_mode: "HTML", reply_markup: v.reply_markup }).catch(() => {});
    }
    await ctx.answerCallbackQuery("🗑️ تم الحذف");
  });
}
