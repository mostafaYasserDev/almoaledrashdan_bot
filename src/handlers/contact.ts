import { InlineKeyboard, Keyboard, type Bot, type Context } from "grammy";
import { CFG, getBotName, getOwnerName } from "../config";
import { esc, truncate } from "../format";
import * as state from "../state";
import { transcribeTelegramVoice } from "./media";

const REACTION_EMOJIS = ["❤", "👍", "😁", "🔥"] as const;
const GROQ_CHAT_MODELS = ["openai/gpt-oss-20b", "qwen/qwen3.8-27b", "openai/gpt-oss-120b"] as const;

const guestRate = new Map<number, number[]>();
const guestLastClosedNotice = new Map<number, number>();
const guestLastText = new Map<number, { text: string; count: number }>();
const guestSpamStrikes = new Map<number, number>();
const pendingReply = new Map<number, number>(); // ownerChatId -> ticketId
const draftStore = new Map<string, { ticketId: number; replies: string[] }>();
let draftSeq = 0;

type BannerState = { msgId: number; guestChatId: string; mode: "reply" | "chat"; repeat: number };
const activeBanners = new Map<number, BannerState>(); // ownerChatId -> banner

type DebounceBatch = {
  texts: string[];
  guestName: string;
  username: string | null;
  firstName: string;
  lastMsgId?: number;
  timer: ReturnType<typeof setTimeout>;
};
const guestBatches = new Map<number, DebounceBatch>();

const ACK_WINDOW_MS = 15 * 60_000;
const DEBOUNCE_MS = 4_000;
const LIVE_CHAT_TTL_MS = 15 * 60_000;
const EXIT_CHAT_BTN_PREFIX = "🔚 إنهاء المحادثة مع ";

export async function exitLiveChat(bot: Bot, ownerId: number, notifyText?: string): Promise<boolean> {
  const active = state.getActiveContactGuest(ownerId);
  if (!active) return false;
  state.setActiveContactGuest(ownerId, null);
  activeBanners.delete(ownerId);
  if (active.bannerMsgId) {
    await bot.api.unpinChatMessage(ownerId, active.bannerMsgId).catch(() => {});
  }
  await bot.api
    .sendMessage(
      ownerId,
      notifyText ?? `🔚 تم إنهاء المحادثة المباشرة مع <b>${esc(active.guestName)}</b>، ورجعنا لشات ${esc(getBotName())}.`,
      { parse_mode: "HTML", reply_markup: { remove_keyboard: true } }
    )
    .catch(() => {});
  return true;
}

export function isContactEnabled(): boolean {
  return state.metaGet("contact_enabled") !== "0";
}

export function setContactEnabled(enabled: boolean) {
  state.metaSet("contact_enabled", enabled ? "1" : "0");
}

