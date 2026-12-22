import { createHash } from "node:crypto";
import { execFile as execFileCallback } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { JsonValue } from "@future-agi/omega-core";
import type { EngineerEvidence } from "./engineer.ts";
import type { CartItem, CouponCode, MembershipTier, ShoppingCartInput } from "../../minicart/cart.ts";

const execFile = promisify(execFileCallback);

export type VerificationVerdict =
  | "PASSED_LOCAL_CHECKS"
  | "BEHAVIOUR_MISMATCH"
  | "TEST_FAILURE"
  | "BASELINE_FAILED"
  | "UNAUTHORIZED_CHANGE"
  | "PATCH_APPLICATION_FAILED"
  | "TIMEOUT"
  | "INCONCLUSIVE";

export type VerificationTestResult = {
  passed: boolean;
  testFiles?: number;
  testsPassed?: number;
  testsFailed?: number;
  durationMs: number;
  output: string;
};

export type BehaviourMismatch = {
  functionName: string;
  input: JsonValue;
  expected: JsonValue;
  actual: JsonValue;
  seed?: number;
  sourceRevision: string;
  taskId: string;
  reason: string;
};

export type VerificationConfig = {
  version: "verifier-v2";
  comparisonCount: number;
  seed: number;
  timeoutMs: number;
};

export type VerificationEvidence = {
  taskId: string;
  engineerEvidenceReference: string;
  originalCommit: string;
  patchIdentity: string;
  verificationTimestamp: string;
  verificationDurationMs: number;
  originalTests?: VerificationTestResult;
  modifiedTests?: VerificationTestResult;
  comparisonCount: number;
  matchingComparisons: number;
  mismatchCount: number;
  mismatches: BehaviourMismatch[];
  finalVerdict: VerificationVerdict;
  qualityGateStatus: "PENDING" | "NOT_AVAILABLE";
  verificationConfig: VerificationConfig;
  source: "development" | "live";
  interrupted?: boolean;
  duplicateSkipped?: boolean;
  processId?: number;
  verificationStartedAt?: string;
  resumedFromComparison?: number | null;
  lastPersistedComparison?: number;
  evaluatedComparisonCount?: number;
  repeatedCompletedOperations?: number;
  skippedCompletedOperations?: number;
  processEvaluatedComparisonCount?: number;
  firstEvaluatedComparisonIndex?: number | null;
  lastEvaluatedComparisonIndex?: number | null;
  inputTrace?: ComparisonInputTrace[];
  error?: string;
};

export type VerifyOptions = {
  projectRoot?: string;
  taskId: string;
  source?: "development" | "live";
  comparisonCount?: number;
  seed?: number;
  timeoutMs?: number;
  evidenceDirectory?: string;
  workRoot?: string;
};

type GitResult = { stdout: string; stderr: string; exitCode: number };
type GitRunner = (args: string[], cwd: string) => Promise<GitResult>;

