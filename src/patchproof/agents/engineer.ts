import { createHash } from "node:crypto";
import { execFile as execFileCallback } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import {
  CommandSubagentRunner,
  LocalSandbox,
  createShellSubagentProfile,
  type SubagentRunResult,
} from "@future-agi/omega-core";
import { isSuitableMiniCartSourceFile } from "./scout.ts";
import type { PatchCandidate } from "../types.ts";

const execFile = promisify(execFileCallback);

export type EngineerStatus =
  | "NO_ELIGIBLE_TASK"
  | "DUPLICATE_SKIPPED"
  | "INCOMPLETE_WORKTREE"
  | "PROPOSED"
  | "NO_CHANGE"
  | "UNAUTHORIZED_CHANGES"
  | "FAILED"
  | "TIMED_OUT";

export type EngineerEvidence = {
  taskId: string;
  source: "live" | "development";
  originalCommit?: string;
  sourceIssueId?: string;
  targetFile?: string;
  startedAt: string;
  endedAt: string;
  tirionStatus?: string;
  tirionExitCode?: number;
  changedFiles: string[];
  unauthorizedFiles?: string[];
  patchPath?: string;
  sanitizedDiff?: string;
  changeSummary?: string;
  attemptCount: number;
  verificationStatus: "awaiting_verification" | "not_run";
  status: EngineerStatus;
  worktreePath?: string;
  error?: string;
};

export type EngineerRunOptions = {
  projectRoot?: string;
  source?: "live" | "development";
  tirionPath?: string;
  timeoutSeconds?: number;
  maxAttempts?: number;
  evidenceDirectory?: string;
  runTirion?: (input: {
    prompt: string;
    worktreePath: string;
    tirionPath: string;
    timeoutSeconds: number;
    protectedPaths: string[];
  }) => Promise<SubagentRunResult>;
  git?: (args: string[], cwd: string) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
};

export const DEVELOPMENT_ENGINEER_CANDIDATE: PatchCandidate = {
  id: "development-readability-001",
  fingerprint: "development|src/minicart/cart.ts|readable-discount-total",
  rule: "development-only",
  severity: "INFO",
  file: "src/minicart/cart.ts",
  line: 100,
  message: "Improve readability of the shopping-cart discount calculation without changing results.",
  priorityScore: 0,
  reasonForPriority: "explicit development-only task; not a SonarQube finding",
  acceptanceCriteria: [
    "Preserve every existing MiniCart calculation and public return value.",
    "Only modify src/minicart/cart.ts.",
    "Do not modify tests, package files, configuration, or credentials.",
  ],
};

const defaultGit = async (args: string[], cwd: string) => {
  try {
    const result = await execFile("git", args, { cwd, encoding: "utf8" });
    return { stdout: result.stdout, stderr: result.stderr, exitCode: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number };
    return {
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
      exitCode: typeof failure.code === "number" ? failure.code : 1,
    };
  }
};