export function isNoiseSpam(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (/^[\s.,،؛؟!?\-_*~`'"()[\]{}]+$/.test(t)) return true;
  if (t.length === 1 && !/^\d$/.test(t)) return true;
  return false;
}

export function isGuestBlockedCommand(text: string): boolean {
  const t = text.trim();
  if (!t.startsWith("/")) return false;
  return !/^\/(start|help|manage|chsched)(\s|$)/i.test(t);
}

export function checkGuestRateLimit(guestId: number, now = Date.now()): boolean {
  const windowMs = 60_000;
  const recent = (guestRate.get(guestId) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= 12) return false;
  recent.push(now);
  guestRate.set(guestId, recent);
  return true;
}

function guestDisplayName(ctx: Context): string {
  const f = ctx.from ?? ctx.messageReaction?.user;
  if (!f) return "زائر";
  return [f.first_name, f.last_name].filter(Boolean).join(" ") || f.username || `ID:${f.id}`;
}

function ticketKeyboard(ticketId: number, guestId: string | number, replied = false) {
  const kb = new InlineKeyboard();
  REACTION_EMOJIS.forEach((em, idx) => {
    kb.text(em, `creact:${ticketId}:${idx}`);
  });
  kb.row();
  if (!replied) {
    kb.text("🤖 اقترح رد", `csuggest:${ticketId}`);
  }
  kb.text("💬 فتح محادثة", `cchat:${guestId}:${ticketId}`)
    .row()
    .text("📜 السجل", `cview:${guestId}`)
    .text("🚫 حظر", `cblock:${guestId}:${ticketId}`);
  return kb;
}

async function upsertReplyBanner(
  bot: Bot,
  ownerId: number,
  guestChatId: string,
  guestName: string,
  mode: "reply" | "chat"
) {
  const prev = activeBanners.get(ownerId);
  const kb =
    mode === "chat"
      ? new InlineKeyboard().text(`🔚 إنهاء المحادثة والعودة إلى ${getBotName()}`, "cexit")
      : undefined;

  if (prev && prev.guestChatId === guestChatId && prev.mode === mode) {
    const repeat = prev.repeat + 1;
    prev.repeat = repeat;
    const witty =
      repeat === 2
        ? `خلاص يباشا كفاية ضغط 😄 تقدر تبعت رسايلك دلوقتي لـ <b>${esc(guestName)}</b> وهتوصل علطول!`
        : `${esc(getBotName())} صاحي ومصحصح 👀 ابعت كلامك أو فويس لـ <b>${esc(guestName)}</b> وهوصّله فوراً!`;
    await bot.api
      .editMessageText(ownerId, prev.msgId, witty, { parse_mode: "HTML", reply_markup: kb })
      .catch(() => {});
    return;
  }

  const text =
    mode === "chat"
      ? `💬 <b>أنت الآن في محادثة مباشرة مع ${esc(guestName)}</b>\n⚠️ أي رسالة تبعتها دلوقتي هتروح له فوراً (تنتهي تلقائياً بعد 15 دقيقة خمول أو عند /new).`
      : `✍️ اكتب ردك الآن على <b>${esc(guestName)}</b> (نص أو فويس أو صورة):`;

  if (mode === "chat") {
    const persistentKb = new Keyboard()
      .text(`${EXIT_CHAT_BTN_PREFIX}${guestName}`)
      .resized()
      .persistent();
    const sent = await bot.api.sendMessage(ownerId, text, {
      parse_mode: "HTML",
      reply_markup: persistentKb,
    });
    await bot.api.pinChatMessage(ownerId, sent.message_id, { disable_notification: true }).catch(() => {});
    state.setActiveContactGuest(ownerId, {
      guestChatId,
      guestName,
      bannerMsgId: sent.message_id,
      lastActivity: Date.now(),
    });
    activeBanners.set(ownerId, { msgId: sent.message_id, guestChatId, mode, repeat: 1 });
    return;
  }

  if (prev) {
    const edited = await bot.api
      .editMessageText(ownerId, prev.msgId, text, { parse_mode: "HTML", reply_markup: kb })
      .then(() => true)
      .catch(() => false);
    if (edited) {
      activeBanners.set(ownerId, { msgId: prev.msgId, guestChatId, mode, repeat: 1 });
      return;
    }
  }

  const sent = await bot.api.sendMessage(ownerId, text, { parse_mode: "HTML", reply_markup: kb });
  activeBanners.set(ownerId, { msgId: sent.message_id, guestChatId, mode, repeat: 1 });
}

async function deliverTicketToOwner(
  bot: Bot,
  uid: number,
  name: string,
  username: string | null,
  firstName: string,
  summary: string,
  guestMsgId?: number,
  extraMedia?: { type: "photo" | "voice" | "document"; fileId: string }
) {
  const ticketId = state.addInbox(uid, name, username, summary, { direction: "in", guestMsgId });
  const ownerId = CFG.allowed[0];
  if (!ownerId) return;

  const active = state.getActiveContactGuest(ownerId);
  const inLiveChatWithThisGuest = active?.guestChatId === String(uid);
  const inLiveChatWithOther = !!active && active.guestChatId !== String(uid);

  try {
    let sent;
    if (inLiveChatWithThisGuest) {
      const kb = new InlineKeyboard();
      REACTION_EMOJIS.forEach((em, idx) => kb.text(em, `creact:${ticketId}:${idx}`));
      kb.row().text("🤖 اقترح رد", `csuggest:${ticketId}`);
      sent = await bot.api.sendMessage(ownerId, `💬 <b>${esc(name)}:</b>\n${esc(truncate(summary, 1800))}`, {
        parse_mode: "HTML",
        reply_markup: kb,
      });
    } else if (inLiveChatWithOther) {
      const kb = new InlineKeyboard().text("👁️ عرض السجل", `cview:${uid}`);
      sent = await bot.api.sendMessage(
        ownerId,
        `📩 رسالة جديدة من <b>${esc(name)}</b> (في الانتظار): ${esc(truncate(summary, 120))}`,
        { parse_mode: "HTML", reply_markup: kb }
      );
    } else {
      const header =
        `📬 <b>رسالة من ${esc(name)}</b>${username ? ` (${esc(username)})` : ""} <code>#${ticketId}</code>\n` +
        `${esc(truncate(summary, 1800))}`;
      sent = await bot.api.sendMessage(ownerId, header, {
        parse_mode: "HTML",
        reply_markup: ticketKeyboard(ticketId, uid, false),
      });
    }
    state.setInboxOwnerMsg(ticketId, sent.message_id);
    if (extraMedia) {
      const opts = { reply_parameters: { message_id: sent.message_id } };
      if (extraMedia.type === "photo") await bot.api.sendPhoto(ownerId, extraMedia.fileId, opts).catch(() => {});
      else if (extraMedia.type === "voice") await bot.api.sendVoice(ownerId, extraMedia.fileId, opts).catch(() => {});
      else if (extraMedia.type === "document") await bot.api.sendDocument(ownerId, extraMedia.fileId, opts).catch(() => {});
    }
  } catch (e) {
    console.error("Failed to relay guest message to owner:", e);
  }

  if (!state.hasGuestBeenGreeted(uid)) {
    state.markGuestGreeted(uid);
    await bot.api
      .sendMessage(
        uid,
        `أهلاً بك يا ${esc(firstName)} 👋\nأنا ${esc(getBotName())} مساعد ${esc(getOwnerName())} الشخصي.\n\nأي رسالة تبعتها هنا هتوصل إلى ${esc(getOwnerName())} مباشرةً بشكل افتراضي، وطالما مفيش تنبيه مني يبقى رسالتك وصلت بالفعل وهيرد عليك في أقرب وقت. ولو حصلت أي مشكلة في التوصيل هبلّغك فوراً.`
      )
      .catch(() => {});
  }
}

