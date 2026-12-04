import { existsSync, mkdirSync, statSync } from "node:fs";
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
  };

  const candidates: Array<{ bin: string; args: string[] }> = [
    { bin: "gnome-screenshot", args: ["-f", outPath] },
    { bin: "grim", args: [outPath] },
    { bin: "spectacle", args: ["-b", "-n", "-o", outPath] },
    { bin: "scrot", args: [outPath] },
    { bin: "xfce4-screenshooter", args: ["-f", "-s", outPath] },
    { bin: "import", args: ["-window", "root", outPath] },
  ];

  for (const c of candidates) {
    if (!Bun.which(c.bin)) continue;
    const ok = await tryRun([c.bin, ...c.args], displayEnv);
    if (ok && existsSync(outPath) && statSync(outPath).size > 0) return outPath;
  }

  throw new Error(
    "تعذّر أخذ لقطة شاشة على Linux — تأكد من تثبيت gnome-screenshot أو grim (Wayland) أو scrot (X11)."
  );
}
