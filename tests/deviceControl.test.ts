import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findFiles, killProcessByPid } from "../src/deviceControl";

describe("deviceControl", () => {
  test("findFiles locates matching files case-insensitively", () => {
    const dir = mkdtempSync(join(tmpdir(), "dc-find-"));
    try {
      writeFileSync(join(dir, "DC_Unique_Report_XYZ.pdf"), "pdf");
      writeFileSync(join(dir, "notes.txt"), "txt");
      const hits = findFiles("dc_unique_report_xyz", dir, 5);
      expect(hits.length).toBe(1);
      expect(hits[0]).toContain("DC_Unique_Report_XYZ.pdf");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("killProcessByPid rejects invalid or self PID", async () => {
    await expect(killProcessByPid(0)).rejects.toThrow();
    await expect(killProcessByPid(process.pid)).rejects.toThrow();
  });
});