async function callGroqChat(
  messages: { role: "system" | "user"; content: string }[],
  opts?: { json?: boolean; maxTokens?: number; temperature?: number }
): Promise<string | null> {
  if (!CFG.groqKey) return null;
  for (const model of GROQ_CHAT_MODELS) {
    try {
      const body: Record<string, any> = {
        model,
        temperature: opts?.temperature ?? 0.6,
        max_tokens: opts?.maxTokens ?? 350,
        messages,
      };
      if (opts?.json) body.response_format = { type: "json_object" };
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${CFG.groqKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        console.warn(`Groq (${model}) ${res.status}:`, (await res.text().catch(() => "")).slice(0, 200));
        continue;
      }
      const j: any = await res.json();
      const content = String(j?.choices?.[0]?.message?.content ?? "").trim();
      if (content) return content;
    } catch (e: any) {
      console.warn(`Groq (${model}) error:`, e?.message ?? e);
    }
  }
  return null;
}

async function chatWithGuestAsRashdan(guestName: string, historyText: string, userMsg: string): Promise<string> {
  const botName = getBotName();
  const ownerName = getOwnerName();
  const out = await callGroqChat(
    [
      {
        role: "system",
        content: `أنت ${botName}، المساعد الشخصي اللطيف لـ ${ownerName}. أسلوبك: ${CFG.persona}. تتحدث مع زائر يريد التواصل مع ${ownerName}. ساعد الزائر في توضيح استفساره أو صياغة رسالته. لا تذكر أي معلومات تقنية عن جهاز ${ownerName} أو ملفاته، وذكّره بلطف إذا أراد إرسال رسالته أن يضغط زر الإرسال.`,
      },
      {
        role: "user",
        content: `سياق سابق مختصر:\n${historyText}\n\nرسالة الزائر (${guestName}) الآن:\n${userMsg}`,
      },
    ],
    { maxTokens: 300, temperature: 0.6 }
  );
  return out || `أهلاً بك! تقدر تكتب رسالتك إلى ${ownerName} وأنا هوصّلها حالاً.`;
}

export async function handleGuestReaction(bot: Bot, ctx: Context) {
  const mr = ctx.messageReaction;
  if (!mr || !mr.user || mr.user.is_bot) return;
  const uid = mr.user.id;
  if (state.isGuestBlocked(uid)) return;

  const added = mr.new_reaction
    .map((r) => (r.type === "emoji" ? r.emoji : ""))
    .filter(Boolean);
  if (!added.length) return;

  const emojiStr = added.join(" ");
  const name = guestDisplayName(ctx);
  const username = mr.user.username ? `@${mr.user.username}` : null;
  state.addInbox(uid, name, username, `[تفاعل بـ ${emojiStr}]`, { direction: "in", status: "replied" });

  const ownerId = CFG.allowed[0];
  if (ownerId) {
    await bot.api
      .sendMessage(ownerId, `${emojiStr} تفاعل <b>${esc(name)}</b> بـ ${emojiStr} على رسالتك.`, {
        parse_mode: "HTML",
      })
      .catch(() => {});
  }
}

