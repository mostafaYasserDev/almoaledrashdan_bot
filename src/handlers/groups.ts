import { InlineKeyboard, type Bot, type Context } from "grammy";
import { CFG, getBotName } from "../config";
import { esc, truncate } from "../format";
import { parseWhen } from "../reminders";
import * as state from "../state";

const GROQ_CHAT_MODELS = ["openai/gpt-oss-20b", "qwen/qwen3.8-27b", "openai/gpt-oss-120b"] as const;

const floodBuckets = new Map<string, number[]>(); // `${chatId}:${userId}` -> timestamps
const pendingCaptchas = new Map<string, ReturnType<typeof setTimeout>>(); // `${chatId}:${userId}` -> timer
const recentGroupMsgs = new Map<string, { name: string; text: string }[]>(); // chatId -> last 40 msgs
const linkedChatCache = new Map<string, number | null>(); // chatId -> linked_chat_id

export const GROUP_ANON_BOT_ID = 1087968824;
export const CHANNEL_BOT_ID = 136817688;

export async function isChatAdmin(bot: Bot, chatId: string | number, userId: number): Promise<boolean> {
  if (CFG.allowed.includes(userId) || userId === GROUP_ANON_BOT_ID) return true;
  try {
    const m = await bot.api.getChatMember(chatId, userId);
    return m.status === "creator" || m.status === "administrator";
  } catch {
    return false;
  }
}

export async function isContextAdmin(
  bot: Bot,
  chatId: number,
  fromId?: number,
  senderChatId?: number
): Promise<boolean> {
  if (fromId === GROUP_ANON_BOT_ID) return true;
  if (senderChatId && senderChatId === chatId) return true;
  if (senderChatId) {
    const key = String(chatId);
    let linkedId = linkedChatCache.get(key);
    if (linkedId === undefined) {
      let resolved: number | null = null;
      try {
        const info: any = await bot.api.getChat(chatId);
        resolved = typeof info?.linked_chat_id === "number" ? info.linked_chat_id : null;
      } catch {}
      linkedId = resolved;
      linkedChatCache.set(key, resolved);
    }
    if (linkedId && linkedId === senderChatId) return true;
  }
  if (!fromId) return false;
  return isChatAdmin(bot, chatId, fromId);
}

export function checkGroupFlood(chatId: string | number, userId: number, now = Date.now()): boolean {
  const key = `${chatId}:${userId}`;
  const recent = (floodBuckets.get(key) ?? []).filter((t) => now - t < 5_000);
  recent.push(now);
  floodBuckets.set(key, recent);
  return recent.length > 6;
}

export function checkLocks(
  msg: {
    text?: string;
    caption?: string;
    forward_origin?: any;
    photo?: any;
    video?: any;
    document?: any;
    sticker?: any;
    animation?: any;
    entities?: { type: string }[];
    caption_entities?: { type: string }[];
  },
  s: state.GroupSettings
): string | null {
  const content = (msg.text || msg.caption || "").toLowerCase();
  const entities = [...(msg.entities ?? []), ...(msg.caption_entities ?? [])];

  if (s.lockForwards && msg.forward_origin) return "التوجيه مقفول";
  if (s.lockMedia && (msg.photo || msg.video || msg.document || msg.sticker || msg.animation)) {
    return "الوسائط مقفولة";
  }
  if (
    s.lockLinks &&
    (entities.some((e) => e.type === "url" || e.type === "text_link") ||
      /(https?:\/\/|t\.me\/|www\.)/i.test(content))
  ) {
    return "الروابط مقفولة";
  }
  if (s.lockUsernames && (entities.some((e) => e.type === "mention") || /@[a-zA-Z0-9_]{3,}/.test(content))) {
    return "المعرفات مقفولة";
  }
  if (s.blacklist.length && content) {
    const hit = s.blacklist.find((w) => w && content.includes(w.toLowerCase()));
    if (hit) return `كلمة محظورة`;
  }
  return null;
}

