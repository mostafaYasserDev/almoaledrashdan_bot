import { cpus, freemem, loadavg, totalmem, uptime } from "node:os";
import { listTopProcesses } from "./deviceControl";
import { esc, truncate } from "./format";
import * as oc from "./oc";

async function runCmd(cmd: string[], cwd?: string): Promise<{ code: number; stdout: string }> {
  try {
    const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
    const out = await new Response(proc.stdout).text();
    const code = await proc.exited;
    return { code, stdout: out.trim() };
  } catch {
    return { code: 1, stdout: "" };
  }
}

export async function getSystemReport(): Promise<string> {
  const totalGb = totalmem() / 1024 ** 3;
  const freeGb = freemem() / 1024 ** 3;
  const usedGb = totalGb - freeGb;
  const memPct = Math.round((usedGb / totalGb) * 100);
  const [l1, l5, l15] = loadavg().map((n) => n.toFixed(2));
  const coreCount = cpus().length;
  const upHrs = Math.floor(uptime() / 3600);
  const upMins = Math.floor((uptime() % 3600) / 60);

  let diskInfo = "غير متاح";
  if (process.platform === "win32") {
    const drive = await runCmd([
      "powershell",
      "-NoProfile",
      "-Command",
      "$d = Get-PSDrive C; $u=[math]::Round($d.Used/1GB,1); $t=[math]::Round(($d.Used+$d.Free)/1GB,1); $p=[math]::Round(($d.Used/($d.Used+$d.Free))*100); \"$u GB / $t GB ($p%)\"",
    ]);
    if (drive.code === 0 && drive.stdout) diskInfo = drive.stdout;
  } else {
    const df = await runCmd(["df", "-h", "/"]);
    const dfLine = df.stdout.split("\n")[1] ?? "";
    const dfParts = dfLine.split(/\s+/);
    if (dfParts.length >= 5) diskInfo = `${dfParts[2]} / ${dfParts[1]} (${dfParts[4]})`;
  }

  const procs = await listTopProcesses(5).catch(() => []);
  const topProcs = procs
    .map((p) => `  • <code>${esc(p.name)} (${p.memMb} MB${p.cpu !== "—" ? ` • ${p.cpu}` : ""})</code>`)
    .join("\n");

  let ocStatus = "متوقف ❌";
  try {
    const s = await oc.svc();
    ocStatus = `شغّال ✅ (${esc(s.url)})`;
  } catch {}

  return [
    "<b>🖥️ صحة اللاب والنظام</b>",
    `• <b>المعالج:</b> ${coreCount} أنوية | الحمل: <code>${l1} / ${l5} / ${l15}</code>`,
    `• <b>الذاكرة (RAM):</b> ${usedGb.toFixed(1)} / ${totalGb.toFixed(1)} GB (${memPct}%)`,
    `• <b>القرص (/):</b> <code>${esc(diskInfo)}</code>`,
    `• <b>مدة التشغيل:</b> ${upHrs} س ${upMins} د`,
    `• <b>خدمة OpenCode:</b> ${ocStatus}`,
    topProcs ? `\n<b>أكثر العمليات استهلاكاً:</b>\n${topProcs}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export async function getGitDiffSummary(workdir: string): Promise<string> {
  const st = await runCmd(["git", "status", "--short"], workdir);
  if (st.code !== 0) return "⚠️ المجلد الحالي ليس مستودع Git.";
  if (!st.stdout) return "✅ مفيش أي تعديلات معلّقة في Git.";

  const stat = await runCmd(["git", "diff", "--stat"], workdir);
  const diff = await runCmd(["git", "diff", "--no-color"], workdir);
  const lines = [
    "<b>📝 ملخص تعديلات Git</b>",
    `<pre>${esc(truncate(st.stdout, 1000))}</pre>`,
  ];
  if (stat.stdout) {
    lines.push(`<b>الإحصائيات:</b>\n<pre>${esc(truncate(stat.stdout, 800))}</pre>`);
  }
  if (diff.stdout) {
    lines.push(`<b>التفاصيل:</b>\n<pre>${esc(truncate(diff.stdout, 1500))}</pre>`);
  }
  return lines.join("\n\n");
}
