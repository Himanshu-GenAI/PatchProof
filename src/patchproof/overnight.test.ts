import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOvernightArgs, runOvernightPreflight } from "./overnight.ts";

describe("Overnight coordinator", () => {
  it("validates duration arguments and live mode separately", () => {
    expect(parseOvernightArgs(["--live", "--minutes", "15"])).toEqual({
      live: true,
      durationMs: 900_000,
      rehearsal: true,
    });
    expect(parseOvernightArgs(["--live", "--hours", "8"]).durationMs).toBe(28_800_000);
    expect(() => parseOvernightArgs(["--live"])).toThrow("minutes");
    expect(() => parseOvernightArgs(["--minutes", "0"])).toThrow("positive");
    expect(() => parseOvernightArgs(["--minutes", "1", "--hours", "1"])).toThrow("either");
  });

  it("returns a safe checklist without launching a code-writing session", async () => {
    const projectRoot = mkdtempSync(join(tmpdir(), "patchproof-preflight-"));
    const result = await runOvernightPreflight(projectRoot);
    expect(result.items.some((item) => item.name === "Evidence directory write access" && item.status === "PASS")).toBe(true);
    expect(result.items.some((item) => item.name === "SonarQube connectivity")).toBe(true);
    expect(result.checkedAt).toMatch(/T/);
  });
});
