import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { verifySavedEngineerTask, type VerificationEvidence, type ComparisonProgress, type ComparisonInputTrace } from "./agents/verifier.ts";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  type AgentWorkflowCheckpoint,
  type JsonObject,
} from "@future-agi/omega-core";
import type { EngineerEvidence } from "./agents/engineer.ts";

export const RECOVERY_TASK_ID = "engineer-77d7c7b08ae6";
export const RECOVERY_COMPARISON_COUNT = 100_000;

type RecoveryRoot = {
  root: string;
  evidenceDirectory: string;
  workRoot: string;
  engineerDirectory: string;
  verifierDirectory: string;
  progressPath: string;
  omegaCheckpointPath: string;
  manifestPath: string;
};

export type RecoveryEvidence = {
  recoveryVersion: "recovery-v1";
  shiftId: string;
  taskId: string;
  source: "development-recovery-test";
  interrupted: boolean;
  originalProcessId: number;
  startedAt: string;
  lastPersistedCheckpoint: string;
  omegaCheckpointPath: string;
  omegaCompletedNodesBeforeTermination: readonly string[];
  lastCompletedComparison: number;
  terminationTime: string;
  terminationObserved: boolean;
  newProcessId: number;
  resumeTimestamp: string;
  firstComparisonAfterRecovery: number;
  originalProcessEvaluatedComparisons: number;
  resumedProcessEvaluatedComparisons: number;
  inputTraceMatchedReference: boolean;
  inputTrace: ComparisonInputTrace[];
  completedOperationsSkipped: number;
  uncheckpointedWorkRetried: number | null;
  uncheckpointedWorkNote: string;
  finalComparisonCount: number;
  repeatedCompletedOperations: number;
  tirionInvocationsDuringRecovery: number | null;
  tirionScopeNote: string;
  recoveryDurationMs: number;
  finalVerificationResult: {
    comparisonCount: number;
    matchingComparisons: number;
    mismatchCount: number;
    finalVerdict: string;
    patchIdentity: string;
  };
  referenceVerificationResult: {
    comparisonCount: number;
    matchingComparisons: number;
    mismatchCount: number;
    finalVerdict: string;
    patchIdentity: string;
  };
  paths: {
    recoveryRoot: string;
    checkpoint: string;
    evidenceDirectory: string;
  };
};

const atomicJson = (path: string, value: unknown): void => {
  mkdirSync(resolve(path, ".."), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(temporary, path);
};

const sleepForObservation = (milliseconds: number): Promise<void> => new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));

const recoveryPaths = (root: string): RecoveryRoot => {
  const evidenceDirectory = join(root, "evidence");
  const engineerDirectory = join(evidenceDirectory, "engineer-development");
  const verifierDirectory = join(evidenceDirectory, "verifier-development");
  return {
    root,
    evidenceDirectory,
    workRoot: join(root, "work"),
    engineerDirectory,
    verifierDirectory,
    progressPath: join(verifierDirectory, `${RECOVERY_TASK_ID}.progress.json`),
    omegaCheckpointPath: join(root, "omega-checkpoint.json"),
    manifestPath: join(root, "recovery-manifest.json"),
  };
};

const recoveryFixtureDirectory = (projectRoot: string): string => resolve(projectRoot, "fixtures", "recovery");

const prepareRoot = (projectRoot: string, root: string): RecoveryRoot => {
  const paths = recoveryPaths(root);
  mkdirSync(paths.engineerDirectory, { recursive: true });
  mkdirSync(paths.verifierDirectory, { recursive: true });
  mkdirSync(paths.workRoot, { recursive: true });
  const sourceDirectory = recoveryFixtureDirectory(projectRoot);
  const evidencePath = join(sourceDirectory, `${RECOVERY_TASK_ID}.json`);
  const patchPath = join(sourceDirectory, `${RECOVERY_TASK_ID}.patch`);
  if (!existsSync(evidencePath) || !existsSync(patchPath)) {
    throw new Error(`Saved development Engineer evidence for ${RECOVERY_TASK_ID} is required`);
  }
  copyFileSync(evidencePath, join(paths.engineerDirectory, basename(evidencePath)));
  copyFileSync(patchPath, join(paths.engineerDirectory, basename(patchPath)));
  atomicJson(paths.manifestPath, {
    recoveryVersion: "recovery-v1",
    taskId: RECOVERY_TASK_ID,
    comparisonCount: RECOVERY_COMPARISON_COUNT,
    fixtureDirectory: sourceDirectory,
    projectRoot,
    createdAt: new Date().toISOString(),
    evidenceDirectory: paths.evidenceDirectory,
    workRoot: paths.workRoot,
  });
  return paths;
};

