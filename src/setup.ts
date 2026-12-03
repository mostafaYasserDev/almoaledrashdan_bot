import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const APP_DIR = resolve(import.meta.dir, "..");
const HOME = homedir();
const ENV_PATH = join(APP_DIR, ".env");
const HTML_PATH = join(import.meta.dir, "setup.html");
const PORT = Number(process.env.SETUP_PORT || 4321);

function sanitizeEnvVal(v: string): string {
  return v.replace(/[\r\n]/g, "").trim();
}

async function runCmd(cmd: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (e: any) {
    return { code: 1, stdout: "", stderr: String(e?.message ?? e) };
  }
}

async function setupSystemdAndStart(): Promise<{ ok: boolean; message: string }> {
  const bunBin = process.execPath;
  const serviceDir = join(HOME, ".config/systemd/user");
  const servicePath = join(serviceDir, "opencode-telegram.service");
  const logPath = join(APP_DIR, "bot.log");
  const pathEnv = `${join(HOME, ".bun/bin")}:/usr/local/bin:/usr/bin:/bin`;

  const unit = `[Unit]
Description=OpenCode Telegram Bot (Rashdan)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
ExecStart=${bunBin} run src/index.ts
Restart=always
RestartSec=3
Environment=PATH=${pathEnv}
StandardOutput=append:${logPath}
StandardError=append:${logPath}

[Install]
WantedBy=default.target
`;

  const hasSystemctl = (await runCmd(["which", "systemctl"])).code === 0;
  if (hasSystemctl) {
    mkdirSync(serviceDir, { recursive: true });
    writeFileSync(servicePath, unit, "utf8");
    const reload = await runCmd(["systemctl", "--user", "daemon-reload"]);
    if (reload.code === 0) {
      await runCmd(["systemctl", "--user", "enable", "opencode-telegram.service"]);
      const restart = await runCmd(["systemctl", "--user", "restart", "opencode-telegram.service"]);
      if (restart.code === 0) {
        const user = process.env.USER;
        if (user) await runCmd(["loginctl", "enable-linger", user]);
        const active = await runCmd(["systemctl", "--user", "is-active", "opencode-telegram.service"]);
        if (active.stdout === "active") {
          return { ok: true, message: "الخدمة نشطة وتعمل تلقائياً عند الإقلاع (systemd)" };
        }
      }
    }
  }

  // Fallback for environments without systemd --user (e.g. containers / macOS / WSL)
  try {
    const proc = Bun.spawn([bunBin, "run", "src/index.ts"], {
      cwd: APP_DIR,
      stdin: "ignore",
      stdout: Bun.file(logPath),
      stderr: Bun.file(logPath),
    });
    proc.unref();
    return { ok: true, message: "تم تشغيل البوت في الخلفية (بدون systemd)" };
  } catch (e: any) {
    return { ok: false, message: `تعذر تشغيل البوت: ${e?.message ?? e}` };
  }
}

const htmlContent = readFileSync(HTML_PATH, "utf8");

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);

    if (req.method === "GET" && url.pathname === "/") {
      return new Response(htmlContent, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (req.method === "GET" && url.pathname === "/api/status") {
      return Response.json({
        hasEnv: existsSync(ENV_PATH),
        defaultWorkdir: HOME,
      });
    }

    if (req.method === "POST" && url.pathname === "/api/verify-token") {
      const body = await req.json().catch(() => ({}));
      const token = sanitizeEnvVal(String(body.token ?? ""));
      if (!token) return Response.json({ ok: false, error: "التوكن مطلوب" }, { status: 400 });
      try {
        const res = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
          signal: AbortSignal.timeout(10_000),
        });
        const j: any = await res.json();
        if (!res.ok || !j?.ok || !j?.result) {
          return Response.json({ ok: false, error: "التوكن غير صالح أو مرفوض من تليجرام" }, { status: 400 });
        }
        return Response.json({ ok: true, bot: j.result });
      } catch {
        return Response.json({ ok: false, error: "تعذر الاتصال بسيرفر تليجرام" }, { status: 502 });
      }
    }

    if (req.method === "POST" && url.pathname === "/api/save") {
      const body = await req.json().catch(() => ({}));
      const token = sanitizeEnvVal(String(body.token ?? ""));
      const allowedUsers = sanitizeEnvVal(String(body.allowedUsers ?? ""));
      const groqKey = sanitizeEnvVal(String(body.groqKey ?? ""));
      const workdir = sanitizeEnvVal(String(body.workdir ?? "")) || HOME;
      const defaultModel = sanitizeEnvVal(String(body.defaultModel ?? "")) || "opencode/deepseek-v4.1-flash-free";
      const defaultAgent = sanitizeEnvVal(String(body.defaultAgent ?? "")) || "rashdan";

      if (!token) return Response.json({ ok: false, error: "توكن البوت مطلوب" }, { status: 400 });
      if (!allowedUsers || !/^\d+(\s*,\s*\d+)*$/.test(allowedUsers)) {
        return Response.json({ ok: false, error: "معرّف المستخدم غير صحيح" }, { status: 400 });
      }

      const envLines = [
        `TELEGRAM_BOT_TOKEN=${token}`,
        `ALLOWED_USERS=${allowedUsers}`,
        `WORKDIR=${workdir}`,
        `DEFAULT_MODEL=${defaultModel}`,
        `DEFAULT_AGENT=${defaultAgent}`,
      ];
      if (groqKey) envLines.push(`GROQ_API_KEY=${groqKey}`);

      writeFileSync(ENV_PATH, envLines.join("\n") + "\n", "utf8");
      chmodSync(ENV_PATH, 0o600);

      const svc = await setupSystemdAndStart();
      if (!svc.ok) {
        return Response.json({ ok: false, error: svc.message }, { status: 500 });
      }
      return Response.json({ ok: true, serviceMessage: svc.message });
    }

    return new Response("Not Found", { status: 404 });
  },
});

const setupUrl = `http://127.0.0.1:${server.port}`;
console.log(`\n✨ واجهة إعداد المعلم رشدان جاهزة على:\n   ${setupUrl}\n`);
console.log("اضغط Ctrl+C لإغلاق واجهة الإعداد بعد الانتهاء (البوت سيبقى يعمل في الخلفية).\n");
