import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  compareMiniCartBehaviour,
  compareValues,
  parseComparisonProgress,
  validateComparisonProgress,
  parseTestResult,
  validatePatchPaths,
  verifySavedEngineerTask,
} from "./verifier.js";

const temporaryRoot = (): string => mkdtempSync(join(tmpdir(), "patchproof-verifier-test-"));

const validPatch = "diff --git a/src/minicart/cart.ts b/src/minicart/cart.ts\n";

describe("Verifier", () => {
  it("accepts a behavior-preserving implementation comparison", async () => {
    const file = join(process.cwd(), "src", "minicart", "cart.ts");
    const result = await compareMiniCartBehaviour(file, file, "test-task", "test-revision", 25, 7);
    expect(result.comparisonCount).toBeGreaterThanOrEqual(25);
    expect(result.mismatches.length).toBe(0);
  });

  it("rejects the controlled delivery boundary regression at ₹1000", () => {
    const original = 0;
    const controlledDefect = 1000 > 1000 ? 0 : 80;
    const mismatch = compareValues(
      "calculateDeliveryCharge",
      1000,
      original,
      controlledDefect,
      "test-revision",
      "negative-test-task",
    );
    expect(mismatch?.reason).toContain("different values");
    expect(mismatch?.expected).toBe(0);
    expect(mismatch?.actual).toBe(80);
  });

  it("skips saved comparison positions before evaluating either implementation", async () => {
    const file = join(process.cwd(), "src", "minicart", "cart.ts");
    const result = await compareMiniCartBehaviour(file, file, "resume-test", "resume-revision", 1_000, 7, {
      checkpointVersion: 1,
      taskId: "resume-test",
      patchIdentity: "patch",
      verificationConfig: { version: "verifier-v2", comparisonCount: 1_000, seed: 7, timeoutMs: 1_000 },
      nextComparisonIndex: 500,
      mismatches: [],
      evaluatedComparisonCount: 500,
    });
    expect(result.comparisonCount).toBeGreaterThanOrEqual(1_000);
    expect(result.evaluatedComparisonCount).toBe(result.comparisonCount);
    expect(result.processEvaluatedComparisonCount).toBe(result.comparisonCount - 500);
    expect(result.firstEvaluatedComparisonIndex).toBe(500);
    expect(result.repeatedCompletedOperations).toBe(0);
    expect(result.inputTrace?.[0].startIndex).toBe(500);
    expect(result.inputTrace?.at(-1)?.endIndex).toBe(result.comparisonCount - 1);
  });

  it("rejects corrupted and incompatible recovery checkpoints", () => {
    expect(() => parseComparisonProgress("{not-json")).toThrow("corrupted");
    const config = { version: "verifier-v2" as const, comparisonCount: 1_000, seed: 7, timeoutMs: 1_000 };
    const progress = { checkpointVersion: 1 as const, taskId: "task", patchIdentity: "patch", verificationConfig: config, nextComparisonIndex: 500, mismatches: [] };
    expect(() => validateComparisonProgress(progress, "other-task", "patch", config)).toThrow("incompatible");
    expect(() => validateComparisonProgress(progress, "task", "patch", { ...config, seed: 8 })).toThrow("incompatible");
  });

  it("rejects unauthorized and malformed patch paths", () => {
    expect(validatePatchPaths(validPatch, "src/minicart/cart.ts")).toEqual(["src/minicart/cart.ts"]);
    expect(() => validatePatchPaths("diff --git a/package.json b/package.json\n", "src/minicart/cart.ts")).toThrow();
    expect(() => validatePatchPaths("diff --git a/src/minicart/cart.ts b/src/../package.json\n", "src/minicart/cart.ts")).toThrow();
  });

  it("returns INCONCLUSIVE when Engineer evidence is missing", async () => {
    const root = temporaryRoot();
    const result = await verifySavedEngineerTask({
      projectRoot: root,
      taskId: "missing-task",
      source: "development",
      comparisonCount: 10,
    });
    expect(result.finalVerdict).toBe("INCONCLUSIVE");
    expect(result.error).toContain("Engineer evidence is missing");
  });

  it("returns PATCH_APPLICATION_FAILED when the saved patch is missing", async () => {
    const root = temporaryRoot();
    const evidenceDirectory = join(root, "storage", "engineer-development");
    mkdirSync(evidenceDirectory, { recursive: true });
    writeFileSync(
      join(evidenceDirectory, "task.json"),
      JSON.stringify({
        taskId: "task",
        source: "development",
        originalCommit: "abc123",
        targetFile: "src/minicart/cart.ts",
        status: "PROPOSED",
      }),
    );
    const result = await verifySavedEngineerTask({ projectRoot: root, taskId: "task", source: "development" });
    expect(result.finalVerdict).toBe("PATCH_APPLICATION_FAILED");
  });

  it("does not repeat completed verification", async () => {
    const root = temporaryRoot();
    const outputDirectory = join(root, "storage", "verifier-development");
    mkdirSync(outputDirectory, { recursive: true });
    const engineerDirectory = join(root, "storage", "engineer-development");
    mkdirSync(engineerDirectory, { recursive: true });
    writeFileSync(
      join(engineerDirectory, "done.json"),
      JSON.stringify({ taskId: "done", originalCommit: "abc", status: "PROPOSED", targetFile: "src/minicart/cart.ts" }),
    );
    const patch = "diff --git a/src/minicart/cart.ts b/src/minicart/cart.ts\n";
    writeFileSync(join(root, "storage", "engineer-development", "done.patch"), patch);
    writeFileSync(
      join(outputDirectory, "done.json"),
      JSON.stringify({ taskId: "done", originalCommit: "abc", patchIdentity: createHash("sha256").update(patch).digest("hex"), verificationConfig: { version: "verifier-v2", comparisonCount: 10000, seed: 20261221, timeoutMs: 120000 }, source: "development", finalVerdict: "PASSED_LOCAL_CHECKS" }),
    );
    const result = await verifySavedEngineerTask({ projectRoot: root, taskId: "done", source: "development" });
    expect(result.duplicateSkipped).toBe(true);
    expect(result.finalVerdict).toBe("PASSED_LOCAL_CHECKS");
  });

  it("records baseline failures without blaming the proposed patch", () => {
    const result = parseTestResult(false, "Tests 0 failed\n", 12);
    expect(result.passed).toBe(false);
    expect(result.durationMs).toBe(12);
  });
});
