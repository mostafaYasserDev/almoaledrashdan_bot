import { InlineKeyboard, type Bot } from "grammy";
import { getBotName } from "./config";
import { esc } from "./format";
import { runPrompt } from "./runtime";
import * as state from "./state";

export function parseWhen(spec: string, now = new Date()): number | null {
  let m = spec.match(/^(\d+)\s*(m|min|د|دقيقة|دقائق)$/i);
  if (m) return now.getTime() + Number(m[1]) * 60_000;
  m = spec.match(/^(\d+)\s*(h|hour|س|ساعة|ساعات)$/i);
  if (m) return now.getTime() + Number(m[1]) * 3_600_000;
  m = spec.match(/^(\d{1,2}):(\d{2})$/);
  if (m) {
    const hours = Number(m[1]);
    const mins = Number(m[2]);
    if (hours > 23 || mins > 59) return null;
    const d = new Date(now);
    d.setHours(hours, mins, 0, 0);
    if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return null;
}

/**
 * Parse one-shot or recurring schedule:
 * - "10m", "2h", "09:30" -> { due, repeatSpec: null }
 * - "daily@09:00" or "يومي@09:00" -> { due, repeatSpec: "daily@09:00" }
 * - "every@2h" or "كل@30m" -> { due, repeatSpec: "every@2h" }
 */
export function parseSchedule(
  rawSpec: string,
  now = new Date()
): { due: number; repeatSpec: string | null } | null {
  const s = rawSpec.trim();
  const daily = s.match(/^(?:daily|يومي)@(\d{1,2}:\d{2})$/i);
  if (daily) {
    const due = parseWhen(daily[1], now);
    return due ? { due, repeatSpec: `daily@${daily[1]}` } : null;
  }
  const every = s.match(/^(?:every|كل)@(\d+\s*(?:m|min|h|hour|د|س))$/i);
  if (every) {
    const due = parseWhen(every[1], now);
    return due ? { due, repeatSpec: `every@${every[1]}` } : null;
  }
  const due = parseWhen(s, now);
  return due ? { due, repeatSpec: null } : null;
}

export function nextRepeatDue(repeatSpec: string, from = new Date()): number | null {
  const daily = repeatSpec.match(/^daily@(\d{1,2}):(\d{2})$/i);
  if (daily) {
    const d = new Date(from);
    d.setDate(d.getDate() + 1);
    d.setHours(Number(daily[1]), Number(daily[2]), 0, 0);
    return d.getTime();
  }
  const every = repeatSpec.match(/^every@(.+)$/i);
  if (every) return parseWhen(every[1], from);
  return null;
}

export function startReminderScheduler(bot: Bot): () => void {
  const timer = setInterval(async () => {
    for (const r of state.dueReminders()) {
      try {
        if (r.kind === "task") {
          await bot.api.sendMessage(r.chat_id, `🤖 <b>مهمة مجدولة حان وقتها:</b>\n<code>${esc(r.text)}</code>`, {
            parse_mode: "HTML",
          });
          void runPrompt(bot, Number(r.chat_id), r.text);
        } else {
          const kb = new InlineKeyboard()
            .text("⏰ أجّل 10 د", "snooze:10m")
            .text("⏰ أجّل ساعة", "snooze:1h");
          await bot.api.sendMessage(r.chat_id, `⏰ <b>تذكير من ${esc(getBotName())}</b>\n${esc(r.text)}`, {
            parse_mode: "HTML",
            reply_markup: kb,
          });
        }
        if (r.repeat_spec) {
          const nxt = nextRepeatDue(r.repeat_spec);
          if (nxt) state.updateReminderDue(r.id, nxt);
          else state.deleteReminder(r.id);
        } else {
          state.deleteReminder(r.id);
        }
      } catch (e: any) {
        console.error("reminder send failed:", r.id, e?.message ?? e);
      }
    }
  }, 30_000);

  return () => clearInterval(timer);
}
