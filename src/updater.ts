import { existsSync } from "node:fs";
import { join } from "node:path";
import { APP_DIR, HOME } from "./config";

export type UpdateCheckResult = {
  behind: number;
  commits: string[];
  currentSha: string;
  remoteSha: string;
  lastCommit: string;
};

async function runCmd(args: string[], cwd = APP_DIR): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(args, { cwd, stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code, stdout: stdout.trim(), stderr: stderr.trim() };
}

export async function checkForUpdates(): Promise<UpdateCheckResult> {
  const fetchRes = await runCmd(["git", "fetch", "origin", "main", "--quiet"]);
  if (fetchRes.code !== 0) {
    throw new Error(fetchRes.stderr || "تعذّر الاتصال بـ GitHub");
  }
  const cur = await runCmd(["git", "rev-parse", "--short", "HEAD"]);
  const rem = await runCmd(["git", "rev-parse", "--short", "origin/main"]);
  const lastRes = await runCmd(["git", "log", "-1", "--pretty=format:%h — %s"]);
  const countRes = await runCmd(["git", "rev-list", "--count", "HEAD..origin/main"]);
  const behind = Number(countRes.stdout) || 0;
  let commits: string[] = [];
  if (behind > 0) {
    const logRes = await runCmd(["git", "log", "--pretty=format:%h • %s", "-n", "8", "HEAD..origin/main"]);
    commits = logRes.stdout ? logRes.stdout.split("\n").filter(Boolean) : [];
  }
  return {
    behind,
    commits,
    currentSha: cur.stdout,
    remoteSha: rem.stdout,
    lastCommit: lastRes.stdout,
  };
}

export async function applyUpdate(): Promise<{ ok: boolean; output: string }> {
  const pull = await runCmd(["git", "pull", "--ff-only", "origin", "main"]);
  if (pull.code !== 0) {
    return {
      ok: false,
      output: pull.stderr || pull.stdout || "فشل سحب التحديثات (ربما توجد تعديلات محلية غير محفوظة)",
    };
  }
  const bunBin = Bun.which("bun") || process.execPath;
  const install = await runCmd([bunBin, "install"]);
  if (install.code !== 0) {
    return { ok: false, output: install.stderr || "فشل تثبيت الحزم بعد التحديث" };
  }
  return { ok: true, output: pull.stdout || "تم التحديث بنجاح." };
}

export function spawnDetachedBot() {
  const logPath = join(APP_DIR, "bot.log");
  const bunBin = Bun.which("bun") || process.execPath;
  const proc = Bun.spawn([bunBin, "run", "src/index.ts"], {
    cwd: APP_DIR,
    stdin: "ignore",
    stdout: Bun.file(logPath),
    stderr: Bun.file(logPath),
    detached: true,
  } as any);
  proc.unref();
}

export async function relaunchBot(cleanup?: () => Promise<void>) {
  if (cleanup) {
    await cleanup().catch(() => {});
  }
  try {
    if (process.platform === "linux" && process.env.INVOCATION_ID) {
      Bun.spawn(["systemctl", "--user", "restart", "opencode-telegram.service"], {
        stdout: "ignore",
        stderr: "ignore",
        stdin: "ignore",
      });
      setTimeout(() => process.exit(0), 400);
      return;
    }
    if (process.platform === "darwin") {
      const plistPath = join(HOME, "Library/LaunchAgents/com.rashdan.bot.plist");
      if (existsSync(plistPath)) {
        const uid = typeof process.getuid === "function" ? process.getuid() : 501;
        Bun.spawn(["launchctl", "kickstart", "-k", `gui/${uid}/com.rashdan.bot`], {
          stdout: "ignore",
          stderr: "ignore",
          stdin: "ignore",
        });
        setTimeout(() => process.exit(0), 400);
        return;
      }
    }
  } catch {}

  // Windows, or manual terminal execution on Linux/macOS: spawn a fresh detached instance
  spawnDetachedBot();
  setTimeout(() => process.exit(0), 300);
}

export function scheduleServiceRestart(cleanup?: () => Promise<void>) {
  setTimeout(() => {
    void relaunchBot(cleanup);
  }, 800);
}