export async function handleGuestUpdate(bot: Bot, ctx: Context) {
  if (ctx.messageReaction) {
    await handleGuestReaction(bot, ctx);
    return;
  }

  // Allow guest callback queries (gmode:*)
  if (ctx.callbackQuery) {
    const data = ctx.callbackQuery.data ?? "";
    const uid = ctx.from?.id;
    if (!uid || state.isGuestBlocked(uid)) return;
    if (data === "gmode:relay") {
      state.setGuestMode(uid, "relay");
      await ctx.answerCallbackQuery(`✉️ تم التحويل للإرسال إلى ${getOwnerName()}`);
      await ctx.reply(`تمام، اكتب رسالتك أو ابعت فويس دلوقتي وهوصّلها إلى ${esc(getOwnerName())} مباشرة 👍`);
      return;
    }
    if (data === "gmode:chat") {
      state.setGuestMode(uid, "chat");
      await ctx.answerCallbackQuery(`🤖 دردشة مع ${getBotName()}`);
      const kb = new InlineKeyboard().text(`✉️ التحويل لإرسال رسالة إلى ${getOwnerName()}`, "gmode:relay");
      await ctx.reply(`أهلاً بك! قولي حابب تتكلم في إيه قبل ما نبعت إلى ${esc(getOwnerName())}؟ 😊`, { reply_markup: kb });
      return;
    }
    return;
  }

  const uid = ctx.from?.id;
  const msg = ctx.message;
  if (!uid || !msg) return;
  if (state.isGuestBlocked(uid)) return;

  const text = msg.text?.trim() ?? msg.caption?.trim() ?? "";

  // Block owner-only slash commands politely & warmly
  if (isGuestBlockedCommand(text)) {
    await ctx.reply(
      `أهلاً بك! الأمر ده خاص بإدارة البوت من طرف ${esc(getOwnerName())} فقط 😊\nلو حابب توصّل له رسالة، اكتبها هنا علطول وأنا هوصّلها له.`
    );
    return;
  }

  if (/^\/start\s+feedback(\s|$)/i.test(text)) {
    state.markGuestGreeted(uid);
    state.setGuestMode(uid, "relay");
    await ctx.reply(
      `🐞 أهلاً بك! هنا قناة الملاحظات والبلاغات.\n\nاكتب المشكلة أو الاقتراح اللي واجهتك (وتقدر تبعت لقطة شاشة)، وأنا هوصّلها إلى ${esc(getOwnerName())} فوراً.`,
      { parse_mode: "HTML" }
    );
    return;
  }

  if (text === "/start" || text === "/help") {
    state.markGuestGreeted(uid);
    const kb = new InlineKeyboard()
      .text(`✉️ إرسال رسالة إلى ${getOwnerName()}`, "gmode:relay")
      .row()
      .text(`🤖 دردش مع ${getBotName()} أولاً`, "gmode:chat");
    await ctx.reply(
      `أهلاً وسهلاً بك! 👋\nأنا <b>${esc(getBotName())}</b>، مساعد ${esc(getOwnerName())} الشخصي.\n\nأي رسالة تبعتها هنا هتوصل إلى ${esc(getOwnerName())} مباشرةً بشكل افتراضي، وطالما مفيش تنبيه مني يبقى رسالتك وصلت بالفعل وهيرد عليك في أقرب وقت. ولو حصلت أي مشكلة في التوصيل هبلّغك فوراً.\n\nولو حابب تدردش معايا الأول قبل ما تبعتله، اختار من تحت 👇`,
      { parse_mode: "HTML", reply_markup: kb }
    );
    return;
  }

  // Improved lock when contact mode is closed
  if (!isContactEnabled()) {
    const now = Date.now();
    const lastNotice = guestLastClosedNotice.get(uid) ?? 0;
    if (now - lastNotice > ACK_WINDOW_MS) {
      guestLastClosedNotice.set(uid, now);
      await ctx.reply(
        `أهلاً بك 🌙 استقبال الرسائل مغلق مؤقتاً من طرف ${esc(getOwnerName())} حالياً، تقدر تحاول في وقت تاني بإذن الله.`
      );
    }
    return;
  }

  if (!checkGuestRateLimit(uid)) {
    const strikes = (guestSpamStrikes.get(uid) ?? 0) + 1;
    guestSpamStrikes.set(uid, strikes);
    if (strikes <= 2) {
      await ctx.reply(`⏳ من فضلك هدي شوية؛ رسائلك وصلت بالفعل وبننتظر رد ${esc(getOwnerName())}.`);
    }
    return;
  }

  const name = guestDisplayName(ctx);
  const username = ctx.from?.username ? `@${ctx.from.username}` : null;
  const firstName = ctx.from?.first_name || "صديقي";

  // Guest in AI pre-discussion mode
  if (state.getGuestMode(uid) === "chat" && text && !msg.photo && !msg.voice && !msg.document) {
    state.addInbox(uid, name, username, text, { direction: "in", guestMsgId: msg.message_id, status: "replied" });
    const recent = state
      .listGuestHistory(uid, 6)
      .map((r) => `${r.direction === "in" ? "الزائر" : getBotName()}: ${r.text}`)
      .join("\n");
    await ctx.replyWithChatAction("typing");
    const reply = await chatWithGuestAsRashdan(name, recent, text);
    state.addInbox(uid, name, username, reply, { direction: "ai", status: "replied" });
    const kb = new InlineKeyboard().text(`✉️ ابعت إلى ${getOwnerName()} دلوقتي`, "gmode:relay");
    await ctx.reply(reply, { reply_markup: kb });
    return;
  }

  // Noise & repeated spam check on pure text
  if (text && !msg.photo && !msg.voice && !msg.document) {
    const prev = guestLastText.get(uid);
    const repeatedSame = prev && prev.text === text ? prev.count + 1 : 1;
    guestLastText.set(uid, { text, count: repeatedSame });

    if (isNoiseSpam(text) || repeatedSame >= 3) {
      const strikes = (guestSpamStrikes.get(uid) ?? 0) + 1;
      guestSpamStrikes.set(uid, strikes);
      if (strikes === 1) {
        await ctx.reply(`⚠️ من فضلك ابعت رسالتك واضحة ومكتملة بدون نقط أو تكرار عشان أقدر أوصّلها إلى ${esc(getOwnerName())}.`);
      } else if (strikes === 2) {
        await ctx.reply("🚫 تنبيه: لو استمر التكرار أو الرسائل الفارغة هيتم تجاهل رسائلك مؤقتاً.");
      }
      return;
    }

    const existing = guestBatches.get(uid);
    if (existing) {
      clearTimeout(existing.timer);
      existing.texts.push(text);
      existing.lastMsgId = msg.message_id;
      existing.timer = setTimeout(() => {
        guestBatches.delete(uid);
        void deliverTicketToOwner(
          bot,
          uid,
          existing.guestName,
          existing.username,
          existing.firstName,
          existing.texts.join("\n"),
          existing.lastMsgId
        );
      }, DEBOUNCE_MS);
    } else {
      const batch: DebounceBatch = {
        texts: [text],
        guestName: name,
        username,
        firstName,
        lastMsgId: msg.message_id,
        timer: setTimeout(() => {
          guestBatches.delete(uid);
          void deliverTicketToOwner(
            bot,
            uid,
            batch.guestName,
            batch.username,
            batch.firstName,
            batch.texts.join("\n"),
            batch.lastMsgId
          );
        }, DEBOUNCE_MS),
      };
      guestBatches.set(uid, batch);
    }
    return;
  }

  // Media message
  if (msg.voice) {
    const transcript = await transcribeTelegramVoice(bot, msg.voice.file_id, ".ogg", msg.voice.mime_type || "audio/ogg");
    const summary = transcript ? `🎤 نص الفويس:\n"${transcript}"` : "🎤 [رسالة صوتية]";
    await deliverTicketToOwner(bot, uid, name, username, firstName, summary, msg.message_id, {
      type: "voice",
      fileId: msg.voice.file_id,
    });
    return;
  }

  if (msg.photo?.length) {
    const summary = text ? `🖼️ ${text}` : "🖼️ [صورة مرفقة]";
    await deliverTicketToOwner(bot, uid, name, username, firstName, summary, msg.message_id, {
      type: "photo",
      fileId: msg.photo[msg.photo.length - 1].file_id,
    });
    return;
  }

  if (msg.document) {
    const summary = text ? `📎 ${text}` : `📎 [ملف: ${msg.document.file_name ?? "file"}]`;
    await deliverTicketToOwner(bot, uid, name, username, firstName, summary, msg.message_id, {
      type: "document",
      fileId: msg.document.file_id,
    });
  }
}

