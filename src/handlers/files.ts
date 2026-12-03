import { InlineKeyboard, InputFile, type Bot } from "grammy";
import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { CFG } from "../config";
import { esc, truncate } from "../format";
import { activeTurns, sessionChatCache, withChatLock } from "../runtime";
import * as oc from "../oc";
import * as state from "../state";

const dirCache = new Map<string, string>();
let dirSeq = 0;

function cacheDir(path: string): string {
  for (const [k, v] of dirCache) {
    if (v === path) return k;
  }
  if (dirCache.size > 200) dirCache.clear();
  const k = `d${++dirSeq}`;
  dirCache.set(k, path);
  return k;
}

export function buildFilesView(dirPath: string) {
  const entries = readdirSync(dirPath, { withFileTypes: true })
    .filter((e) => !e.name.startsWith("."))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .slice(0, 18);

  const kb = new InlineKeyboard();
  const parent = dirname(dirPath);
  const key = cacheDir(dirPath);
  if (parent !== dirPath) {
    kb.text("⬆️ للأعلى", `fdir:${cacheDir(parent)}`).text("📂 اعتمده كمجلد عمل", `fset:${key}`).row();
  }

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const full = join(dirPath, e.name);
    if (e.isDirectory()) {
      kb.text(`📁 ${truncate(e.name, 22)}`, `fdir:${cacheDir(full)}`);
    } else {
      kb.text(`📄 ${truncate(e.name, 22)}`, `fget:${cacheDir(full)}`);
    }
    if (i % 2 === 1) kb.row();
  }
  if (entries.length % 2 === 1) kb.row();

  kb.text("📌 احفظ كمفضلة", `fsave:${key}`).text("🔙 رجوع", "menu:sys");

  return {
    text: `📂 <b>المتصفح:</b> <code>${esc(dirPath)}</code>\nاضغط على مجلد للدخول أو ملف لتحميله:`,
    reply_markup: kb,
  };
}

export async function sendFileToChat(bot: Bot, chatId: number, rawPath: string, workdir: string) {
  const expanded = rawPath.replace(/^~(?=\/|$)/, process.env.HOME || "");
  const full = resolve(workdir, expanded);
  let st;
  try {
    st = statSync(full);
  } catch {
    return void (await bot.api.sendMessage(chatId, `⚠️ الملف غير موجود: <code>${esc(full)}</code>`, { parse_mode: "HTML" }));
  }
  if (st.isDirectory()) {
    return void (await bot.api.sendMessage(chatId, "⚠️ ده مجلد مش ملف؛ استخدم /files لتصفحه."));
  }
  if (st.size > 48 * 1024 * 1024) {
    return void (await bot.api.sendMessage(chatId, "⚠️ الملف أكبر من حد تليجرام (50MB)."));
  }
  await bot.api.sendDocument(chatId, new InputFile(full));
}

