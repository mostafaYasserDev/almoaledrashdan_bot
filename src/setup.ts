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

function findOpenCode(): string | null {
  const candidates =
    process.platform === "win32"
      ? [
          join(HOME, ".opencode/bin/opencode.exe"),
          join(HOME, ".opencode/bin/opencode.cmd"),
          join(HOME, ".bun/bin/opencode.exe"),
          join(process.env.APPDATA || "", "npm/opencode.cmd"),
          join(process.env.LOCALAPPDATA || "", "Programs/OpenCode/opencode.exe"),
        ]
      : [
          join(HOME, ".opencode/bin/opencode"),
          join(HOME, ".bun/bin/opencode"),
          join(HOME, ".local/bin/opencode"),
          "/usr/local/bin/opencode",
          "/opt/homebrew/bin/opencode",
          "/opt/OpenCode/opencode",
        ];
  for (const p of candidates) {
    if (p && existsSync(p)) return p;
  }
  return Bun.which("opencode") || null;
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

async function setupAutoStartAndRun(): Promise<{ ok: boolean; message: string }> {
  const bunBin = process.execPath;
  const logPath = join(APP_DIR, "bot.log");

  // 1. Windows: Startup VBS script + Scheduled Task + detached background run
  if (process.platform === "win32") {
    try {
      const startupDir = join(
        process.env.APPDATA || join(HOME, "AppData/Roaming"),
        "Microsoft/Windows/Start Menu/Programs/Startup"
      );
      mkdirSync(startupDir, { recursive: true });
      const vbsPath = join(startupDir, "OpenCodeTelegramBot.vbs");
      const vbs = `Set WshShell = CreateObject("WScript.Shell")\nWshShell.CurrentDirectory = "${APP_DIR.replace(/\\/g, "\\\\")}"\nWshShell.Run "cmd /c """"${bunBin.replace(/\\/g, "\\\\")}"" run src/index.ts >> bot.log 2>&1""", 0, False\n`;
      writeFileSync(vbsPath, vbs, "utf8");
      await runCmd([
        "schtasks",
        "/Create",
        "/F",
        "/TN",
        "OpenCodeTelegramBot",
        "/SC",
        "ONLOGON",
        "/TR",
        `wscript.exe "${vbsPath}"`,
      ]);
      const proc = Bun.spawn([bunBin, "run", "src/index.ts"], {
        cwd: APP_DIR,
        stdin: "ignore",
        stdout: Bun.file(logPath),
        stderr: Bun.file(logPath),
        detached: true,
      } as any);
      proc.unref();
      return { ok: true, message: "تم التشغيل وإضافة البوت لبدء التشغيل التلقائي في ويندوز" };
    } catch (e: any) {
      return { ok: false, message: `تعذر الإعداد على ويندوز: ${e?.message ?? e}` };
    }
  }

  // 2. macOS: launchd LaunchAgent
  if (process.platform === "darwin") {
    try {
      const agentsDir = join(HOME, "Library/LaunchAgents");
      mkdirSync(agentsDir, { recursive: true });
      const plistPath = join(agentsDir, "com.rashdan.bot.plist");
      const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.rashdan.bot</string>
  <key>ProgramArguments</key>
  <array>
    <string>${bunBin}</string>
    <string>run</string>
    <string>src/index.ts</string>
  </array>
  <key>WorkingDirectory</key><string>${APP_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${join(HOME, ".bun/bin")}:${join(HOME, ".opencode/bin")}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${logPath}</string>
  <key>StandardErrorPath</key><string>${logPath}</string>
</dict>
</plist>`;
      writeFileSync(plistPath, plist, "utf8");
      await runCmd(["launchctl", "unload", plistPath]);
      const loaded = await runCmd(["launchctl", "load", "-w", plistPath]);
      if (loaded.code === 0) {
        return { ok: true, message: "الخدمة نشطة وتعمل تلقائياً عند الإقلاع (macOS launchd)" };
      }
    } catch {}
  }

  // 3. Linux: systemd --user
  if (process.platform === "linux") {
    const serviceDir = join(HOME, ".config/systemd/user");
    const servicePath = join(serviceDir, "opencode-telegram.service");
    const pathEnv = `${join(HOME, ".bun/bin")}:${join(HOME, ".opencode/bin")}:/usr/local/bin:/usr/bin:/bin`;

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
  }

  // Fallback
  try {
    const proc = Bun.spawn([bunBin, "run", "src/index.ts"], {
      cwd: APP_DIR,
      stdin: "ignore",
      stdout: Bun.file(logPath),
      stderr: Bun.file(logPath),
    });
    proc.unref();
    return { ok: true, message: "تم تشغيل البوت في الخلفية" };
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
        platform: process.platform,
        hasBun: true,
        hasOpenCode: Boolean(findOpenCode()),
      });
    }

    if (req.method === "POST" && url.pathname === "/api/install-opencode") {
      const res =
        process.platform === "win32"
          ? await runCmd([process.execPath, "install", "-g", "opencode-ai"])
          : await runCmd(["bash", "-lc", "curl -fsSL https://opencode.ai/install | bash || bun install -g opencode-ai"]);
      const found = Boolean(findOpenCode());
      return Response.json({ ok: found || res.code === 0, hasOpenCode: found });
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

    if (req.method === "POST" && url.pathname === "/api/verify-groq") {
      const body = await req.json().catch(() => ({}));
      const groqKey = sanitizeEnvVal(String(body.groqKey ?? ""));
      const geminiKey = sanitizeEnvVal(String(body.geminiKey ?? ""));
      if (!groqKey) return Response.json({ ok: false, error: "أدخل مفتاح Groq أولاً" }, { status: 400 });
      try {
        const res = await fetch("https://api.groq.com/openai/v1/models", {
          headers: { Authorization: `Bearer ${groqKey}` },
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) {
          return Response.json({ ok: false, error: "مفتاح Groq غير صالح أو منتهي" }, { status: 400 });
        }
        return Response.json({ ok: true });
      } catch {
        return Response.json({ ok: false, error: "تعذر الاتصال بـ Groq" }, { status: 502 });
      }
    }

    if (req.method === "POST" && url.pathname === "/api/save") {
      const body = await req.json().catch(() => ({}));
      const token = sanitizeEnvVal(String(body.token ?? ""));
      const botName = sanitizeEnvVal(String(body.botName ?? ""));
      const ownerName = sanitizeEnvVal(String(body.ownerName ?? "")) || "صاحب البوت";
      const persona =
        sanitizeEnvVal(String(body.persona ?? "")) ||
        "ودود وعملي يمزج بين الفصحى البسيطة واللهجة اللطيفة";
      const allowedUsers = sanitizeEnvVal(String(body.allowedUsers ?? ""));
      const groqKey = sanitizeEnvVal(String(body.groqKey ?? ""));
      const geminiKey = sanitizeEnvVal(String(body.geminiKey ?? ""));
      const workdir = sanitizeEnvVal(String(body.workdir ?? "")) || HOME;
      const defaultModel = sanitizeEnvVal(String(body.defaultModel ?? "")) || "opencode/deepseek-v4.1-flash-free";
      const defaultAgent = sanitizeEnvVal(String(body.defaultAgent ?? "")) || "assistant";

      if (!token) return Response.json({ ok: false, error: "توكن البوت مطلوب" }, { status: 400 });
      if (!allowedUsers || !/^\d+(\s*,\s*\d+)*$/.test(allowedUsers)) {
        return Response.json({ ok: false, error: "معرّف المستخدم غير صحيح" }, { status: 400 });
      }

      const envLines = [
        `TELEGRAM_BOT_TOKEN=${token}`,
        `ALLOWED_USERS=${allowedUsers}`,
        `OWNER_NAME=${ownerName}`,
        `BOT_PERSONA=${persona}`,
        `WORKDIR=${workdir}`,
        `DEFAULT_MODEL=${defaultModel}`,
        `DEFAULT_AGENT=${defaultAgent}`,
      ];
      if (botName) envLines.push(`BOT_NAME=${botName}`);
      if (groqKey) envLines.push(`GROQ_API_KEY=${groqKey}`);
      if (geminiKey) envLines.push(`GEMINI_API_KEY=${geminiKey}`);

      writeFileSync(ENV_PATH, envLines.join("\n") + "\n", "utf8");
      if (process.platform !== "win32") {
        chmodSync(ENV_PATH, 0o600);
      }

      // Generate customizable OpenCode agent file for this user's bot
      try {
        const agentsDir = join(HOME, ".config/opencode/agents");
        mkdirSync(agentsDir, { recursive: true });
        const agentFile = join(agentsDir, `${defaultAgent}.md`);
        if (!existsSync(agentFile)) {
          const displayBot = botName || "المساعد";
          const agentPrompt = `---\ndescription: ${displayBot} — مساعد شخصي ذكي عبر تليجرام\nmode: primary\npermissions:\n  - action: shell\n    resource: "rm *"\n    effect: ask\n  - action: shell\n    resource: "sudo *"\n    effect: ask\n  - action: read\n    resource: "*.env"\n    effect: ask\n---\n\nأنت «${displayBot}»، مساعد شخصي ذكي تعمل على جهاز ${ownerName}.\nأسلوبك: ${persona}.\nتحدث دائماً بالعربية، وكن مختصراً وعملياً، ونفّذ المطلوب فعلياً على الجهاز.\n`;
          writeFileSync(agentFile, agentPrompt, "utf8");
        }
      } catch {}

      const svc = await setupAutoStartAndRun();
      if (!svc.ok) {
        return Response.json({ ok: false, error: svc.message }, { status: 500 });
      }
      return Response.json({ ok: true, serviceMessage: svc.message });
    }

    return new Response("Not Found", { status: 404 });
  },
});

const setupUrl = `http://127.0.0.1:${server.port}`;
console.log(`\n✨ واجهة إعداد بوت تليجرام جاهزة على:\n   ${setupUrl}\n`);
console.log("اضغط Ctrl+C لإغلاق واجهة الإعداد بعد الانتهاء (البوت سيبقى يعمل في الخلفية).\n");
