import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEVELOPMENT_ENGINEER_CANDIDATE,
  assertIsolatedWorktree,
  changedFilesFromOutput,
  checkTirionAvailability,
  classifyTirionResult,
  engineerTaskId,
  runEngineerTask,
  unauthorizedChanges,
} from "./engineer.js";

const temporaryRoot = (): string => mkdtempSync(join(tmpdir(), "patchproof-engineer-test-"));

describe("Engineer safety contract", () => {
  it("builds a valid development maintenance task", () => {
    expect(DEVELOPMENT_ENGINEER_CANDIDATE.file).toBe("src/minicart/cart.ts");
    expect(DEVELOPMENT_ENGINEER_CANDIDATE.reasonForPriority).toContain("development-only");
  });

  it("detects a missing Tirion executable without starting a session", async () => {
    await expect(checkTirionAvailability("tirion-command-that-does-not-exist")).resolves.toMatchObject({
      available: false,
    });
  });

  it("classifies failed commands and timeouts", () => {
    expect(classifyTirionResult({ status: "failed", exitCode: 1, timedOut: false })).toBe("failure");
    expect(classifyTirionResult({ status: "timed_out", exitCode: 143, timedOut: true })).toBe("timeout");
    expect(classifyTirionResult({ status: "succeeded", exitCode: 0, timedOut: false })).toBe("success");
  });

  it("detects empty diffs and unauthorized files", () => {
    expect(changedFilesFromOutput("", "")).toEqual([]);
    expect(
      unauthorizedChanges(["src/minicart/cart.ts", "src/minicart/cart.test.ts"], "src/minicart/cart.ts"),
    ).toEqual(["src/minicart/cart.test.ts"]);
  });

  it("protects the main workspace from being used as a worktree", () => {
    const root = temporaryRoot();
    expect(() => assertIsolatedWorktree(root, root)).toThrow("main workspace");
    expect(() => assertIsolatedWorktree(root, resolve(root, ".worktrees", "task"))).not.toThrow();
  });

  it("records NO_ELIGIBLE_TASK without invoking Git or Tirion", async () => {
    const root = temporaryRoot();
    const result = await runEngineerTask(null, { projectRoot: root });
    expect(result.status).toBe("NO_ELIGIBLE_TASK");
    expect(result.attemptCount).toBe(0);
  });

  it("prevents duplicate completed task execution", async () => {
    const root = temporaryRoot();
    const evidenceDirectory = join(root, "evidence");
    const taskId = engineerTaskId(DEVELOPMENT_ENGINEER_CANDIDATE);
    mkdirSync(evidenceDirectory, { recursive: true });
    writeFileSync(
      join(evidenceDirectory, `${taskId}.json`),
      JSON.stringify({ taskId, status: "PROPOSED", changedFiles: [DEVELOPMENT_ENGINEER_CANDIDATE.file] }),
    );

    const result = await runEngineerTask(DEVELOPMENT_ENGINEER_CANDIDATE, {
      projectRoot: root,
      evidenceDirectory,
      git: async () => {
        throw new Error("duplicate task must not call Git");
      },
    });
    expect(result.status).toBe("DUPLICATE_SKIPPED");
  });

  it("does not repeat an incomplete isolated worktree", async () => {
    const root = temporaryRoot();
    const taskId = engineerTaskId(DEVELOPMENT_ENGINEER_CANDIDATE);
    mkdirSync(join(root, ".worktrees", taskId), { recursive: true });
    const result = await runEngineerTask(DEVELOPMENT_ENGINEER_CANDIDATE, {
      projectRoot: root,
      git: async (args) =>
        args[0] === "rev-parse"
          ? { stdout: "abc123\n", stderr: "", exitCode: 0 }
          : { stdout: "", stderr: "", exitCode: 0 },
    });
    expect(result.status).toBe("INCOMPLETE_WORKTREE");
  });
});
