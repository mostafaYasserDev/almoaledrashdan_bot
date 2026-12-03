import { InlineKeyboard, type Bot } from "grammy";
import { CFG } from "../config";
import { esc, truncate } from "../format";
import { isRateLimit, nextModel, park, shortModel } from "../models";
import * as oc from "../oc";
import { activeTurns, chatForSession, fallbackTried, permIndex } from "../runtime";
import * as state from "../state";

let permCounter = 0;
const PERM_TTL_MS = 30 * 60_000;

function prunePermissions() {
  const cutoff = Date.now() - PERM_TTL_MS;
  for (const [k, v] of permIndex) {
    if (v.createdAt < cutoff) permIndex.delete(k);
  }
}

async function onPermission(bot: Bot, ev: oc.OcEvent, chatId: string | null) {
  const d = ev.data ?? {};
  if (!chatId) return;
  prunePermissions();
  const key = `p${++permCounter}`;
  permIndex.set(key, { sessionID: d.sessionID, requestID: d.id, createdAt: Date.now() });
  const action = String(d.action ?? "action");
  const resources: string[] = Array.isArray(d.resources) ? d.resources : [];
  console.log("permission asked", d.sessionID, action, JSON.stringify(resources).slice(0, 160));
  const detail = resources.slice(0, 3).map((r) => truncate(String(r), 160)).join("\n");
  const kb = new InlineKeyboard()
    .text("✅ مرة واحدة", `p:${key}:once`)
    .text("♾️ دائمًا", `p:${key}:always`)
    .row()
    .text("❌ رفض", `p:${key}:reject`);
  const text =
    `🔐 <b>محتاج إذنك</b>\n` +
    `الإجراء: <code>${esc(action)}</code>\n` +
    (detail ? `<pre>${esc(detail)}</pre>` : "");
  const sent = await bot.api
    .sendMessage(chatId, text, { parse_mode: "HTML", reply_markup: kb })
    .catch(() => null);
  console.log("permission prompt", key, "msg", sent?.message_id ?? "-");
}

async function onFailure(sessionId: string, chatId: string | null, error: any) {
  const turn = activeTurns.get(sessionId);
  if (!turn) return;
  if (!chatId) return void (await turn.fail("حصل خطأ."));
  if (!isRateLimit(error)) {
    const msg = error?.message ?? error?.type ?? "خطأ غير معروف";
    return void (await turn.fail(truncate(String(msg), 300)));
  }

  const row = state.getChat(chatId);
  const current = row?.model || CFG.defaultModel;
  park(current, 10 * 60_000);
  const tried = fallbackTried.get(sessionId) ?? [];
  if (!tried.includes(current)) tried.push(current);
  fallbackTried.set(sessionId, tried);
  const next = nextModel(current, tried);

  if (!next || tried.length > 3) {
    return void (await turn.fail("كل الموديلات مشغولة دلوقتي 😅 جرّب تاني بعد دقيقة أو استخدم /model."));
  }

  turn.retrying = true;
  try {
    await oc.switchModel(sessionId, next);
    state.upsertChat(chatId, { model: next });
    turn.resetForRetry(`🔄 <code>${esc(shortModel(current))}</code> مشغول، بجرب <code>${esc(shortModel(next))}</code>`);
    const prompt = state.getChat(chatId)?.last_prompt;
    if (prompt) {
      await new Promise((r) => setTimeout(r, 800));
      await oc.sendPrompt(sessionId, prompt);
    } else {
      await turn.fail("الموديل مشغول ومفيش طلب لإعادة المحاولة.");
    }
  } catch (e: any) {
    await turn.fail(truncate(e?.message ?? String(e), 300));
  } finally {
    turn.retrying = false;
  }
}

export async function handleEvent(bot: Bot, ev: oc.OcEvent) {
  const type = String(ev?.type ?? "");
  const data = ev?.data ?? {};
  const sid: string | undefined = data.sessionID;
  const chatId = sid ? chatForSession(sid) : null;
  const turn = sid ? activeTurns.get(sid) : undefined;

  switch (type) {
    case "session.text.started":
      if (turn) {
        const last = turn.parts[turn.parts.length - 1];
        if (last && last.trim()) turn.newPart();
        else turn.ensurePart();
      }
      break;
    case "session.text.delta":
      turn?.append(String(data.delta ?? ""));
      break;
    case "session.text.ended":
      if (turn && typeof data.text === "string" && data.text) turn.setFullText(data.text);
      break;
    case "session.tool.called": {
      const name = data.name || data.native?.name || data.input?.tool || "tool";
      turn?.tool(String(name), data.input);
      break;
    }
    case "session.tool.success":
    case "session.tool.failed":
      turn?.toolDone();
      break;
    case "session.retry.scheduled":
      turn?.setStatus("⏳ المزوّد مشغول… بحاول تاني");
      break;
    case "session.compaction.started":
      turn?.setStatus("🗜️ بضغط السياق…");
      break;
    case "session.compaction.ended":
      turn?.setStatus("");
      break;
    case "permission.asked":
      await onPermission(bot, ev, chatId);
      break;
    case "session.execution.failed":
      await onFailure(sid ?? "", chatId, data.error);
      break;
    case "session.execution.succeeded":
    case "session.idle":
      if (turn && !turn.retrying) await turn.finish();
      break;
    case "session.execution.interrupted":
      await turn?.fail("تم الإيقاف ✋");
      break;
    case "experimental.job.updated":
      // Silent by default: user inspects background jobs on demand via /jobs or /menu
      break;
  }
}

export async function eventLoop(bot: Bot, signal: AbortSignal) {
  for await (const ev of oc.events(signal)) {
    try {
      await handleEvent(bot, ev);
    } catch (e) {
      console.error("event handler:", e);
    }
  }
}