async function sendToGuest(
  bot: Bot,
  ctx: Context,
  guestChatId: string | number,
  guestName: string,
  ticketId?: number,
  isLiveChat = false
): Promise<boolean> {
  const msg = ctx.message!;
  const replyText = msg.text?.trim() ?? msg.caption?.trim() ?? "";
  try {
    let sentMsgId: number | undefined;
    let loggedText = replyText;
    const ownerName = getOwnerName();
    if (msg.photo?.length) {
      const m = await bot.api.sendPhoto(guestChatId, msg.photo[msg.photo.length - 1].file_id, {
        caption: replyText ? `✉️ رد ${ownerName}:\n${replyText}` : `✉️ رد ${ownerName}`,
      });
      sentMsgId = m.message_id;
      loggedText = replyText ? `🖼️ ${replyText}` : "🖼️ [صورة]";
    } else if (msg.voice) {
      const m = await bot.api.sendVoice(guestChatId, msg.voice.file_id, {
        caption: `✉️ رسالة صوتية من ${ownerName}`,
      });
      sentMsgId = m.message_id;
      loggedText = "🎤 [رسالة صوتية]";
    } else if (msg.document) {
      const m = await bot.api.sendDocument(guestChatId, msg.document.file_id, {
        caption: replyText ? `✉️ رد ${ownerName}:\n${replyText}` : undefined,
      });
      sentMsgId = m.message_id;
      loggedText = replyText ? `📎 ${replyText}` : "📎 [ملف]";
    } else if (replyText) {
      const m = await bot.api.sendMessage(guestChatId, `✉️ <b>رد ${esc(ownerName)}:</b>\n${esc(replyText)}`, {
        parse_mode: "HTML",
      });
      sentMsgId = m.message_id;
    } else {
      return false;
    }

    state.addInbox(guestChatId, guestName, null, loggedText, {
      direction: "out",
      botMsgId: sentMsgId,
      status: "replied",
    });
    state.markGuestAllRead(guestChatId);

    if (ticketId) {
      const t = state.getInboxById(ticketId);
      if (t?.owner_msg_id && ctx.chat?.id) {
        await bot.api
          .editMessageReplyMarkup(ctx.chat.id, t.owner_msg_id, {
            reply_markup: ticketKeyboard(ticketId, guestChatId, true),
          })
          .catch(() => {});
      }
    }
    if (isLiveChat && ctx.chat?.id) {
      await bot.api
        .setMessageReaction(ctx.chat.id, msg.message_id, [{ type: "emoji", emoji: "👍" }])
        .catch(() => {});
    } else {
      await ctx.reply(`✅ اتبعت لـ <b>${esc(guestName)}</b>`, { parse_mode: "HTML" });
    }
    return true;
  } catch (e: any) {
    await ctx.reply(`⚠️ فشل إرسال الرد: ${truncate(e?.message ?? String(e), 150)}`);
    return true;
  }
}