const writeJsonAtomically = (filePath: string, value: unknown): void => {
  mkdirSync(dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(temporaryPath, filePath);
};

export const engineerTaskId = (candidate: PatchCandidate): string =>
  `engineer-${createHash("sha256").update(candidate.fingerprint).digest("hex").slice(0, 12)}`;

export const sanitizeText = (value: string): string =>
  value
    .replace(/SONARQUBE_TOKEN\s*=\s*[^\s\r\n]+/gi, "SONARQUBE_TOKEN=[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/(api[_-]?key|token|password|secret)\s*[:=]\s*[^\s\r\n]+/gi, "$1=[REDACTED]");

export const buildEngineerPrompt = (
  candidate: PatchCandidate,
  originalCommit: string,
): string => `You are PatchProof Engineer. Work only in the isolated workspace.

Task ID: ${engineerTaskId(candidate)}
Original commit: ${originalCommit}
Approved source file: ${candidate.file}
Source issue ID: ${candidate.id}
Finding rule: ${candidate.rule}
Finding message: ${candidate.message}

Requirements:
- Make the smallest readability or maintainability improvement that addresses this task.
- Preserve all existing MiniCart business behavior and public return values.
- Only modify ${candidate.file}.
- Do not modify tests, package files, lockfiles, configuration, credentials, Git metadata, or any other file.
- Do not install packages, access the network, commit, push, merge, or reset Git.
- Run no destructive commands.
- Summarize the proposed change and commands at the end.

The parent process will collect the diff. Do not claim success unless a real diff exists.`;

export const assertIsolatedWorktree = (projectRoot: string, worktreePath: string): void => {
  if (resolve(projectRoot) === resolve(worktreePath)) {
    throw new Error("Engineer worktree must not be the main workspace");
  }
};

export const changedFilesFromOutput = (diffNames: string, untrackedNames: string): string[] =>
  [...new Set(`${diffNames}\n${untrackedNames}`.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right));

export const unauthorizedChanges = (
  changedFiles: string[],
  allowedFile: string,
): string[] => changedFiles.filter((file) => file !== allowedFile);

export const classifyTirionResult = (
  result: Pick<SubagentRunResult, "status" | "exitCode" | "timedOut">,
): "success" | "timeout" | "failure" => {
  if (result.timedOut || result.status === "timed_out" || result.exitCode === 143) return "timeout";
  if (result.status === "succeeded" && result.exitCode === 0) return "success";
  return "failure";
};

const resolveTirion = (configured?: string): string =>
  configured ?? process.env.PATCHPROOF_TIRION_PATH ?? (process.platform === "win32" ? "tirion.exe" : "tirion");

export async function checkTirionAvailability(
  executable = resolveTirion(),
): Promise<{ available: boolean; executable: string; version?: string; error?: string }> {
  try {
    const result = await execFile(executable, ["--version"], { encoding: "utf8", timeout: 10_000 });
    return { available: true, executable, version: result.stdout.trim() };
  } catch {
    return { available: false, executable, error: "Tirion executable was not available" };
  }
}

export async function runTirionConnectivity(
  executable = resolveTirion(),
  projectRoot = process.cwd(),
): Promise<Record<string, unknown>> {
  const availability = await checkTirionAvailability(executable);
  if (!availability.available) return availability;
  try {
    const result = await execFile(executable, connectivityArguments(), {
      cwd: projectRoot,
      encoding: "utf8",
      timeout: 40_000,
    });
    let resultJson: unknown;
    try {
      resultJson = JSON.parse(result.stdout);
    } catch {
      resultJson = { output: sanitizeText(result.stdout).slice(0, 2000) };
    }
    return {
      available: true,
      executable,
      version: availability.version,
      exitCode: 0,
      result: resultJson,
    };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number };
    return {
      available: true,
      executable,
      version: availability.version,
      exitCode: typeof failure.code === "number" ? failure.code : 1,
      error: sanitizeText(failure.stderr ?? "Tirion connectivity run failed").slice(0, 2000),
    };
  }
}

export const connectivityArguments = (timeoutSeconds = 30): string[] => [
  "--prompt",
  "Read-only connectivity check. Report that Tirion is reachable. Do not edit files, run commands, or request approvals.",
  "--format",
  "result-json",
  "--timeout",
  String(timeoutSeconds),
  "--mode",
  "ask",
  "--access",
  "workspace",
  "--prompt-permission-mode",
  "fail-on-ask",
  "--ephemeral",
  "--quiet",
];

export async function runTirionHeadless(input: {
  prompt: string;
  worktreePath: string;
  tirionPath: string;
  timeoutSeconds: number;
  protectedPaths: string[];
}): Promise<SubagentRunResult> {
  const profile = createShellSubagentProfile({
    id: "patchproof-tirion-engineer",
    name: "PatchProof Tirion Engineer",
    runtime: "code-agent",
    command: input.tirionPath,
    args: [
      "--prompt",
      "Follow the narrowly scoped maintenance task supplied on stdin.",
      "--format",
      "result-json",
      "--timeout",
      String(input.timeoutSeconds),
      "--mode",
      "build",
      "--access",
      "workspace",
      "--prompt-permission-mode",
      "fail-on-ask",
      "--quiet",
    ],
    timeoutMs: input.timeoutSeconds * 1000,
  });
  const sandbox = new LocalSandbox({
    mode: "local",
    root: input.worktreePath,
    confineShell: "auto",
    antiLeak: {
      readOnlyPaths: input.protectedPaths,
      forbiddenPaths: [".git", ".env"],
      forbiddenCommandTokens: ["git commit", "git push", "git merge", "git reset", "npm install", "npm publish"],
    },
  });
  try {
    return await new CommandSubagentRunner({ defaultTimeoutMs: input.timeoutSeconds * 1000 }).run({
      task: input.prompt,
      stdin: input.prompt,
      profile,
      sandbox,
      timeoutMs: input.timeoutSeconds * 1000,
      parent: { agentId: "patchproof-engineer" },
      traceValueFree: true,
    });
  } finally {
    sandbox.dispose();
  }
}

const getChangedFiles = async (
  git: NonNullable<EngineerRunOptions["git"]>,
  worktreePath: string,
): Promise<string[]> => {
  const diff = await git(["diff", "--name-only"], worktreePath);
  const untracked = await git(["ls-files", "--others", "--exclude-standard"], worktreePath);
  return changedFilesFromOutput(diff.stdout, untracked.stdout);
};

export async function runEngineerTask(
  candidate: PatchCandidate | null,
  options: EngineerRunOptions = {},
): Promise<EngineerEvidence> {
  const projectRoot = resolve(options.projectRoot ?? process.cwd());
  const source = options.source ?? "live";
  const now = () => new Date().toISOString();
  const startedAt = now();
  const evidenceDirectory = options.evidenceDirectory ?? resolve(projectRoot, "storage", "engineer");

  if (!candidate) {
    const evidence: EngineerEvidence = {
      taskId: "NO_ELIGIBLE_TASK",
      source,
      startedAt,
      endedAt: now(),
      changedFiles: [],
      attemptCount: 0,
      verificationStatus: "not_run",
      status: "NO_ELIGIBLE_TASK",
    };
    writeJsonAtomically(join(evidenceDirectory, "NO_ELIGIBLE_TASK.json"), evidence);
    return evidence;
  }

  if (!isSuitableMiniCartSourceFile(candidate.file)) {
    throw new Error(`Engineer rejected unsafe target file: ${candidate.file}`);
  }

  const taskId = engineerTaskId(candidate);
  const evidencePath = join(evidenceDirectory, `${taskId}.json`);
  if (existsSync(evidencePath)) {
    const previous = JSON.parse(readFileSync(evidencePath, "utf8")) as EngineerEvidence;
    return { ...previous, status: "DUPLICATE_SKIPPED" };
  }

  const git = options.git ?? defaultGit;
  const originalCommitResult = await git(["rev-parse", "HEAD"], projectRoot);
  if (originalCommitResult.exitCode !== 0 || !originalCommitResult.stdout.trim()) {
    throw new Error("Engineer could not determine the original Git commit");
  }
  const originalCommit = originalCommitResult.stdout.trim();
  const worktreePath = resolve(projectRoot, ".worktrees", taskId);
  assertIsolatedWorktree(projectRoot, worktreePath);
  if (existsSync(worktreePath)) {
    const evidence: EngineerEvidence = {
      taskId,
      source,
      originalCommit,
      sourceIssueId: candidate.id,
      targetFile: candidate.file,
      startedAt,
      endedAt: now(),
      changedFiles: [],
      attemptCount: 0,
      verificationStatus: "not_run",
      status: "INCOMPLETE_WORKTREE",
      worktreePath,
      error: "An isolated worktree already exists; refusing to repeat an incomplete task.",
    };
    writeJsonAtomically(evidencePath, evidence);
    return evidence;
  }

  const addWorktree = await git(["worktree", "add", "--detach", worktreePath, originalCommit], projectRoot);
  if (addWorktree.exitCode !== 0) {
    throw new Error("Engineer could not create an isolated Git worktree");
  }

  const tracked = await git(["ls-files"], worktreePath);
  const protectedPaths = [".git", ...tracked.stdout.split(/\r?\n/).map((file) => file.trim()).filter((file) => file && file !== candidate.file)];
  const attemptCount = 1;
  const runningEvidence: EngineerEvidence = {
    taskId,
    source,
    originalCommit,
    sourceIssueId: candidate.id,
    targetFile: candidate.file,
    startedAt,
    endedAt: startedAt,
    changedFiles: [],
    attemptCount,
    verificationStatus: "not_run",
    status: "FAILED",
    worktreePath,
  };
  writeJsonAtomically(evidencePath, runningEvidence);

  try {
    const tirion = await (options.runTirion ?? runTirionHeadless)({
      prompt: buildEngineerPrompt(candidate, originalCommit),
      worktreePath,
      tirionPath: resolveTirion(options.tirionPath),
      timeoutSeconds: options.timeoutSeconds ?? 120,
      protectedPaths,
    });
    const changedFiles = await getChangedFiles(git, worktreePath);
    const unauthorizedFiles = unauthorizedChanges(changedFiles, candidate.file);
    const diffResult = await git(["diff", "--binary", "--", candidate.file], worktreePath);
    const sanitizedDiff = sanitizeText(diffResult.stdout);
    const classification = classifyTirionResult(tirion);
    const status: EngineerStatus = unauthorizedFiles.length > 0
      ? "UNAUTHORIZED_CHANGES"
      : classification === "timeout"
        ? "TIMED_OUT"
        : classification === "failure"
          ? "FAILED"
          : changedFiles.length === 0
            ? "NO_CHANGE"
            : "PROPOSED";
    const evidence: EngineerEvidence = {
      ...runningEvidence,
      endedAt: now(),
      tirionStatus: tirion.status,
      tirionExitCode: tirion.exitCode,
      changedFiles,
      unauthorizedFiles: unauthorizedFiles.length > 0 ? unauthorizedFiles : undefined,
      patchPath: sanitizedDiff ? join(evidenceDirectory, `${taskId}.patch`) : undefined,
      sanitizedDiff,
      changeSummary: sanitizeText(tirion.summary || tirion.stdout).slice(0, 4000),
      verificationStatus: status === "PROPOSED" ? "awaiting_verification" : "not_run",
      status,
      error: status === "FAILED" || status === "TIMED_OUT" ? sanitizeText(tirion.stderr) : undefined,
    };
    if (sanitizedDiff) writeFileSync(join(evidenceDirectory, `${taskId}.patch`), sanitizedDiff, "utf8");
    writeJsonAtomically(evidencePath, evidence);
    if (["PROPOSED", "NO_CHANGE", "UNAUTHORIZED_CHANGES"].includes(status)) {
      await git(["worktree", "remove", "--force", worktreePath], projectRoot);
    }
    return evidence;
  } catch (error) {
    const evidence: EngineerEvidence = {
      ...runningEvidence,
      endedAt: now(),
      status: "FAILED",
      error: error instanceof Error ? sanitizeText(error.message) : "Tirion execution failed",
    };
    writeJsonAtomically(evidencePath, evidence);
    return evidence;
  }
}