const defaultGit: GitRunner = async (args, cwd) => {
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

const atomicJson = (filePath: string, value: unknown): void => {
  mkdirSync(dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(temporaryPath, filePath);
};

const stableJson = (value: unknown): string => JSON.stringify(value, (_key, item) => {
  if (item && typeof item === "object" && !Array.isArray(item)) {
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
  }
  return item;
});

const deepClone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const jsonValue = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue;

const hashText = (value: string): string => createHash("sha256").update(value).digest("hex");

export const parseTestResult = (
  passed: boolean,
  output: string,
  durationMs: number,
): VerificationTestResult => {
  const filesMatch = output.match(/Test Files\s+(\d+) passed(?:\s+\|\s+(\d+) failed)?/);
  const testsMatch = output.match(/Tests\s+(\d+) passed(?:\s+\|\s+(\d+) failed)?/);
  return {
    passed,
    testFiles: filesMatch ? Number(filesMatch[1]) : undefined,
    testsPassed: testsMatch ? Number(testsMatch[1]) : undefined,
    testsFailed: testsMatch?.[2] ? Number(testsMatch[2]) : passed ? 0 : undefined,
    durationMs,
    output: output.slice(-6000),
  };
};

export const compareValues = (
  functionName: string,
  input: unknown,
  expected: unknown,
  actual: unknown,
  sourceRevision: string,
  taskId: string,
  seed?: number,
): BehaviourMismatch | null => {
  if (stableJson(expected) === stableJson(actual)) return null;
  return {
    functionName,
    input: jsonValue(input),
    expected: jsonValue(expected),
    actual: jsonValue(actual),
    seed,
    sourceRevision,
    taskId,
    reason: `${functionName} returned different values for identical input`,
  };
};

const random = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
};

const randomCart = (next: () => number): ShoppingCartInput => {
  const count = Math.floor(next() * 4);
  const items: CartItem[] = Array.from({ length: count }, (_, index) => ({
    name: `item-${index}`,
    unitPrice: Math.round(next() * 50000) / 100,
    quantity: Math.floor(next() * 5),
  }));
  const membership: MembershipTier = ["NONE", "SILVER", "GOLD"][Math.floor(next() * 3)] as MembershipTier;
  const couponOptions: Array<CouponCode | undefined> = [undefined, "WELCOME10", "SAVE100"];
  const coupon = couponOptions[Math.floor(next() * couponOptions.length)];
  const inventory = Object.fromEntries(items.map((item) => [item.name, Math.floor(next() * 6)]));
  return {
    items,
    taxRate: Math.round(next() * 2800) / 100,
    membership,
    coupon,
    inventory,
  };
};

const fixedInputs = (): ShoppingCartInput[] => {
  const values = [0, 499.99, 500, 500.01, 999, 999.99, 1000, 1000.01, 1001, 100000];
  return values.map((subtotal) => ({
    items: subtotal === 0 ? [] : [{ name: "fixed", unitPrice: subtotal, quantity: 1 }],
    taxRate: 0,
    membership: "NONE",
    inventory: { fixed: 1 },
  }));
};

export type ComparisonProgress = {
  checkpointVersion?: 1;
  taskId?: string;
  patchIdentity?: string;
  verificationConfig?: VerificationConfig;
  nextComparisonIndex: number;
  mismatches: BehaviourMismatch[];
  evaluatedComparisonCount?: number;
  repeatedCompletedOperations?: number;
  skippedCompletedOperations?: number;
  inputTrace?: ComparisonInputTrace[];
};

export type ComparisonInputTrace = {
  startIndex: number;
  endIndex: number;
  firstInputHash: string;
  lastInputHash: string;
  firstInput: JsonValue;
  lastInput: JsonValue;
  sequenceHash: string;
};

export async function compareMiniCartBehaviour(
  baselineCartPath: string,
  proposedCartPath: string,
  taskId: string,
  sourceRevision: string,
  comparisonCount = 10_000,
  seed = 20261221,
  progress?: ComparisonProgress & { onBatch?: (progress: ComparisonProgress) => void },
): Promise<{ comparisonCount: number; matchingComparisons: number; mismatches: BehaviourMismatch[]; evaluatedComparisonCount: number; processEvaluatedComparisonCount: number; firstEvaluatedComparisonIndex: number | null; lastEvaluatedComparisonIndex: number | null; repeatedCompletedOperations: number; skippedCompletedOperations: number; inputTrace: ComparisonInputTrace[] }> {
  const currentProgress = progress ?? { nextComparisonIndex: 0, mismatches: [] };
  const baseline = await import(`${pathToFileURL(baselineCartPath).href}?baseline=${seed}`) as typeof import("../../minicart/cart.ts");
  const proposed = await import(`${pathToFileURL(proposedCartPath).href}?proposed=${seed}`) as typeof import("../../minicart/cart.ts");
  const mismatches: BehaviourMismatch[] = [...currentProgress.mismatches];
  let comparisons = 0;
  let lastBatch = currentProgress.nextComparisonIndex;
  let evaluatedComparisonCount = currentProgress.evaluatedComparisonCount ?? 0;
  let processEvaluatedComparisonCount = 0;
  let firstEvaluatedComparisonIndex: number | null = null;
  let lastEvaluatedComparisonIndex: number | null = null;
  let repeatedCompletedOperations = currentProgress.repeatedCompletedOperations ?? 0;
  let skippedCompletedOperations = currentProgress.skippedCompletedOperations ?? 0;
  const inputTrace: ComparisonInputTrace[] = [...(currentProgress.inputTrace ?? [])];
  let currentTrace: Array<{ index: number; hash: string; input: JsonValue }> = [];
  const compare = (functionName: string, input: unknown, evaluate: () => { left: unknown; right: unknown }, caseSeed?: number) => {
    const comparisonIndex = comparisons;
    comparisons += 1;
    if (comparisonIndex < currentProgress.nextComparisonIndex) {
      skippedCompletedOperations += 1;
      return;
    }
    const inputValue = jsonValue(input);
    const inputHash = hashText(stableJson(input));
    const { left, right } = evaluate();
    evaluatedComparisonCount += 1;
    processEvaluatedComparisonCount += 1;
    firstEvaluatedComparisonIndex ??= comparisonIndex;
    lastEvaluatedComparisonIndex = comparisonIndex;
    currentTrace.push({ index: comparisonIndex, hash: inputHash, input: inputValue });
    const mismatch = compareValues(functionName, input, left, right, sourceRevision, taskId, caseSeed);
    if (mismatch) mismatches.push(mismatch);
    if (comparisons - lastBatch >= 500) {
      const traceItems = currentTrace;
      currentTrace = [];
      lastBatch = comparisons;
      inputTrace.push({
        startIndex: traceItems[0].index,
        endIndex: traceItems[traceItems.length - 1].index,
        firstInputHash: traceItems[0].hash,
        lastInputHash: traceItems[traceItems.length - 1].hash,
        firstInput: traceItems[0].input,
        lastInput: traceItems[traceItems.length - 1].input,
        sequenceHash: hashText(traceItems.map((item) => `${item.index}:${item.hash}`).join("|")),
      });
      currentProgress.onBatch?.({
        checkpointVersion: 1,
        taskId,
        patchIdentity: currentProgress.patchIdentity,
        verificationConfig: currentProgress.verificationConfig,
        nextComparisonIndex: comparisons,
        mismatches: [...mismatches],
        evaluatedComparisonCount,
        repeatedCompletedOperations,
        skippedCompletedOperations,
        inputTrace: [...inputTrace],
      });
    }
  };

  for (const input of fixedInputs()) {
    const snapshot = deepClone(input);
    compare("calculateShoppingCart", input, () => ({ left: baseline.calculateShoppingCart(snapshot), right: proposed.calculateShoppingCart(deepClone(input)) }), seed);
    compare("calculateCartTotal", input, () => ({ left: baseline.calculateCartTotal(snapshot), right: proposed.calculateCartTotal(deepClone(input)) }), seed);
    const subtotal = input.items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
    compare("calculateDeliveryCharge", subtotal, () => ({ left: baseline.calculateDeliveryCharge(subtotal), right: proposed.calculateDeliveryCharge(subtotal) }), seed);
    compare("calculateMembershipDiscount", { subtotal, membership: input.membership }, () => ({ left: baseline.calculateMembershipDiscount(subtotal, input.membership), right: proposed.calculateMembershipDiscount(subtotal, input.membership) }), seed);
    compare("isCouponEligible", { subtotal, coupon: input.coupon }, () => ({ left: baseline.isCouponEligible(subtotal, input.coupon), right: proposed.isCouponEligible(subtotal, input.coupon) }), seed);
    compare("calculateCouponDiscount", { subtotal, coupon: input.coupon }, () => ({ left: baseline.calculateCouponDiscount(subtotal, input.coupon), right: proposed.calculateCouponDiscount(subtotal, input.coupon) }), seed);
    compare("hasStockAvailability", { items: input.items, inventory: input.inventory }, () => ({ left: baseline.hasStockAvailability(input.items, input.inventory ?? {}), right: proposed.hasStockAvailability(deepClone(input.items), deepClone(input.inventory ?? {})) }), seed);
    compare("calculateRewardPoints", subtotal, () => ({ left: baseline.calculateRewardPoints(subtotal), right: proposed.calculateRewardPoints(subtotal) }), seed);
  }

  const next = random(seed);
  const seenInputs = new Set<string>();
  let attempts = 0;
  while (comparisons < comparisonCount && attempts < comparisonCount * 5) {
    attempts += 1;
    const input = randomCart(next);
    const inputKey = stableJson(input);
    if (seenInputs.has(inputKey)) continue;
    seenInputs.add(inputKey);
    compare("calculateShoppingCart", input, () => {
      const baselineInput = deepClone(input);
      const proposedInput = deepClone(input);
      const baselineResult = baseline.calculateShoppingCart(baselineInput);
      const proposedResult = proposed.calculateShoppingCart(proposedInput);
      if (stableJson(baselineInput) !== stableJson(input)) {
        mismatches.push({
          functionName: "calculateShoppingCart",
          input: jsonValue(input),
          expected: jsonValue(input),
          actual: jsonValue(baselineInput),
          seed,
          sourceRevision,
          taskId,
          reason: "Baseline function mutated its input object",
        });
      }
      if (stableJson(proposedInput) !== stableJson(input)) {
        mismatches.push({
          functionName: "calculateShoppingCart",
          input: jsonValue(input),
          expected: jsonValue(input),
          actual: jsonValue(proposedInput),
          seed,
          sourceRevision,
          taskId,
          reason: "Proposed function mutated its input object",
        });
      }
      return { left: baselineResult, right: proposedResult };
    }, seed);
  }

  if (currentTrace.length > 0) {
    inputTrace.push({
      startIndex: currentTrace[0].index,
      endIndex: currentTrace[currentTrace.length - 1].index,
      firstInputHash: currentTrace[0].hash,
      lastInputHash: currentTrace[currentTrace.length - 1].hash,
      firstInput: currentTrace[0].input,
      lastInput: currentTrace[currentTrace.length - 1].input,
      sequenceHash: hashText(currentTrace.map((item) => `${item.index}:${item.hash}`).join("|")),
    });
  }
  return {
    comparisonCount: comparisons,
    matchingComparisons: comparisons - mismatches.length,
    mismatches,
    evaluatedComparisonCount,
    processEvaluatedComparisonCount,
    firstEvaluatedComparisonIndex,
    lastEvaluatedComparisonIndex,
    repeatedCompletedOperations,
    skippedCompletedOperations,
    inputTrace,
  };
}

export const validatePatchPaths = (patch: string, targetFile: string): string[] => {
  const files: string[] = [];
  for (const line of patch.split(/\r?\n/)) {
    const match = line.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (!match) continue;
    if (match[1] !== match[2]) throw new Error("Patch renames or moves a file");
    const file = match[1];
    if (file.startsWith("/") || file.includes("..") || file !== targetFile) {
      throw new Error(`Patch contains unauthorized file: ${file}`);
    }
    files.push(file);
  }
  if (files.length !== 1 || files[0] !== targetFile) throw new Error("Patch must change exactly the approved target file");
  return files;
};

const runTests = async (cwd: string, projectRoot: string, timeoutMs: number): Promise<VerificationTestResult> => {
  const started = Date.now();
  try {
    const rootBin = resolve(projectRoot, "node_modules", ".bin");
    const pathKey = process.platform === "win32" ? "Path" : "PATH";
    const currentPath = process.env[pathKey] ?? process.env.PATH ?? "";
    const command = process.platform === "win32" ? (process.env.ComSpec ?? "cmd.exe") : "npm";
    const commandArgs = process.platform === "win32" ? ["/d", "/s", "/c", "npm test"] : ["test"];
    const result = await execFile(command, commandArgs, {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      env: {
        ...process.env,
        SONARQUBE_TOKEN: undefined,
        PATCHPROOF_DISABLE_RECOVERY_INTEGRATION: "1",
        PATH: `${rootBin}${process.platform === "win32" ? ";" : ":"}${currentPath}`,
      },
    });
    return parseTestResult(true, `${result.stdout}\n${result.stderr}`, Date.now() - started);
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message?: string; killed?: boolean };
    return parseTestResult(false, `${failure.stdout ?? ""}\n${failure.stderr ?? ""}\n${failure.message ?? ""}`, Date.now() - started);
  }
};