export async function tryHandleOwnerReply(bot: Bot, ctx: Context): Promise<boolean> {
  const ownerId = ctx.chat?.id;
  const msg = ctx.message;
  if (!ownerId || !msg) return false;

  const rawText = msg.text?.trim() ?? "";
  if (rawText.startsWith(EXIT_CHAT_BTN_PREFIX)) {
    await exitLiveChat(bot, ownerId);
    return true;
  }

  const replyToId = msg.reply_to_message?.message_id;
  if (replyToId) {
    const ticket = state.getInboxByOwnerMsg(replyToId);
    if (ticket) {
      return sendToGuest(bot, ctx, ticket.guest_chat_id, ticket.guest_name, ticket.id, false);
    }
  }

  if (pendingReply.has(ownerId)) {
    const tid = pendingReply.get(ownerId)!;
    pendingReply.delete(ownerId);
    const ticket = state.getInboxById(tid);
    if (ticket) {
      return sendToGuest(bot, ctx, ticket.guest_chat_id, ticket.guest_name, ticket.id, false);
    }
  }

  const active = state.getActiveContactGuest(ownerId);
  if (active) {
    if (Date.now() - active.lastActivity > LIVE_CHAT_TTL_MS) {
      await exitLiveChat(
        bot,
        ownerId,
        `⏰ انتهت مهلة المحادثة المباشرة مع <b>${esc(active.guestName)}</b> تلقائياً بعد 15 دقيقة، وتم توجيه رسالتك إلى ${esc(getBotName())}.`
      );
      return false;
    }
    state.setActiveContactGuest(ownerId, { ...active, lastActivity: Date.now() });
    return sendToGuest(bot, ctx, active.guestChatId, active.guestName, undefined, true);
  }

  return false;
}

export function parseSuggestedReplies(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const j = JSON.parse(trimmed);
    if (Array.isArray(j?.replies)) {
      return j.replies.map((x: any) => String(x).trim()).filter(Boolean).slice(0, 5);
    }
  } catch {}
  const lines = trimmed
    .split("\n")
    .map((l) => l.trim().replace(/^\d+[.)\-]\s*/, "").replace(/^[«"]|[»"]$/g, "").trim())
    .filter(Boolean);
  return lines.slice(0, 5);
}

export async function generateSuggestedReplies(guestName: string, guestText: string): Promise<string[]> {
  const content = await callGroqChat(
    [
      {
        role: "system",
        content: `أنت ${getBotName()}، مساعد ${getOwnerName()}. أسلوبك: ${CFG.persona}. اقترح من 1 إلى 3 ردود قصيرة ومهذبة بالنيابة عن ${getOwnerName()} ليرد بها على الزائر. أعد النتيجة بصيغة JSON فقط هكذا: {"replies": ["الرد الأول", "الرد الثاني"]}. لا تضع أي شروحات خارج الرد.`,
      },
      {
        role: "user",
        content: `الزائر (${guestName}) كتب:\n${guestText}`,
      },
    ],
    { json: true, maxTokens: 350, temperature: 0.6 }
  );
  return content ? parseSuggestedReplies(content) : [];
}