export function formatWelcome(template: string, user: { first_name: string; id: number }, groupTitle: string): string {
  const mention = `<a href="tg://user?id=${user.id}">${esc(user.first_name)}</a>`;
  return template
    .replace(/\{name\}/gi, esc(user.first_name))
    .replace(/\{mention\}/gi, mention)
    .replace(/\{group\}/gi, esc(groupTitle));
}

async function askGroupAI(groupTitle: string, prompt: string, contextLines: string[] = []): Promise<string | null> {
  if (!CFG.groqKey) return null;
  for (const model of GROQ_CHAT_MODELS) {
    try {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${CFG.groqKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          temperature: 0.65,
          max_tokens: 400,
          messages: [
            {
              role: "system",
              content: `أنت «${getBotName()}»، مساعد ذكي داخل جروب تليجرام "${groupTitle}". أسلوبك: ${CFG.persona}. لا تذكر أي معلومات عن جهاز صاحب البوت أو ملفاته. أجب باختصار ووضوح.`,
            },
            ...(contextLines.length
              ? [{ role: "user" as const, content: `سياق من الجروب:\n${contextLines.join("\n")}` }]
              : []),
            { role: "user", content: prompt },
          ],
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) continue;
      const j: any = await res.json();
      const out = String(j?.choices?.[0]?.message?.content ?? "").trim();
      if (out) return out;
    } catch {}
  }
  return null;
}

function recordGroupMsg(chatId: number, name: string, text: string) {
  if (!text) return;
  const k = String(chatId);
  const arr = recentGroupMsgs.get(k) ?? [];
  arr.push({ name, text: truncate(text, 200) });
  if (arr.length > 40) arr.shift();
  recentGroupMsgs.set(k, arr);
}