const childArgs = (projectRoot: string, paths: RecoveryRoot, comparisonCount: number): string[] => [
  "--experimental-strip-types",
  resolve(projectRoot, "src", "patchproof", "cli.ts"),
  "recovery-worker",
  "--recovery-root",
  paths.root,
  "--comparison-count",
  String(comparisonCount),
  "--task",
  RECOVERY_TASK_ID,
];

type SavedRecoveryCheckpoint = {
  workflowRunId: string;
  workflowId: string;
  input: { taskId: string; comparisonCount: number; evidenceDirectory: string; workRoot: string };
  checkpoint: AgentWorkflowCheckpoint;
  updatedAt: string;
};

const recoveryWorkflow = (verificationTool: ReturnType<typeof tool>): ReturnType<typeof defineWorkflow>["workflow"] => defineWorkflow({
  id: "patchproof-recovery-verification",
  name: "PatchProof recovery verification",
  version: "1.0.0",
  description: "Run Verifier with Omega checkpoint recovery.",
  steps: [
    inputStep(),
    toolStep("verify", verificationTool, {
      arguments: {
        taskId: "{{input.taskId}}",
        comparisonCount: "{{input.comparisonCount}}",
        evidenceDirectory: "{{input.evidenceDirectory}}",
        workRoot: "{{input.workRoot}}",
      },
    }),
    outputStep("result", { inputFrom: "nodes.verify.content" }),
  ],
}).workflow;

const runRecoveryWorkflow = async (projectRoot: string, paths: RecoveryRoot, comparisonCount: number): Promise<VerificationEvidence> => {
  const verificationTool = tool<
    { taskId: string; comparisonCount: number; evidenceDirectory: string; workRoot: string },
    VerificationEvidence
  >({
    name: "run_recovery_verifier",
    description: "Run the real PatchProof Verifier with resumable batch evidence.",
    inputSchema: {
      taskId: "string",
      comparisonCount: "number",
      evidenceDirectory: "string",
      workRoot: "string",
    },
    execute: (input) => verifySavedEngineerTask({
      projectRoot,
      taskId: input.taskId,
      source: "development",
      comparisonCount: input.comparisonCount,
      evidenceDirectory: input.evidenceDirectory,
      workRoot: input.workRoot,
    }),
  });
  const tools = new ToolRegistry({ validateInput: true });
  tools.register(verificationTool);
  const runId = `patchproof-recovery-${basename(paths.root)}`;
  const workflow = recoveryWorkflow(verificationTool);
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools, autoTracing: false }),
    durability: "sync",
    onCheckpoint: async (checkpoint, context) => {
      const input = { taskId: RECOVERY_TASK_ID, comparisonCount, evidenceDirectory: paths.evidenceDirectory, workRoot: join(paths.workRoot, RECOVERY_TASK_ID) };
      atomicJson(paths.omegaCheckpointPath, {
        workflowRunId: context.workflowRunId,
        workflowId: context.workflowId,
        input,
        checkpoint,
        updatedAt: new Date().toISOString(),
      } satisfies SavedRecoveryCheckpoint);
    },
  });
  if (existsSync(paths.omegaCheckpointPath)) {
    const saved = JSON.parse(readFileSync(paths.omegaCheckpointPath, "utf8")) as SavedRecoveryCheckpoint;
    return (await runner.resume(workflow, { input: saved.input as unknown as JsonObject }, { checkpoint: saved.checkpoint, runId: saved.workflowRunId })).output as unknown as VerificationEvidence;
  }
  const result = await runner.run(workflow, {
    input: { taskId: RECOVERY_TASK_ID, comparisonCount, evidenceDirectory: paths.evidenceDirectory, workRoot: join(paths.workRoot, RECOVERY_TASK_ID) } as unknown as JsonObject,
  });
  return result.output as unknown as VerificationEvidence;
};

export const runRecoveryWorker = async (options: { projectRoot?: string; recoveryRoot: string; comparisonCount?: number }): Promise<VerificationEvidence> => {
  const projectRoot = resolve(options.projectRoot ?? process.cwd());
  const paths = recoveryPaths(resolve(options.recoveryRoot));
  return runRecoveryWorkflow(projectRoot, paths, options.comparisonCount ?? RECOVERY_COMPARISON_COUNT);
};

const spawnWorker = (projectRoot: string, paths: RecoveryRoot, comparisonCount: number): ChildProcess => spawn(
  process.execPath,
  childArgs(projectRoot, paths, comparisonCount),
  { cwd: projectRoot, stdio: "inherit", windowsHide: false },
);