export function buildGuestHistoryView(guestChatId: string) {
  const history = state.listGuestHistory(guestChatId, 18);
  const name = history[history.length - 1]?.guest_name ?? `زائر ${guestChatId}`;
  const lastIn = [...history].reverse().find((r) => (r.direction ?? "in") === "in");

  const lines = [`<b>📜 سجل المحادثة مع ${esc(name)}</b>\n`];
  for (const r of history) {
    const time = new Date(r.created).toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" });
    const dir = r.direction ?? "in";
    const prefix = dir === "out" ? `✉️ <b>${esc(getOwnerName())}</b>` : dir === "ai" ? `🤖 <b>${esc(getBotName())}</b>` : `👤 <b>${esc(name)}</b>`;
    lines.push(`${prefix} <i>(${time})</i>:\n${esc(truncate(r.text, 250))}`);
  }
  if (!history.length) lines.push("لا توجد رسائل مسجلة بعد.");

  const kb = new InlineKeyboard();
  if (lastIn) {
    kb.text("💬 فتح محادثة مباشرة", `cchat:${guestChatId}:${lastIn.id}`)
      .text("🤖 اقترح رد", `csuggest:${lastIn.id}`)
      .row();
  }
  kb.text("✅ تحديد كمقروء", `cread:${guestChatId}`)
    .text("🗑️ مسح السجل", `cdel:${guestChatId}`)
    .row()
    .text("🚫 حظر", `cblock:${guestChatId}:${lastIn?.id ?? 0}`)
    .text("🔙 رجوع للزوار", "menu:contact");

  return { text: truncate(lines.join("\n\n"), 3900), reply_markup: kb };
}