export function registerGroups(bot: Bot) {
  // Track when bot is added, promoted, demoted, or kicked
  bot.on("my_chat_member", async (ctx) => {
    const mc = ctx.myChatMember;
    const chat = mc.chat;
    if (chat.type === "private") return;
    const status = mc.new_chat_member.status;
    const active = status === "member" || status === "administrator" || status === "creator" ? 1 : 0;
    const title = ("title" in chat ? chat.title : "") || String(chat.id);
    state.upsertManagedChat(chat.id, chat.type, title, active);

    if (active && mc.old_chat_member.status === "left") {
      if (chat.type === "group" || chat.type === "supergroup") {
        await ctx.api
          .sendMessage(
            chat.id,
            `أهلاً بأهل <b>${esc(title)}</b>! 👋\nأنا <b>${esc(getBotName())}</b>، جاهز لإدارة الجروب وحمايته.\nارفعوني <b>مشرف</b> عشان أقدر أطبق الأقفال ومنع السبام، وللمشرفين: اكتبوا /manage في الخاص معايا لضبط الإعدادات بسهولة.`,
            { parse_mode: "HTML" }
          )
          .catch(() => {});
      }
    }
  });

  // Track user joins (CAPTCHA + Welcome)
  bot.on("chat_member", async (ctx) => {
    const cm = ctx.chatMember;
    const chat = cm.chat;
    if (chat.type !== "group" && chat.type !== "supergroup") return;
    const oldSt = cm.old_chat_member.status;
    const newSt = cm.new_chat_member.status;
    const joined = (oldSt === "left" || oldSt === "kicked") && (newSt === "member" || newSt === "restricted");
    if (!joined || cm.new_chat_member.user.is_bot) return;

    const managed = state.getManagedChat(chat.id);
    const settings = managed?.settings ?? state.DEFAULT_GROUP_SETTINGS;
    const user = cm.new_chat_member.user;
    const title = ("title" in chat ? chat.title : "") || String(chat.id);

    if (settings.captcha) {
      try {
        await ctx.api.restrictChatMember(chat.id, user.id, { can_send_messages: false });
        const kb = new InlineKeyboard().text("✅ أنا إنسان (تحقق)", `gcap:${chat.id}:${user.id}`);
        const sent = await ctx.api.sendMessage(
          chat.id,
          `أهلاً بك يا <a href="tg://user?id=${user.id}">${esc(user.first_name)}</a>! اضغط الزر خلال دقيقتين لفتح الكتابة في الجروب:`,
          { parse_mode: "HTML", reply_markup: kb }
        );
        const key = `${chat.id}:${user.id}`;
        const timer = setTimeout(async () => {
          pendingCaptchas.delete(key);
          await ctx.api.banChatMember(chat.id, user.id).catch(() => {});
          await ctx.api.unbanChatMember(chat.id, user.id).catch(() => {});
          await ctx.api.deleteMessage(chat.id, sent.message_id).catch(() => {});
        }, 120_000);
        pendingCaptchas.set(key, timer);
      } catch {}
      return;
    }

    if (settings.welcomeText) {
      const msg = formatWelcome(settings.welcomeText, user, title);
      await ctx.api.sendMessage(chat.id, msg, { parse_mode: "HTML" }).catch(() => {});
    }
  });

  bot.callbackQuery(/^gcap:(-?\d+):(\d+)$/, async (ctx) => {
    const chatId = Number(ctx.match[1]);
    const targetUid = Number(ctx.match[2]);
    if (ctx.from.id !== targetUid) {
      return void (await ctx.answerCallbackQuery("⚠️ الزر ده خاص بالعضو الجديد فقط."));
    }
    const key = `${chatId}:${targetUid}`;
    const timer = pendingCaptchas.get(key);
    if (timer) clearTimeout(timer);
    pendingCaptchas.delete(key);
    await ctx.api
      .restrictChatMember(chatId, targetUid, {
        can_send_messages: true,
        can_send_audios: true,
        can_send_documents: true,
        can_send_photos: true,
        can_send_videos: true,
        can_send_other_messages: true,
        can_add_web_page_previews: true,
      })
      .catch(() => {});
    await ctx.answerCallbackQuery("✅ تم التحقق! أهلاً بك.");
    await ctx.deleteMessage().catch(() => {});

    const managed = state.getManagedChat(chatId);
    if (managed?.settings.welcomeText) {
      await ctx.api
        .sendMessage(chatId, formatWelcome(managed.settings.welcomeText, ctx.from, managed.title), {
          parse_mode: "HTML",
        })
        .catch(() => {});
    }
  });

  const grp = bot.chatType(["group", "supergroup"]);

  async function requireAdmin(ctx: Context): Promise<boolean> {
    if (!ctx.chat) return false;
    const ok = await isContextAdmin(bot, ctx.chat.id, ctx.from?.id, ctx.senderChat?.id);
    if (!ok) await ctx.reply("⚠️ الأمر ده للمشرفين فقط.");
    return ok;
  }

  grp.command("manage", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    const title = ("title" in ctx.chat ? ctx.chat.title : "") || String(ctx.chat.id);
    state.upsertManagedChat(ctx.chat.id, ctx.chat.type, title, 1);
    const botUser = ctx.me?.username;
    if (!botUser) return void (await ctx.reply("افتح الخاص معايا واكتب /manage لضبط إعدادات الجروب."));
    const kb = new InlineKeyboard().url(
      "⚙️ فتح لوحة إدارة الجروب في الخاص",
      `https://t.me/${botUser}?start=manage_${ctx.chat.id}`
    );
    await ctx.reply("اضغط الزر ده لضبط إعدادات الجروب في الخاص:", { reply_markup: kb });
  });

  async function sendModPanel(ctx: Context) {
    if (!(await requireAdmin(ctx))) return;
    const replyMsg = ctx.message?.reply_to_message;
    const target = replyMsg?.from;
    if (!target || !replyMsg) {
      return void (await ctx.reply("اعمل Reply على رسالة العضو واكتب <code>/mod</code> أو <code>إشراف</code>.", {
        parse_mode: "HTML",
      }));
    }
    const chatId = ctx.chat!.id;
    const msgId = replyMsg.message_id;
    const kb = new InlineKeyboard()
      .text("⚠️ تحذير", `gmod:warn:${chatId}:${target.id}:${msgId}`)
      .text("🔇 كتم ساعة", `gmod:mute:${chatId}:${target.id}:${msgId}`)
      .row()
      .text("🔊 فك كتم", `gmod:unmute:${chatId}:${target.id}:${msgId}`)
      .text("👢 طرد", `gmod:kick:${chatId}:${target.id}:${msgId}`)
      .row()
      .text("🚫 حظر", `gmod:ban:${chatId}:${target.id}:${msgId}`)
      .text("🧹 حذف من هنا", `gmod:purge:${chatId}:${target.id}:${msgId}`)
      .row()
      .text("✖️ إغلاق", `gmod:close:${chatId}:0:0`);
    await ctx.reply(`🛡️ <b>إجراء إشرافي على ${esc(target.first_name)}:</b>`, {
      parse_mode: "HTML",
      reply_markup: kb,
    });
  }

  grp.command("mod", sendModPanel);

  bot.callbackQuery(/^gmod:(warn|mute|unmute|kick|ban|purge|close):(-?\d+):(\d+):(\d+)$/, async (ctx) => {
    const [, act, cidStr, uidStr, midStr] = ctx.match;
    const chatId = Number(cidStr);
    const targetId = Number(uidStr);
    const msgId = Number(midStr);
    if (!(await isChatAdmin(bot, chatId, ctx.from.id))) {
      return void (await ctx.answerCallbackQuery("⚠️ للمشرفين فقط"));
    }
    if (act === "close") {
      await ctx.answerCallbackQuery();
      await ctx.deleteMessage().catch(() => {});
      return;
    }
    try {
      if (act === "warn") {
        const max = state.getManagedChat(chatId)?.settings.maxWarns ?? 3;
        const count = state.addWarn(chatId, targetId);
        if (count >= max) {
          state.resetWarns(chatId, targetId);
          await ctx.api.restrictChatMember(chatId, targetId, { can_send_messages: false }, { until_date: Math.floor(Date.now() / 1000) + 3600 });
          await ctx.editMessageText(`⛔ وصل لـ ${count}/${max} تحذيرات — تم كتمه ساعة.`);
        } else {
          await ctx.editMessageText(`⚠️ تم توجيه تحذير (${count}/${max}).`);
        }
      } else if (act === "mute") {
        await ctx.api.restrictChatMember(chatId, targetId, { can_send_messages: false }, { until_date: Math.floor(Date.now() / 1000) + 3600 });
        await ctx.editMessageText("🔇 تم كتم العضو لمدة ساعة.");
      } else if (act === "unmute") {
        await ctx.api.restrictChatMember(chatId, targetId, {
          can_send_messages: true,
          can_send_audios: true,
          can_send_documents: true,
          can_send_photos: true,
          can_send_videos: true,
          can_send_other_messages: true,
        });
        await ctx.editMessageText("🔊 تم فك الكتم عن العضو.");
      } else if (act === "kick") {
        await ctx.api.banChatMember(chatId, targetId);
        await ctx.api.unbanChatMember(chatId, targetId);
        await ctx.editMessageText("👢 تم طرد العضو من الجروب.");
      } else if (act === "ban") {
        await ctx.api.banChatMember(chatId, targetId);
        await ctx.editMessageText("🚫 تم حظر العضو من الجروب.");
      } else if (act === "purge") {
        const panelMsgId = ctx.callbackQuery.message?.message_id ?? msgId;
        const ids: number[] = [];
        for (let id = msgId; id <= panelMsgId && ids.length < 100; id++) ids.push(id);
        await ctx.api.deleteMessages(chatId, ids).catch(() => {});
      }
      await ctx.answerCallbackQuery("✅ تم التنفيذ");
    } catch {
      await ctx.answerCallbackQuery("⚠️ تأكد من صلاحيات البوت كمشرف");
    }
  });

  grp.command("ban", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    const target = ctx.message?.reply_to_message?.from;
    if (!target) return void (await ctx.reply("اعمل Reply على رسالة العضو اللي عايز تحظره."));
    try {
      await ctx.api.banChatMember(ctx.chat.id, target.id);
      await ctx.reply(`🚫 تم حظر <b>${esc(target.first_name)}</b>.`, { parse_mode: "HTML" });
    } catch {
      await ctx.reply("⚠️ مقدرتش أحظره (تأكد من صلاحياتي كمشرف).");
    }
  });

  grp.command("kick", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    const target = ctx.message?.reply_to_message?.from;
    if (!target) return void (await ctx.reply("اعمل Reply على رسالة العضو."));
    try {
      await ctx.api.banChatMember(ctx.chat.id, target.id);
      await ctx.api.unbanChatMember(ctx.chat.id, target.id);
      await ctx.reply(`👢 تم طرد <b>${esc(target.first_name)}</b>.`, { parse_mode: "HTML" });
    } catch {
      await ctx.reply("⚠️ مقدرتش أطرده (تأكد من صلاحياتي كمشرف).");
    }
  });

  grp.command("mute", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    const target = ctx.message?.reply_to_message?.from;
    if (!target) return void (await ctx.reply("اعمل Reply على رسالة العضو. مثال: <code>/mute 1h</code>", { parse_mode: "HTML" }));
    const durSpec = (ctx.match ?? "").trim() || "1h";
    const untilMs = parseWhen(durSpec) ?? Date.now() + 3_600_000;
    try {
      await ctx.api.restrictChatMember(
        ctx.chat.id,
        target.id,
        { can_send_messages: false },
        { until_date: Math.floor(untilMs / 1000) }
      );
      await ctx.reply(`🔇 تم كتم <b>${esc(target.first_name)}</b> (${esc(durSpec)}).`, { parse_mode: "HTML" });
    } catch {
      await ctx.reply("⚠️ مقدرتش أكتمه.");
    }
  });

  grp.command("unmute", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    const target = ctx.message?.reply_to_message?.from;
    if (!target) return void (await ctx.reply("اعمل Reply على رسالة العضو."));
    try {
      await ctx.api.restrictChatMember(ctx.chat.id, target.id, {
        can_send_messages: true,
        can_send_audios: true,
        can_send_documents: true,
        can_send_photos: true,
        can_send_videos: true,
        can_send_other_messages: true,
      });
      await ctx.reply(`🔊 تم فك الكتم عن <b>${esc(target.first_name)}</b>.`, { parse_mode: "HTML" });
    } catch {
      await ctx.reply("⚠️ تعذر فك الكتم.");
    }
  });

  grp.command("warn", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    const target = ctx.message?.reply_to_message?.from;
    if (!target) return void (await ctx.reply("اعمل Reply على رسالة العضو لتحذيره."));
    const managed = state.getManagedChat(ctx.chat.id);
    const max = managed?.settings.maxWarns ?? 3;
    const count = state.addWarn(ctx.chat.id, target.id);
    if (count >= max) {
      state.resetWarns(ctx.chat.id, target.id);
      await ctx.api
        .restrictChatMember(ctx.chat.id, target.id, { can_send_messages: false }, { until_date: Math.floor(Date.now() / 1000) + 3600 })
        .catch(() => {});
      await ctx.reply(`⛔ وصل <b>${esc(target.first_name)}</b> لـ ${count}/${max} تحذيرات — تم كتمه ساعة تلقائياً.`, {
        parse_mode: "HTML",
      });
    } else {
      await ctx.reply(`⚠️ تحذير لـ <b>${esc(target.first_name)}</b> (${count}/${max}).`, { parse_mode: "HTML" });
    }
  });

  grp.command("unwarn", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    const target = ctx.message?.reply_to_message?.from;
    if (!target) return void (await ctx.reply("اعمل Reply على رسالة العضو."));
    state.resetWarns(ctx.chat.id, target.id);
    await ctx.reply(`✅ تم تصفير تحذيرات <b>${esc(target.first_name)}</b>.`, { parse_mode: "HTML" });
  });

  grp.command("purge", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    const startId = ctx.message?.reply_to_message?.message_id;
    const endId = ctx.message?.message_id;
    if (!startId || !endId) return void (await ctx.reply("اعمل Reply على أول رسالة عايز تبدأ الحذف من عندها."));
    const ids: number[] = [];
    for (let id = startId; id <= endId && ids.length < 100; id++) ids.push(id);
    try {
      await ctx.api.deleteMessages(ctx.chat.id, ids);
    } catch {
      for (const id of ids) await ctx.api.deleteMessage(ctx.chat.id, id).catch(() => {});
    }
  });

  grp.command("rules", async (ctx) => {
    const managed = state.getManagedChat(ctx.chat.id);
    const rules = managed?.settings.rulesText;
    await ctx.reply(rules ? `📜 <b>قوانين الجروب:</b>\n\n${esc(rules)}` : "لم يتم تحديد قوانين بعد.", {
      parse_mode: "HTML",
    });
  });

  grp.command("setrules", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    const text = (ctx.match ?? "").trim();
    if (!text) return void (await ctx.reply("اكتب القوانين بعد الأمر: <code>/setrules ممنوع السبام...</code>", { parse_mode: "HTML" }));
    const title = ("title" in ctx.chat ? ctx.chat.title : "") || String(ctx.chat.id);
    state.upsertManagedChat(ctx.chat.id, ctx.chat.type, title, 1, { rulesText: text });
    await ctx.reply("✅ تم حفظ قوانين الجروب.");
  });

  grp.command("setwelcome", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    const text = (ctx.match ?? "").trim();
    if (!text) {
      return void (await ctx.reply(
        "اكتب نص الترحيب بعد الأمر. تقدر تستخدم <code>{name}</code> أو <code>{mention}</code> أو <code>{group}</code>",
        { parse_mode: "HTML" }
      ));
    }
    const title = ("title" in ctx.chat ? ctx.chat.title : "") || String(ctx.chat.id);
    state.upsertManagedChat(ctx.chat.id, ctx.chat.type, title, 1, { welcomeText: text });
    await ctx.reply("✅ تم حفظ رسالة الترحيب.");
  });

  grp.command("filter", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    const raw = (ctx.match ?? "").trim();
    const parts = raw.split("|").map((s) => s.trim());
    if (parts.length < 2 || !parts[0] || !parts[1]) {
      return void (await ctx.reply("الصيغة: <code>/filter الكلمة | الرد التلقائي</code>", { parse_mode: "HTML" }));
    }
    state.setGroupFilter(ctx.chat.id, parts[0], parts.slice(1).join(" | "));
    await ctx.reply(`✅ تم حفظ الفلتر لـ <code>${esc(parts[0])}</code>.`, { parse_mode: "HTML" });
  });

  grp.command("delfilter", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    const kw = (ctx.match ?? "").trim();
    if (!kw) return void (await ctx.reply("الصيغة: <code>/delfilter الكلمة</code>", { parse_mode: "HTML" }));
    const ok = state.deleteGroupFilter(ctx.chat.id, kw);
    await ctx.reply(ok ? "🗑️ تم حذف الفلتر." : "⚠️ الفلتر غير موجود.");
  });

  grp.command("filters", async (ctx) => {
    const list = state.listGroupFilters(ctx.chat.id);
    if (!list.length) return void (await ctx.reply("مفيش فلاتر محفوظة في الجروب ده."));
    const lines = ["<b>⚡ الفلاتر التلقائية:</b>", ...list.map((f) => `• <code>${esc(f.keyword)}</code>`)];
    await ctx.reply(lines.join("\n"), { parse_mode: "HTML" });
  });

  grp.command("summary", async (ctx) => {
    if (!(await requireAdmin(ctx))) return;
    const msgs = recentGroupMsgs.get(String(ctx.chat.id)) ?? [];
    if (!msgs.length) return void (await ctx.reply("مفيش رسائل كفاية لتلخيصها حالياً."));
    const title = "title" in ctx.chat ? ctx.chat.title : "الجروب";
    await ctx.replyWithChatAction("typing");
    const lines = msgs.map((m) => `${m.name}: ${m.text}`);
    const res = await askGroupAI(title, "لخّص أهم ما دار في هذه الرسائل في 3-5 نقاط واضحة ومختصرة بالعربية.", lines);
    await ctx.reply(res || "⚠️ تعذّر التلخيص حالياً.");
  });

  grp.on("message", async (ctx) => {
    const msg = ctx.message;
    const title = ("title" in ctx.chat ? ctx.chat.title : "") || String(ctx.chat.id);
    let managed = state.getManagedChat(ctx.chat.id);
    if (!managed) {
      managed = state.upsertManagedChat(ctx.chat.id, ctx.chat.type, title, 1);
    }
    const settings = managed.settings;

    // Delete join/leave service messages if enabled
    if (settings.cleanService && (msg.new_chat_members || msg.left_chat_member)) {
      await ctx.deleteMessage().catch(() => {});
      return;
    }

    const uid = msg.from?.id;
    const isSystemAnon = uid === GROUP_ANON_BOT_ID || uid === CHANNEL_BOT_ID || Boolean(msg.sender_chat);
    if (!uid || (msg.from?.is_bot && !isSystemAnon)) return;

    const admin = await isContextAdmin(bot, ctx.chat.id, uid, msg.sender_chat?.id);
    if (!admin) {
      if (settings.antiflood && checkGroupFlood(ctx.chat.id, uid)) {
        await ctx.deleteMessage().catch(() => {});
        await ctx.api
          .restrictChatMember(ctx.chat.id, uid, { can_send_messages: false }, { until_date: Math.floor(Date.now() / 1000) + 600 })
          .catch(() => {});
        await ctx.reply(`🔇 تم كتم <b>${esc(msg.from.first_name)}</b> 10 دقائق بسبب الإغراق.`, { parse_mode: "HTML" }).catch(() => {});
        return;
      }

      const lockReason = checkLocks(msg, settings);
      if (lockReason) {
        await ctx.deleteMessage().catch(() => {});
        return;
      }
    }

    const text = (msg.text || msg.caption || "").trim();
    if (!text) return;
    if (text === "إشراف" && msg.reply_to_message && admin) {
      await sendModPanel(ctx);
      return;
    }
    const senderName =
      (msg.sender_chat && "title" in msg.sender_chat ? msg.sender_chat.title : msg.from?.first_name) || "عضو";
    recordGroupMsg(ctx.chat.id, senderName, text);

    // Keyword auto-filters
    const lower = text.toLowerCase();
    for (const f of state.listGroupFilters(ctx.chat.id)) {
      if (lower.includes(f.keyword)) {
        await ctx.reply(f.reply, { reply_parameters: { message_id: msg.message_id } }).catch(() => {});
        break;
      }
    }

    // Isolated AI reply when mentioned or replied to
    if (settings.aiChat && !text.startsWith("/")) {
      const botUsername = ctx.me?.username?.toLowerCase();
      const botName = getBotName();
      const isReplyToBot = msg.reply_to_message?.from?.id === ctx.me?.id;
      const mentioned =
        isReplyToBot ||
        (botName ? text.includes(botName) : false) ||
        (botUsername ? lower.includes(`@${botUsername}`) : false);
      if (mentioned) {
        const cleanPrompt = botUsername ? text.replace(new RegExp(`@${botUsername}`, "gi"), "").trim() : text;
        const recent = (recentGroupMsgs.get(String(ctx.chat.id)) ?? []).slice(-6).map((m) => `${m.name}: ${m.text}`);
        await ctx.replyWithChatAction("typing").catch(() => {});
        const answer = await askGroupAI(title, cleanPrompt || "أهلاً!", recent);
        if (answer) {
          await ctx.reply(answer, { reply_parameters: { message_id: msg.message_id } }).catch(() => {});
        }
      }
    }
  });
}