const waitForExit = (child: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null }> => new Promise((resolvePromise, reject) => {
  child.once("error", reject);
  child.once("exit", (code, signal) => resolvePromise({ code, signal }));
});

const readProgress = (path: string): ComparisonProgress => JSON.parse(readFileSync(path, "utf8")) as ComparisonProgress;

const waitForIntermediateCheckpoint = async (paths: RecoveryRoot, comparisonCount: number, child: ChildProcess): Promise<ComparisonProgress> => {
  const started = Date.now();
  while (Date.now() - started < 120_000) {
    if (existsSync(paths.progressPath)) {
      const progress = readProgress(paths.progressPath);
      if (progress.nextComparisonIndex > 0 && progress.nextComparisonIndex < comparisonCount) return progress;
    }
    if (child.exitCode !== null) throw new Error("Recovery child completed before an unfinished batch checkpoint was written");
    await sleepForObservation(25);
  }
  throw new Error("Timed out waiting for a real intermediate verification checkpoint");
};

const resultShape = (result: VerificationEvidence) => ({
  comparisonCount: result.comparisonCount,
  matchingComparisons: result.matchingComparisons,
  mismatchCount: result.mismatchCount,
  finalVerdict: result.finalVerdict,
  patchIdentity: result.patchIdentity,
  inputTrace: result.inputTrace,
});

const markdownForRecovery = (evidence: RecoveryEvidence): string => `# PatchProof Recovery Evidence\n\n**${evidence.source}** · ${evidence.shiftId}\n\n- Interrupted child process: ${evidence.interrupted ? "yes" : "no"}\n- Original PID: ${evidence.originalProcessId}\n- New resume PID: ${evidence.newProcessId}\n- Started: ${evidence.startedAt}\n- Terminated: ${evidence.terminationTime}\n- Resumed: ${evidence.resumeTimestamp}\n- Omega checkpoint before termination: ${evidence.omegaCheckpointPath}\n- Omega completed nodes before termination: ${evidence.omegaCompletedNodesBeforeTermination.join(", ")}\n- Last completed comparison before termination: ${evidence.lastCompletedComparison}\n- First comparison actually evaluated after recovery: ${evidence.firstComparisonAfterRecovery}\n- Original process evaluated comparisons: ${evidence.originalProcessEvaluatedComparisons}\n- Resumed process evaluated comparisons: ${evidence.resumedProcessEvaluatedComparisons}\n- Input trace matched uninterrupted reference: ${evidence.inputTraceMatchedReference}\n- Completed operations skipped during resume: ${evidence.completedOperationsSkipped}\n- Uncheckpointed work retried: ${evidence.uncheckpointedWorkRetried ?? "Not observable after forced termination"}\n- Final comparisons: ${evidence.finalComparisonCount}\n- Repeated completed operations: ${evidence.repeatedCompletedOperations}\n- Tirion invocations during recovery: ${evidence.tirionInvocationsDuringRecovery ?? "Outside controlled verification scope"}\n- Recovery duration: ${evidence.recoveryDurationMs} ms\n\n## Final result\n\n- Verdict: ${evidence.finalVerificationResult.finalVerdict}\n- Matching comparisons: ${evidence.finalVerificationResult.matchingComparisons}\n- Mismatches: ${evidence.finalVerificationResult.mismatchCount}\n\n## Reference result\n\n- Verdict: ${evidence.referenceVerificationResult.finalVerdict}\n- Matching comparisons: ${evidence.referenceVerificationResult.matchingComparisons}\n- Mismatches: ${evidence.referenceVerificationResult.mismatchCount}\n\nRecovery evidence is stored separately from official overnight evidence.\n`;

export const recoveryEvidenceSummary = (evidence: RecoveryEvidence): Record<string, unknown> => ({
  shiftId: evidence.shiftId,
  taskId: evidence.taskId,
  interrupted: evidence.interrupted,
  originalProcessId: evidence.originalProcessId,
  newProcessId: evidence.newProcessId,
  omegaCompletedNodesBeforeTermination: evidence.omegaCompletedNodesBeforeTermination,
  lastCompletedComparison: evidence.lastCompletedComparison,
  firstComparisonAfterRecovery: evidence.firstComparisonAfterRecovery,
  originalProcessEvaluatedComparisons: evidence.originalProcessEvaluatedComparisons,
  resumedProcessEvaluatedComparisons: evidence.resumedProcessEvaluatedComparisons,
  inputTraceMatchedReference: evidence.inputTraceMatchedReference,
  inputTraceBatches: evidence.inputTrace.length,
  completedOperationsSkipped: evidence.completedOperationsSkipped,
  repeatedCompletedOperations: evidence.repeatedCompletedOperations,
  uncheckpointedWorkRetried: evidence.uncheckpointedWorkRetried,
  tirionInvocationsDuringRecovery: evidence.tirionInvocationsDuringRecovery,
  finalComparisonCount: evidence.finalComparisonCount,
  finalVerificationResult: evidence.finalVerificationResult,
  referenceVerificationResult: evidence.referenceVerificationResult,
  recoveryRoot: evidence.paths.recoveryRoot,
});