export function registerFiles(bot: Bot) {
  bot.command("files", async (ctx) => {
    const row = state.getChat(ctx.chat.id);
    const arg = (ctx.match ?? "").trim();
    const target = arg ? resolve(row?.workdir || CFG.workdir, arg.replace(/^~(?=\/|$)/, process.env.HOME || "")) : row?.workdir || CFG.workdir;
    try {
      const view = buildFilesView(target);
      await ctx.reply(view.text, { parse_mode: "HTML", reply_markup: view.reply_markup });
    } catch {
      await ctx.reply("⚠️ مقدرتش أفتح المجلد ده.");
    }
  });

  bot.command("get", async (ctx) => {
    const arg = (ctx.match ?? "").trim();
    if (!arg) return void (await ctx.reply("الصيغة: <code>/get path/to/file</code>", { parse_mode: "HTML" }));
    const row = state.getChat(ctx.chat.id);
    await sendFileToChat(bot, ctx.chat.id, arg, row?.workdir || CFG.workdir);
  });

  bot.command("bookmark", async (ctx) => {
    const raw = (ctx.match ?? "").trim();
    if (!raw) {
      const list = state.listBookmarks(ctx.chat.id);
      if (!list.length) {
        return void (await ctx.reply("مفيش مشاريع محفوظة. لحفظ مشروع:\n<code>/bookmark اسم /path/to/dir</code>", { parse_mode: "HTML" }));
      }
      const kb = new InlineKeyboard();
      for (const b of list) {
        kb.text(`📌 ${b.name}`, `bm:${b.name}`).row();
      }
      return void (await ctx.reply("<b>📌 المشاريع المحفوظة</b>\nاضغط للانتقال فوراً:", { parse_mode: "HTML", reply_markup: kb }));
    }
    const m = raw.match(/^(\S+)\s+(.+)$/);
    if (!m) return void (await ctx.reply("الصيغة: <code>/bookmark اسم /path/to/dir</code>", { parse_mode: "HTML" }));
    const path = m[2].trim().replace(/^~(?=\/|$)/, process.env.HOME || "");
    try {
      if (!statSync(path).isDirectory()) throw new Error();
    } catch {
      return void (await ctx.reply("⚠️ المسار مش مجلد صحيح."));
    }
    state.setBookmark(ctx.chat.id, m[1], path);
    await ctx.reply(`📌 تمام، حفظت <b>${esc(m[1])}</b> -> <code>${esc(path)}</code>`, { parse_mode: "HTML" });
  });

  bot.callbackQuery(/^fdir:(.+)$/, async (ctx) => {
    const p = dirCache.get(ctx.match[1]);
    if (!p) return void (await ctx.answerCallbackQuery("انتهت صلاحية القائمة، ابعت /files"));
    try {
      const view = buildFilesView(p);
      await ctx.editMessageText(view.text, { parse_mode: "HTML", reply_markup: view.reply_markup });
      await ctx.answerCallbackQuery();
    } catch {
      await ctx.answerCallbackQuery("⚠️ فشل فتح المجلد");
    }
  });

  bot.callbackQuery(/^fget:(.+)$/, async (ctx) => {
    const p = dirCache.get(ctx.match[1]);
    if (!p) return void (await ctx.answerCallbackQuery("انتهت صلاحية القائمة"));
    await ctx.answerCallbackQuery("📤 ببعت الملف…");
    await sendFileToChat(bot, ctx.chat!.id, p, "/");
  });

  bot.callbackQuery(/^fsave:(.+)$/, async (ctx) => {
    const p = dirCache.get(ctx.match[1]);
    if (!p) return void (await ctx.answerCallbackQuery("انتهت صلاحية القائمة"));
    const name = basename(p) || "root";
    state.setBookmark(ctx.chat!.id, name, p);
    await ctx.answerCallbackQuery(`📌 تم حفظ "${name}" في المفضلة`);
  });

  bot.callbackQuery(/^fset:(.+)$/, async (ctx) => {
    const p = dirCache.get(ctx.match[1]);
    if (!p) return void (await ctx.answerCallbackQuery("انتهت صلاحية القائمة"));
    await withChatLock(ctx.chat!.id, async () => {
      const row = state.getChat(ctx.chat!.id);
      if (row?.session_id && activeTurns.has(row.session_id)) {
        await oc.interruptSession(row.session_id).catch(() => {});
        await activeTurns.get(row.session_id)?.fail("تم تغيير مجلد العمل");
      }
      const s = await oc.createSession({
        directory: p,
        model: row?.model || CFG.defaultModel,
        agent: row?.agent || CFG.defaultAgent,
        title: `تليجرام ${ctx.chat!.id}`,
      });
      sessionChatCache.set(s.id, String(ctx.chat!.id));
      state.upsertChat(ctx.chat!.id, { workdir: p, session_id: s.id });
      await ctx.answerCallbackQuery("✅ تم التغيير");
      await ctx.editMessageText(`📂 تمام، مجلد العمل بقى:\n<code>${esc(p)}</code>`, { parse_mode: "HTML" });
    });
  });

  bot.callbackQuery(/^bm:(.+)$/, async (ctx) => {
    const b = state.listBookmarks(ctx.chat!.id).find((x) => x.name === ctx.match[1]);
    if (!b) return void (await ctx.answerCallbackQuery("غير موجود"));
    await withChatLock(ctx.chat!.id, async () => {
      const row = state.getChat(ctx.chat!.id);
      const s = await oc.createSession({
        directory: b.path,
        model: row?.model || CFG.defaultModel,
        agent: row?.agent || CFG.defaultAgent,
        title: `تليجرام ${ctx.chat!.id}`,
      });
      sessionChatCache.set(s.id, String(ctx.chat!.id));
      state.upsertChat(ctx.chat!.id, { workdir: b.path, session_id: s.id });
      await ctx.answerCallbackQuery("✅");
      await ctx.editMessageText(`📌 انتقلنا لمشروع <b>${esc(b.name)}</b>:\n<code>${esc(b.path)}</code>`, {
        parse_mode: "HTML",
      });
    });
  });
}
