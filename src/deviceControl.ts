import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { CFG, HOME } from "./config";

export type ProcessInfo = {
  pid: number;
  name: string;
  memMb: number;
  cpu: string;
};

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".cache",
  ".npm",
  ".bun",
  ".local",
  "dist",
  "build",
  "__pycache__",
  "Library",
  "AppData",
]);

/** Cross-platform recursive file search (newest matches first). */
export function findFiles(query: string, rootDir = CFG.workdir, limit = 10): string[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];

  const matches: Array<{ path: string; mtime: number }> = [];
  const seen = new Set<string>();

  const walk = (dir: string, depth: number) => {
    if (depth > 5 || matches.length >= limit * 4) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith(".") && ent.name !== ".env") continue;
      if (SKIP_DIRS.has(ent.name)) continue;
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.toLowerCase().includes(needle)) {
        if (seen.has(full)) continue;
        seen.add(full);
        try {
          matches.push({ path: full, mtime: statSync(full).mtimeMs });
        } catch {
          matches.push({ path: full, mtime: 0 });
        }
      }
    }
  };

  walk(rootDir, 0);
  if (matches.length < limit && rootDir !== HOME) {
    for (const sub of ["Desktop", "Documents", "Downloads", "Pictures", "Videos"]) {
      const p = join(HOME, sub);
      if (existsSync(p)) walk(p, 0);
    }
  }

  return matches
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, limit)
    .map((m) => m.path);
}

/** Cross-platform top processes sorted by memory usage. */
export async function listTopProcesses(limit = 8): Promise<ProcessInfo[]> {
  if (process.platform === "win32") {
    const ps = `Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First ${limit} Id,ProcessName,@{N='MemMB';E={[math]::Round($_.WorkingSet64/1MB,1)}} | ConvertTo-Json`;
    const proc = Bun.spawn(["powershell", "-NoProfile", "-Command", ps], { stdout: "pipe", stderr: "pipe" });
    const [code, out] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    if (code !== 0 || !out.trim()) throw new Error("تعذّر قراءة قائمة العمليات على ويندوز");
    const parsed = JSON.parse(out);
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    return arr.map((p: any) => ({
      pid: Number(p.Id),
      name: String(p.ProcessName || "unknown"),
      memMb: Number(p.MemMB || 0),
      cpu: "—",
    }));
  }

  const args =
    process.platform === "darwin"
      ? ["ps", "-Amcwwwxo", "pid=,comm=,%cpu=,rss="]
      : ["ps", "-eo", "pid=,comm=,%cpu=,rss=", "--sort=-rss"];

  const proc = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (code !== 0) throw new Error(err.trim() || "تعذّر قراءة قائمة العمليات");

  const rows: ProcessInfo[] = [];
  for (const line of out.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(.+?)\s+([\d.]+)\s+(\d+)$/);
    if (!m) continue;
    rows.push({
      pid: Number(m[1]),
      name: m[2].trim(),
      cpu: `${m[3]}%`,
      memMb: Math.round((Number(m[4]) / 1024) * 10) / 10,
    });
    if (rows.length >= limit) break;
  }
  return rows;
}

export async function killProcessByPid(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) {
    throw new Error("معرّف العملية غير صالح أو محمي.");
  }
  if (process.platform === "win32") {
    const proc = Bun.spawn(["taskkill", "/PID", String(pid), "/F"], { stdout: "ignore", stderr: "pipe" });
    const code = await proc.exited;
    if (code !== 0) {
      const err = await new Response(proc.stderr).text();
      throw new Error(err.trim() || `فشل إيقاف العملية ${pid}`);
    }
    return;
  }
  process.kill(pid, "SIGTERM");
}

/** Open a URL, file, or application on the user's desktop (Linux / macOS / Windows). */
export async function openTargetOnDevice(target: string): Promise<void> {
  const clean = target.trim();
  if (!clean) throw new Error("يرجى تحديد الرابط أو اسم/مسار البرنامج.");

  const expanded = /^https?:\/\//i.test(clean) ? clean : clean.replace(/^~(?=\/|$|\\)/, HOME);

  if (process.platform === "win32") {
    const proc = Bun.spawn(["powershell", "-NoProfile", "-Command", `Start-Process '${expanded.replace(/'/g, "''")}'`], {
      stdout: "ignore",
      stderr: "pipe",
    });
    const code = await proc.exited;
    if (code !== 0) throw new Error((await new Response(proc.stderr).text()).trim() || "تعذّر الفتح على ويندوز");
    return;
  }

  if (process.platform === "darwin") {
    const proc = Bun.spawn(["open", expanded], { stdout: "ignore", stderr: "pipe" });
    const code = await proc.exited;
    if (code !== 0) throw new Error((await new Response(proc.stderr).text()).trim() || "تعذّر الفتح على macOS");
    return;
  }

  const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
  const proc = Bun.spawn(["xdg-open", expanded], {
    stdout: "ignore",
    stderr: "pipe",
    env: {
      ...process.env,
      DISPLAY: process.env.DISPLAY || ":0",
      WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY || "wayland-0",
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`,
      DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS || `unix:path=/run/user/${uid}/bus`,
    },
  });
  const code = await proc.exited;
  if (code !== 0) throw new Error((await new Response(proc.stderr).text()).trim() || "تعذّر الفتح على Linux");
}
