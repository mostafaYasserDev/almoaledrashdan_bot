import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { HOME, TMP_DIR } from "./config";

async function tryRun(cmd: string[], env?: Record<string, string | undefined>): Promise<boolean> {
  try {
    const proc = Bun.spawn(cmd, {
      stdout: "ignore",
      stderr: "ignore",
      env: { ...process.env, ...env },
    });
    const code = await proc.exited;
    return code === 0;
  } catch {
    return false;
  }
}

async function tryPortalScreenshot(outPath: string, env: Record<string, string | undefined>): Promise<boolean> {
  if (!Bun.which("gdbus")) return false;
  let monitor: ReturnType<typeof Bun.spawn> | null = null;
  try {
    monitor = Bun.spawn(["gdbus", "monitor", "--session", "--dest", "org.freedesktop.portal.Desktop"], {
      stdout: "pipe",
      stderr: "ignore",
      env: { ...process.env, ...env },
    });

    const callProc = Bun.spawn(
      [
        "gdbus",
        "call",
        "--session",
        "--dest",
        "org.freedesktop.portal.Desktop",
        "--object-path",
        "/org/freedesktop/portal/desktop",
        "--method",
        "org.freedesktop.portal.Screenshot.Screenshot",
        "",
        "{'interactive': <false>}",
      ],
      { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } }
    );
    const callCode = await callProc.exited;
    if (callCode !== 0) return false;

    const uri = await new Promise<string | null>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }, 8_000);

      const reader = (monitor!.stdout as ReadableStream<Uint8Array>).getReader();
      const dec = new TextDecoder();
      let buf = "";
      (async () => {
        while (!settled) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value);
          const m = buf.match(/file:\/\/([^'"\s)]+)/);
          if (m) {
            settled = true;
            clearTimeout(timer);
            resolve(decodeURIComponent(m[1]));
            break;
          }
        }
      })().catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      });
    });

    if (uri && existsSync(uri) && statSync(uri).size > 0) {
      copyFileSync(uri, outPath);
      return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    try {
      monitor?.kill();
    } catch {}
  }
}

/** Capture a desktop screenshot to a temporary PNG file across Linux, macOS, and Windows. */
export async function takeScreenshot(): Promise<string> {
  mkdirSync(TMP_DIR, { recursive: true });
  const outPath = join(TMP_DIR, `shot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.png`);

  if (process.platform === "darwin") {
    const ok = await tryRun(["screencapture", "-x", outPath]);
    if (ok && existsSync(outPath) && statSync(outPath).size > 0) return outPath;
    throw new Error("تعذّر أخذ لقطة شاشة عبر screencapture — تأكد من منح صلاحية Screen Recording للطرفية.");
  }

  if (process.platform === "win32") {
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms,System.Drawing;",
      "$b = [System.Windows.Forms.SystemInformation]::VirtualScreen;",
      "$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height);",
      "$g = [System.Drawing.Graphics]::FromImage($bmp);",
      "$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size);",
      `$bmp.Save('${outPath.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png);`,
      "$g.Dispose(); $bmp.Dispose();",
    ].join(" ");
    const ok = await tryRun(["powershell", "-NoProfile", "-Command", ps]);
    if (ok && existsSync(outPath) && statSync(outPath).size > 0) return outPath;
    throw new Error("تعذّر أخذ لقطة شاشة على ويندوز.");
  }

  // Linux (Wayland / X11) — ensure display env vars exist even under systemd
  const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
  const displayEnv: Record<string, string | undefined> = {
    DISPLAY: process.env.DISPLAY || ":0",
    WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY || "wayland-0",
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`,
    XAUTHORITY: process.env.XAUTHORITY || join(HOME, ".Xauthority"),
    DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS || `unix:path=/run/user/${uid}/bus`,
  };

  const candidates: Array<{ bin: string; args: string[] }> = [
    { bin: "gnome-screenshot", args: ["-f", outPath] },
    { bin: "grim", args: [outPath] },
    { bin: "spectacle", args: ["-b", "-n", "-o", outPath] },
    { bin: "scrot", args: [outPath] },
    { bin: "xfce4-screenshooter", args: ["-f", "-s", outPath] },
    { bin: "import", args: ["-window", "root", `png:${outPath}`] },
  ];

  for (const c of candidates) {
    if (!Bun.which(c.bin)) continue;
    const ok = await tryRun([c.bin, ...c.args], displayEnv);
    if (ok && existsSync(outPath) && statSync(outPath).size > 0) return outPath;
  }

  // Fallback for GNOME/KDE Wayland via xdg-desktop-portal
  if (await tryPortalScreenshot(outPath, displayEnv)) {
    return outPath;
  }

  throw new Error(
    "تعذّر أخذ لقطة شاشة على Linux (Wayland قد يمنع التصوير الصامت في الخلفية) — جرّب تثبيت gnome-screenshot أو grim، أو قبول نافذة الإذن على الشاشة."
  );
}