export function registerContact(bot: Bot) {
  bot.callbackQuery(/^creact:(\d+):(\d+)$/, async (ctx) => {
    const id = Number(ctx.match[1]);
    const emoji = REACTION_EMOJIS[Number(ctx.match[2])];
    const ticket = state.getInboxById(id);
    if (!ticket || !emoji) return void (await ctx.answerCallbackQuery("غير متاح"));

    let reacted = false;
    if (ticket.guest_msg_id) {
      try {
        await bot.api.setMessageReaction(ticket.guest_chat_id, ticket.guest_msg_id, [
          { type: "emoji", emoji },
        ]);
        reacted = true;
      } catch {}
    }
    if (!reacted) {
      await bot.api.sendMessage(ticket.guest_chat_id, `${emoji}`).catch(() => {});
    }
    state.addInbox(ticket.guest_chat_id, ticket.guest_name, ticket.guest_username, `[تفاعل ${getOwnerName()} بـ ${emoji}]`, {
      direction: "out",
      status: "replied",
    });
    state.markInboxReplied(id);
    await ctx.answerCallbackQuery(`تم إرسال ${emoji}`);
    await ctx
      .editMessageReplyMarkup({ reply_markup: ticketKeyboard(id, ticket.guest_chat_id, true) })
      .catch(() => {});
  });

  bot.callbackQuery(/^cview:(\d+)$/, async (ctx) => {
    const view = buildGuestHistoryView(ctx.match[1]);
    await ctx.editMessageText(view.text, { parse_mode: "HTML", reply_markup: view.reply_markup }).catch(() => {});
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery(/^cread:(\d+)$/, async (ctx) => {
    state.markGuestAllRead(ctx.match[1]);
    await ctx.answerCallbackQuery("✅ تم التحديد كمقروء");
    const view = buildGuestHistoryView(ctx.match[1]);
    await ctx.editMessageText(view.text, { parse_mode: "HTML", reply_markup: view.reply_markup }).catch(() => {});
  });

  bot.callbackQuery(/^creply:(\d+)$/, async (ctx) => {
    const id = Number(ctx.match[1]);
    const ticket = state.getInboxById(id);
    if (!ticket) return void (await ctx.answerCallbackQuery("الرسالة غير موجودة"));
    pendingReply.set(ctx.chat!.id, id);
    await ctx.answerCallbackQuery();
    await upsertReplyBanner(bot, ctx.chat!.id, ticket.guest_chat_id, ticket.guest_name, "reply");
  });

  bot.callbackQuery(/^cchat:(\d+):(\d+)$/, async (ctx) => {
    const guestId = ctx.match[1];
    const ticketId = Number(ctx.match[2]);
    const ticket = state.getInboxById(ticketId);
    const guestName = ticket?.guest_name ?? `زائر ${guestId}`;
    await ctx.answerCallbackQuery("💬 محادثة مباشرة");
    await upsertReplyBanner(bot, ctx.chat!.id, guestId, guestName, "chat");
  });

  bot.callbackQuery("cexit", async (ctx) => {
    await ctx.answerCallbackQuery("تم الخروج");
    await exitLiveChat(bot, ctx.chat!.id);
  });

  bot.callbackQuery(/^cdel:(.+)$/, async (ctx) => {
    state.deleteGuestHistory(ctx.match[1]);
    await ctx.answerCallbackQuery("🗑️ تم مسح سجل الزائر");
    await ctx.editMessageText("🗑️ تم مسح سجل هذا الزائر. افتح /menu لعرض القائمة.").catch(() => {});
  });

  bot.callbackQuery(/^csuggest:(\d+)$/, async (ctx) => {
    const id = Number(ctx.match[1]);
    const ticket = state.getInboxById(id);
    if (!ticket) return void (await ctx.answerCallbackQuery("الرسالة غير موجودة"));
    await ctx.answerCallbackQuery("🤖 بجهّز اقتراحات…");

    const replies = await generateSuggestedReplies(ticket.guest_name, ticket.text);
    if (replies.length) {
      if (draftStore.size > 100) draftStore.clear();
      const key = `d${++draftSeq}`;
      draftStore.set(key, { ticketId: id, replies });
      const kb = new InlineKeyboard();
      let body: string;
      if (replies.length === 1) {
        body = `🤖 <b>رد مقترح لـ ${esc(ticket.guest_name)}:</b>\n\n«${esc(replies[0])}»`;
        kb.text("📤 إرسال الرد", `csenddraft:${key}:0`);
      } else {
        const numbered = replies.map((r, i) => `<b>${i + 1}.</b> ${esc(r)}`).join("\n\n");
        body = `🤖 <b>ردود مقترحة لـ ${esc(ticket.guest_name)}:</b>\n\n${numbered}`;
        replies.forEach((_, i) => kb.text(`📤 ${i + 1}`, `csenddraft:${key}:${i}`));
      }
      kb.row().text("❌ إلغاء", `cdropdraft:${key}`);
      await ctx.reply(body, { parse_mode: "HTML", reply_markup: kb });
      return;
    }

    await ctx.reply("⚠️ تعذّر تجهيز اقتراحات الرد حالياً، تقدر تكتب ردك مباشرة.");
  });

  bot.callbackQuery(/^csenddraft:([^:]+):(\d+)$/, async (ctx) => {
    const entry = draftStore.get(ctx.match[1]);
    const idx = Number(ctx.match[2]);
    const chosen = entry?.replies[idx];
    if (!entry || !chosen) return void (await ctx.answerCallbackQuery("انتهت صلاحية الاقتراح"));
    draftStore.delete(ctx.match[1]);
    const ticket = state.getInboxById(entry.ticketId);
    if (!ticket) return void (await ctx.answerCallbackQuery("التذكرة غير موجودة"));
    try {
      const m = await bot.api.sendMessage(ticket.guest_chat_id, `✉️ <b>رد ${esc(getOwnerName())}:</b>\n${esc(chosen)}`, {
        parse_mode: "HTML",
      });
      state.addInbox(ticket.guest_chat_id, ticket.guest_name, ticket.guest_username, chosen, {
        direction: "out",
        botMsgId: m.message_id,
        status: "replied",
      });
      state.markGuestAllRead(ticket.guest_chat_id);
      if (ticket.owner_msg_id && ctx.chat?.id) {
        await bot.api
          .editMessageReplyMarkup(ctx.chat.id, ticket.owner_msg_id, {
            reply_markup: ticketKeyboard(ticket.id, ticket.guest_chat_id, true),
          })
          .catch(() => {});
      }
      await ctx.answerCallbackQuery("📤 تم الإرسال");
      await ctx.editMessageText(`✅ تم إرسال الرد لـ <b>${esc(ticket.guest_name)}</b>:\n${esc(chosen)}`, {
        parse_mode: "HTML",
      });
    } catch {
      await ctx.answerCallbackQuery("⚠️ فشل الإرسال");
    }
  });

  bot.callbackQuery(/^cdropdraft:(.+)$/, async (ctx) => {
    draftStore.delete(ctx.match[1]);
    await ctx.answerCallbackQuery("تم الإلغاء");
    await ctx.deleteMessage().catch(() => {});
  });

  bot.callbackQuery(/^cblock:(\d+):(\d+)$/, async (ctx) => {
    const guestId = ctx.match[1];
    const ticketId = Number(ctx.match[2]);
    const ticket = state.getInboxById(ticketId);
    state.blockGuest(guestId, ticket?.guest_name);
    state.markGuestAllRead(guestId);
    const active = state.getActiveContactGuest(ctx.chat!.id);
    if (active?.guestChatId === guestId) {
      state.setActiveContactGuest(ctx.chat!.id, null);
      activeBanners.delete(ctx.chat!.id);
    }
    await ctx.answerCallbackQuery("🚫 تم حظر الزائر");
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    await ctx.reply(`🚫 تم حظر <b>${esc(ticket?.guest_name ?? guestId)}</b>.`, { parse_mode: "HTML" });
  });

  bot.callbackQuery(/^cunblock:(\d+)$/, async (ctx) => {
    const guestId = ctx.match[1];
    state.unblockGuest(guestId);
    await ctx.answerCallbackQuery("✅ تم فك الحظر");
    await ctx.editMessageText(`✅ تم فك حظر المستخدم <code>${esc(guestId)}</code>.`, { parse_mode: "HTML" }).catch(() => {});
  });
}
