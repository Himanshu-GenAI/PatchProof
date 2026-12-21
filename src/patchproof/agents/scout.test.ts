import { describe, expect, it } from "vitest";
import {
  isSuitableMiniCartSourceFile,
  selectPatchCandidate,
} from "./scout.js";
import type { SonarIssue } from "../types.js";

const issue = (overrides: Partial<SonarIssue> = {}): SonarIssue => ({
  key: "issue-1",
  rule: "typescript:S3776",
  severity: "MAJOR",
  component: "minicart:src/minicart/cart.ts",
  line: 12,
  message: "Reduce this function's complexity",
  type: "CODE_SMELL",
  ...overrides,
});

describe("selectPatchCandidate", () => {
  it("prioritizes eligible source context instead of severity alone", () => {
    const candidate = selectPatchCandidate([
      issue({
        key: "outside-source",
        severity: "BLOCKER",
        component: "minicart:src/config.ts",
        message: "Critical configuration issue",
      }),
      issue({ key: "safe-maintenance", severity: "MAJOR" }),
    ]);

    expect(candidate?.id).toBe("safe-maintenance");
    expect(candidate?.reasonForPriority).toContain("eligible MiniCart source file");
  });

  it("returns null for an empty issue list", () => {
    expect(selectPatchCandidate([])).toBeNull();
  });

  it("does not select an issue whose fingerprint was already attempted", () => {
    const first = selectPatchCandidate([issue()]);
    expect(first).not.toBeNull();

    expect(selectPatchCandidate([issue()], new Set([first!.fingerprint]))).toBeNull();
  });

  it("rejects sensitive files and high-risk issue types", () => {
    expect(
      selectPatchCandidate([
        issue({
          key: "secret-file",
          component: "minicart:src/minicart/password-helper.ts",
        }),
        issue({
          key: "security-hotspot",
          type: "SECURITY_HOTSPOT",
        }),
      ]),
    ).toBeNull();
  });

  it("accepts only non-test TypeScript implementation files in src/minicart", () => {
    expect(isSuitableMiniCartSourceFile("src/minicart/cart.ts")).toBe(true);
    expect(isSuitableMiniCartSourceFile("src/minicart/cart.test.ts")).toBe(false);
    expect(isSuitableMiniCartSourceFile("src/other/cart.ts")).toBe(false);
    expect(isSuitableMiniCartSourceFile("src\\minicart\\cart.ts")).toBe(true);
  });
});