export const runGenuineRecoveryTest = async (projectRoot = process.cwd()): Promise<RecoveryEvidence> => {
  const startedAt = new Date().toISOString();
  const shiftId = `recovery-test-${Date.now()}`;
  const root = join(projectRoot, "storage", "recovery-tests", shiftId);
  const paths = prepareRoot(projectRoot, root);
  const comparisonCount = RECOVERY_COMPARISON_COUNT;
  const started = Date.now();
  const crashChild = spawnWorker(projectRoot, paths, comparisonCount);
  const savedProgress = await waitForIntermediateCheckpoint(paths, comparisonCount, crashChild);
  if (crashChild.exitCode !== null) throw new Error("Recovery child was not alive when termination was requested");
  const originalProcessId = crashChild.pid ?? 0;
  const lastCheckpointCopy = join(root, "last-checkpoint.json");
  const omegaCheckpointCopy = join(root, "last-omega-checkpoint.json");
  copyFileSync(paths.progressPath, lastCheckpointCopy);
  copyFileSync(paths.omegaCheckpointPath, omegaCheckpointCopy);
  const omegaBeforeTermination = JSON.parse(readFileSync(omegaCheckpointCopy, "utf8")) as SavedRecoveryCheckpoint;
  const terminationTime = new Date().toISOString();
  const killRequested = crashChild.kill("SIGKILL");
  const termination = await waitForExit(crashChild);
  if (!killRequested) throw new Error("The dedicated recovery child could not be terminated");

  const resumeTimestamp = new Date().toISOString();
  const resumeChild = spawnWorker(projectRoot, paths, comparisonCount);
  const resumeProcessId = resumeChild.pid ?? 0;
  const resumeExit = await waitForExit(resumeChild);
  if (resumeExit.code !== 0) throw new Error(`Recovery resume process failed with code ${resumeExit.code}`);
  const resumed = JSON.parse(readFileSync(join(paths.verifierDirectory, `${RECOVERY_TASK_ID}.json`), "utf8")) as VerificationEvidence;

  const referenceRoot = join(root, "reference");
  const referencePaths = prepareRoot(projectRoot, referenceRoot);
  const referenceChild = spawnWorker(projectRoot, referencePaths, comparisonCount);
  const referenceExit = await waitForExit(referenceChild);
  if (referenceExit.code !== 0) throw new Error(`Reference process failed with code ${referenceExit.code}`);
  const reference = JSON.parse(readFileSync(join(referencePaths.verifierDirectory, `${RECOVERY_TASK_ID}.json`), "utf8")) as VerificationEvidence;
  const finalResult = resultShape(resumed);
  const referenceResult = resultShape(reference);
  const withoutTrace = (result: ReturnType<typeof resultShape>) => {
    const { inputTrace: _trace, ...summary } = result;
    return summary;
  };
  const finalSummary = withoutTrace(finalResult);
  const referenceSummary = withoutTrace(referenceResult);
  const inputTraceMatchedReference = JSON.stringify(resumed.inputTrace) === JSON.stringify(reference.inputTrace);
  if (JSON.stringify(finalResult) !== JSON.stringify(referenceResult) || !inputTraceMatchedReference) {
    throw new Error("Recovered verification result or generated-input trace did not match uninterrupted reference result");
  }
  if (resumed.firstEvaluatedComparisonIndex === null || resumed.firstEvaluatedComparisonIndex === undefined) {
    throw new Error("Resumed process did not record its first evaluated comparison index");
  }

  const evidence: RecoveryEvidence = {
    recoveryVersion: "recovery-v1",
    shiftId,
    taskId: RECOVERY_TASK_ID,
    source: "development-recovery-test",
    interrupted: true,
    originalProcessId,
    startedAt,
    lastPersistedCheckpoint: lastCheckpointCopy,
    omegaCheckpointPath: omegaCheckpointCopy,
    omegaCompletedNodesBeforeTermination: omegaBeforeTermination.checkpoint.completedNodeIds,
    lastCompletedComparison: savedProgress.nextComparisonIndex,
    terminationTime,
    terminationObserved: termination.code !== 0 || termination.signal !== null,
    newProcessId: resumeProcessId,
    resumeTimestamp,
    firstComparisonAfterRecovery: resumed.firstEvaluatedComparisonIndex + 1,
    originalProcessEvaluatedComparisons: savedProgress.evaluatedComparisonCount ?? savedProgress.nextComparisonIndex,
    resumedProcessEvaluatedComparisons: resumed.processEvaluatedComparisonCount ?? 0,
    inputTraceMatchedReference,
    inputTrace: resumed.inputTrace ?? [],
    completedOperationsSkipped: resumed.skippedCompletedOperations ?? 0,
    uncheckpointedWorkRetried: null,
    uncheckpointedWorkNote: "The killed process could have had work after its last atomic checkpoint; that amount cannot be observed after termination. The resumed process started at the saved checkpoint and recorded its actual first evaluation.",
    finalComparisonCount: resumed.comparisonCount,
    repeatedCompletedOperations: resumed.repeatedCompletedOperations ?? 0,
    tirionInvocationsDuringRecovery: null,
    tirionScopeNote: "Tirion is outside this controlled Verifier-only recovery test; no Engineer invocation is performed.",
    recoveryDurationMs: Date.now() - started,
    finalVerificationResult: finalSummary,
    referenceVerificationResult: referenceSummary,
    paths: { recoveryRoot: root, checkpoint: lastCheckpointCopy, evidenceDirectory: paths.evidenceDirectory },
  };
  atomicJson(join(root, "recovery-evidence.json"), evidence);
  writeFileSync(join(root, "recovery-evidence.md"), markdownForRecovery(evidence), "utf8");
  rmSync(referenceRoot, { recursive: true, force: true });
  return evidence;
};