export const parseComparisonProgress = (content: string): ComparisonProgress => {
  try {
    const parsed = JSON.parse(content) as ComparisonProgress;
    if (!parsed || typeof parsed !== "object") throw new Error("not an object");
    return parsed;
  } catch {
    throw new Error("Verification progress checkpoint is corrupted; refusing to discard it");
  }
};

export const validateComparisonProgress = (
  progress: ComparisonProgress,
  taskId: string,
  patchIdentity: string,
  verificationConfig: VerificationConfig,
): void => {
  if (
    progress.checkpointVersion !== 1 ||
    progress.taskId !== taskId ||
    progress.patchIdentity !== patchIdentity ||
    JSON.stringify(progress.verificationConfig) !== JSON.stringify(verificationConfig) ||
    !Number.isInteger(progress.nextComparisonIndex) ||
    progress.nextComparisonIndex < 0 ||
    progress.nextComparisonIndex > verificationConfig.comparisonCount
  ) {
    throw new Error("Verification progress checkpoint is incompatible with the current patch or configuration");
  }
};

const defaultEvidenceDirectory = (projectRoot: string, source: "development" | "live"): string =>
  resolve(projectRoot, "storage", source === "development" ? "verifier-development" : "verifier");

const engineerEvidenceDirectory = (root: string, source: "development" | "live"): string =>
  resolve(root, source === "development" ? "engineer-development" : "engineer");

export async function verifySavedEngineerTask(options: VerifyOptions): Promise<VerificationEvidence> {
  const projectRoot = resolve(options.projectRoot ?? process.cwd());
  const source = options.source ?? "development";
  const evidenceRoot = resolve(options.evidenceDirectory ?? resolve(projectRoot, "storage"));
  const evidencePath = join(engineerEvidenceDirectory(evidenceRoot, source), `${options.taskId}.json`);
  const outputDirectory = options.evidenceDirectory ? resolve(evidenceRoot, source === "development" ? "verifier-development" : "verifier") : defaultEvidenceDirectory(projectRoot, source);
  const outputPath = join(outputDirectory, `${options.taskId}.json`);
  const patchPath = join(engineerEvidenceDirectory(evidenceRoot, source), `${options.taskId}.patch`);
  const started = Date.now();
  const verificationStartedAt = new Date().toISOString();
  const processId = process.pid;
  let resumedFromComparison: number | null = null;
  let lastPersistedComparison = 0;
  const verificationConfig: VerificationConfig = {
    version: "verifier-v2",
    comparisonCount: options.comparisonCount ?? 10_000,
    seed: options.seed ?? 20261221,
    timeoutMs: options.timeoutMs ?? 120_000,
  };

  if (!existsSync(evidencePath)) {
    const missing: VerificationEvidence = {
      taskId: options.taskId,
      engineerEvidenceReference: evidencePath,
      originalCommit: "",
      patchIdentity: "",
      verificationTimestamp: new Date().toISOString(),
      verificationDurationMs: 0,
      comparisonCount: 0,
      matchingComparisons: 0,
      mismatchCount: 0,
      mismatches: [],
      finalVerdict: "INCONCLUSIVE",
      qualityGateStatus: "NOT_AVAILABLE",
      verificationConfig,
      source,
      error: "Engineer evidence is missing",
    };
    atomicJson(outputPath, missing);
    return missing;
  }

  const engineer = JSON.parse(readFileSync(evidencePath, "utf8")) as EngineerEvidence;
  const currentPatchIdentity = existsSync(patchPath) ? hashText(readFileSync(patchPath, "utf8")) : "";
  if (existsSync(outputPath)) {
    const previous = JSON.parse(readFileSync(outputPath, "utf8")) as VerificationEvidence;
    const sameConfig = JSON.stringify(previous.verificationConfig) === JSON.stringify(verificationConfig);
    if (
      previous.taskId === options.taskId &&
      previous.originalCommit === engineer.originalCommit &&
      previous.patchIdentity === currentPatchIdentity &&
      sameConfig &&
      previous.source === source
    ) {
      return { ...previous, duplicateSkipped: true };
    }
  }
  const base = {
    taskId: engineer.taskId,
    engineerEvidenceReference: evidencePath,
    originalCommit: engineer.originalCommit ?? "",
    patchIdentity: "",
    verificationTimestamp: new Date().toISOString(),
    verificationDurationMs: 0,
    comparisonCount: 0,
    matchingComparisons: 0,
    mismatchCount: 0,
    mismatches: [],
    finalVerdict: "INCONCLUSIVE" as VerificationVerdict,
    qualityGateStatus: "PENDING" as const,
    verificationConfig,
    source,
  };

  if (!engineer.originalCommit || engineer.taskId !== options.taskId || engineer.status !== "PROPOSED" || engineer.targetFile !== "src/minicart/cart.ts") {
    const invalid = { ...base, finalVerdict: "INCONCLUSIVE" as VerificationVerdict, error: "Engineer evidence is not a valid proposed MiniCart patch" };
    atomicJson(outputPath, invalid);
    return invalid;
  }
  if (!existsSync(patchPath)) {
    const missingPatch = { ...base, finalVerdict: "PATCH_APPLICATION_FAILED" as VerificationVerdict, error: "Saved Engineer patch is missing" };
    atomicJson(outputPath, missingPatch);
    return missingPatch;
  }

  const git = defaultGit;
  const workRoot = resolve(options.workRoot ?? resolve(projectRoot, "storage", "verifier-work", options.taskId));
  const baselinePath = join(workRoot, "baseline");
  const proposedPath = join(workRoot, "proposed");
  const manifestPath = join(workRoot, "manifest.json");
  const originalCommit: string = engineer.originalCommit;
  const patch = readFileSync(patchPath, "utf8");
  let baselineCreated = false;
  let proposedCreated = false;
  let ownedWorkspace = false;
  try {
    validatePatchPaths(patch, engineer.targetFile);
    const patchIdentity = currentPatchIdentity;
    const rootCommit = await git(["rev-parse", "HEAD"], projectRoot);
    if (rootCommit.exitCode !== 0) throw new Error("Could not inspect current Git commit");
    const originalCommitCheck = await git(["cat-file", "-e", `${originalCommit}^{commit}`], projectRoot);
    if (originalCommitCheck.exitCode !== 0) throw new Error("Recorded Engineer commit does not exist");
    const manifest = {
      owner: "patchproof-verifier",
      taskId: options.taskId,
      originalCommit,
      patchIdentity,
      verificationConfig,
    };
    if (existsSync(workRoot)) {
      if (!existsSync(manifestPath)) throw new Error("Refusing to recover an unowned verifier workspace");
      const existingManifest = JSON.parse(readFileSync(manifestPath, "utf8")) as typeof manifest;
      if (JSON.stringify(existingManifest) !== JSON.stringify(manifest)) {
        throw new Error("Verifier workspace identity does not match current inputs");
      }
      ownedWorkspace = existingManifest.owner === "patchproof-verifier";
    } else {
      mkdirSync(workRoot, { recursive: true });
      atomicJson(manifestPath, manifest);
      ownedWorkspace = true;
    }
    const ensureWorktree = async (path: string): Promise<void> => {
      if (existsSync(path)) {
        const probe = await git(["rev-parse", "--is-inside-work-tree"], path);
        if (probe.exitCode === 0) return;
        rmSync(path, { recursive: true, force: true });
      }
      const created = await git(["worktree", "add", "--detach", path, originalCommit], projectRoot);
      if (created.exitCode !== 0) throw new Error("Could not create verification worktree");
    };
    await ensureWorktree(baselinePath);
    baselineCreated = true;
    await ensureWorktree(proposedPath);
    proposedCreated = true;

    const baselineTests = await runTests(baselinePath, projectRoot, verificationConfig.timeoutMs);
    if (!baselineTests.passed) {
      const result = { ...base, patchIdentity, originalTests: baselineTests, finalVerdict: "BASELINE_FAILED" as VerificationVerdict, verificationDurationMs: Date.now() - started };
      atomicJson(outputPath, result);
      return result;
    }

    const existingProposedDiff = await git(["diff", "--name-only"], proposedPath);
    if (existingProposedDiff.stdout.trim()) {
      const resumedFiles = existingProposedDiff.stdout.split(/\r?\n/).map((file) => file.trim()).filter(Boolean);
      if (resumedFiles.some((file) => file !== engineer.targetFile)) {
        const result = { ...base, patchIdentity, originalTests: baselineTests, finalVerdict: "UNAUTHORIZED_CHANGE" as VerificationVerdict, verificationDurationMs: Date.now() - started, error: `Unauthorized recovered files: ${resumedFiles.join(", ")}` };
        atomicJson(outputPath, result);
        return result;
      }
    } else {
      const apply = await git(["apply", "--check", patchPath], proposedPath);
      if (apply.exitCode !== 0) {
        const result = { ...base, patchIdentity, originalTests: baselineTests, finalVerdict: "PATCH_APPLICATION_FAILED" as VerificationVerdict, verificationDurationMs: Date.now() - started, error: apply.stderr.slice(0, 2000) };
        atomicJson(outputPath, result);
        return result;
      }
      const applied = await git(["apply", "--whitespace=nowarn", patchPath], proposedPath);
      if (applied.exitCode !== 0) throw new Error("Patch application failed after check");
    }
    const proposedFiles = await git(["diff", "--name-only"], proposedPath);
    const changed = proposedFiles.stdout.split(/\r?\n/).map((file) => file.trim()).filter(Boolean);
    if (changed.some((file) => file !== engineer.targetFile)) {
      const result = { ...base, patchIdentity, originalTests: baselineTests, finalVerdict: "UNAUTHORIZED_CHANGE" as VerificationVerdict, verificationDurationMs: Date.now() - started, error: `Unauthorized files: ${changed.join(", ")}` };
      atomicJson(outputPath, result);
      return result;
    }

    const modifiedTests = await runTests(proposedPath, projectRoot, verificationConfig.timeoutMs);
    if (!modifiedTests.passed) {
      const result = { ...base, patchIdentity, originalTests: baselineTests, modifiedTests, finalVerdict: "TEST_FAILURE" as VerificationVerdict, verificationDurationMs: Date.now() - started };
      atomicJson(outputPath, result);
      return result;
    }

    const comparison = await compareMiniCartBehaviour(
      join(baselinePath, engineer.targetFile),
      join(proposedPath, engineer.targetFile),
      options.taskId,
      originalCommit,
      verificationConfig.comparisonCount,
      verificationConfig.seed,
      (() => {
        const progressPath = join(outputDirectory, `${options.taskId}.progress.json`);
        let savedProgress: ComparisonProgress = { nextComparisonIndex: 0, mismatches: [] };
        if (existsSync(progressPath)) {
          savedProgress = parseComparisonProgress(readFileSync(progressPath, "utf8"));
          validateComparisonProgress(savedProgress, options.taskId, patchIdentity, verificationConfig);
          resumedFromComparison = savedProgress.nextComparisonIndex > 0 ? savedProgress.nextComparisonIndex : null;
          lastPersistedComparison = savedProgress.nextComparisonIndex;
        }
        return {
          ...savedProgress,
          checkpointVersion: 1 as const,
          taskId: options.taskId,
          patchIdentity,
          verificationConfig,
          onBatch: (nextProgress: ComparisonProgress) => {
            lastPersistedComparison = nextProgress.nextComparisonIndex;
            atomicJson(progressPath, nextProgress);
          },
        };
      })(),
    );
    const result: VerificationEvidence = {
      ...base,
      patchIdentity,
      originalTests: baselineTests,
      modifiedTests,
      comparisonCount: comparison.comparisonCount,
      matchingComparisons: comparison.matchingComparisons,
      mismatchCount: comparison.mismatches.length,
      mismatches: comparison.mismatches.slice(0, 20),
      finalVerdict: comparison.mismatches.length > 0 ? "BEHAVIOUR_MISMATCH" : "PASSED_LOCAL_CHECKS",
      verificationDurationMs: Date.now() - started,
      processId,
      verificationStartedAt,
      resumedFromComparison,
      lastPersistedComparison: comparison.comparisonCount,
      evaluatedComparisonCount: comparison.evaluatedComparisonCount,
      repeatedCompletedOperations: comparison.repeatedCompletedOperations,
      processEvaluatedComparisonCount: comparison.processEvaluatedComparisonCount,
      skippedCompletedOperations: comparison.skippedCompletedOperations,
      firstEvaluatedComparisonIndex: comparison.firstEvaluatedComparisonIndex,
      lastEvaluatedComparisonIndex: comparison.lastEvaluatedComparisonIndex,
      inputTrace: comparison.inputTrace,
    };
    atomicJson(outputPath, result);
    const progressPath = join(outputDirectory, `${options.taskId}.progress.json`);
    if (existsSync(progressPath)) rmSync(progressPath, { force: true });
    return result;
  } catch (error) {
    const result = { ...base, finalVerdict: "INCONCLUSIVE" as VerificationVerdict, verificationDurationMs: Date.now() - started, error: error instanceof Error ? error.message : "Verification failed" };
    atomicJson(outputPath, result);
    return result;
  } finally {
    if (baselineCreated) await git(["worktree", "remove", "--force", baselinePath], projectRoot);
    if (proposedCreated) await git(["worktree", "remove", "--force", proposedPath], projectRoot);
    if (ownedWorkspace && existsSync(workRoot)) rmSync(workRoot, { recursive: true, force: true });
  }
}