export const startRecoveryDemo = (projectRoot = process.cwd()): { shiftId: string; root: string; pid: number } => {
  const shiftId = `recovery-demo-${Date.now()}`;
  const root = join(projectRoot, "storage", "recovery-demo");
  if (existsSync(root)) rmSync(root, { recursive: true, force: true });
  const paths = prepareRoot(projectRoot, root);
  const child = spawnWorker(projectRoot, paths, 2_000_000);
  atomicJson(join(root, "demo-process.json"), { shiftId, pid: child.pid, startedAt: new Date().toISOString(), root });
  return { shiftId, root, pid: child.pid ?? 0 };
};

export const resumeRecoveryDemo = async (projectRoot = process.cwd()): Promise<VerificationEvidence> => {
  const root = join(projectRoot, "storage", "recovery-demo");
  if (!existsSync(join(root, "recovery-manifest.json"))) throw new Error("No recovery demo checkpoint exists");
  return runRecoveryWorker({ projectRoot, recoveryRoot: root, comparisonCount: 2_000_000 });
};

export const recoveryStatus = (projectRoot = process.cwd()): Record<string, unknown> => {
  const root = join(projectRoot, "storage", "recovery-demo");
  const paths = recoveryPaths(root);
  const progress = existsSync(paths.progressPath) ? readProgress(paths.progressPath) : null;
  const evidencePath = join(paths.verifierDirectory, `${RECOVERY_TASK_ID}.json`);
  const evidence = existsSync(evidencePath) ? JSON.parse(readFileSync(evidencePath, "utf8")) : null;
  return {
    source: "development-recovery-demo",
    root,
    checkpoint: existsSync(paths.progressPath) ? paths.progressPath : null,
    completedComparison: progress?.nextComparisonIndex ?? evidence?.comparisonCount ?? 0,
    remainingComparisons: progress ? Math.max(0, (progress.verificationConfig?.comparisonCount ?? 2_000_000) - progress.nextComparisonIndex) : null,
    process: existsSync(join(root, "demo-process.json")) ? JSON.parse(readFileSync(join(root, "demo-process.json"), "utf8")) : null,
    verification: evidence,
  };
};

export const recoveryRootFromArgs = (args: string[]): string => {
  const index = args.indexOf("--recovery-root");
  if (index < 0 || !args[index + 1]) throw new Error("Recovery worker requires --recovery-root");
  return args[index + 1];
};

export const comparisonCountFromArgs = (args: string[], fallback: number): number => {
  const index = args.indexOf("--comparison-count");
  return index >= 0 && args[index + 1] ? Number(args[index + 1]) : fallback;
};
