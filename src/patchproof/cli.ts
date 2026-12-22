import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  DEVELOPMENT_ENGINEER_CANDIDATE,
  runTirionConnectivity,
} from "./agents/engineer.ts";
import { saveScoutEvidence, selectPatchCandidate } from "./agents/scout.ts";
import { verifySavedEngineerTask } from "./agents/verifier.ts";
import { generateReport, readReportStatus } from "./agents/reporter.ts";
import { loadDotEnv, requireLiveSonarConfig } from "./config.ts";
import { SonarCloudClient } from "./integrations/sonarcloud.ts";
import {
  defaultShiftInput,
  readShiftStatus,
  resumeShift,
  runShift,
  type ShiftInput,
} from "./workflow.ts";
import type { SonarIssue } from "./types.ts";
import {
  exportOvernightEvidence,
  generateOvernightReport,
  parseOvernightArgs,
  readOvernightStatus,
  resumeOvernight,
  runOvernight,
  runOvernightPreflight,
} from "./overnight.ts";
import {
  comparisonCountFromArgs,
  RECOVERY_COMPARISON_COUNT,
  recoveryRootFromArgs,
  recoveryStatus,
  recoveryEvidenceSummary,
  resumeRecoveryDemo,
  runGenuineRecoveryTest,
  runRecoveryWorker,
  startRecoveryDemo,
} from "./recovery.ts";

const fixtureIssues = (): SonarIssue[] => {
  const fixturePath = resolve(process.cwd(), defaultShiftInput.fixturePath);
  const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as {
    _fixture?: boolean;
    issues?: SonarIssue[];
  };
  if (fixture._fixture !== true) throw new Error("Fixture is not explicitly labeled");
  return fixture.issues ?? [];
};

const liveInput = (): ShiftInput => {
  loadDotEnv();
  const config = requireLiveSonarConfig();
  return {
    mode: "live",
    componentKey: config.projectKey,
    fixturePath: defaultShiftInput.fixturePath,
    engineerMode: "live",
    verificationMode: "live",
    reportMode: "live",
    candidateOverride: null,
  };
};

const printJson = (value: unknown): void => {
  console.log(JSON.stringify(value, null, 2));
};

const main = async (): Promise<void> => {
  const command = process.argv[2] ?? "status";
  const live = process.argv.includes("--live");

  if (command === "recovery-worker") {
    const result = await runRecoveryWorker({
      recoveryRoot: recoveryRootFromArgs(process.argv),
      comparisonCount: comparisonCountFromArgs(process.argv, RECOVERY_COMPARISON_COUNT),
    });
    printJson({
      taskId: result.taskId,
      processId: result.processId,
      resumedFromComparison: result.resumedFromComparison,
      firstEvaluatedComparisonIndex: result.firstEvaluatedComparisonIndex,
      lastEvaluatedComparisonIndex: result.lastEvaluatedComparisonIndex,
      processEvaluatedComparisonCount: result.processEvaluatedComparisonCount,
      evaluatedComparisonCount: result.evaluatedComparisonCount,
      repeatedCompletedOperations: result.repeatedCompletedOperations,
      comparisonCount: result.comparisonCount,
      matchingComparisons: result.matchingComparisons,
      mismatchCount: result.mismatchCount,
      finalVerdict: result.finalVerdict,
      inputTraceBatches: result.inputTrace?.length ?? 0,
    });
    return;
  }

  if (command === "recovery-test") {
    printJson(recoveryEvidenceSummary(await runGenuineRecoveryTest()));
    return;
  }

  if (command === "recovery-demo") {
    printJson(startRecoveryDemo());
    return;
  }

  if (command === "recovery-resume") {
    printJson(await resumeRecoveryDemo());
    return;
  }

  if (command === "recovery-status") {
    printJson(recoveryStatus());
    return;
  }

  if (command === "overnight-check") {
    printJson(await runOvernightPreflight());
    return;
  }

  if (command === "overnight") {
    const parsed = parseOvernightArgs(process.argv.slice(3));
    printJson(await runOvernight({ ...parsed }));
    return;
  }

  if (command === "overnight-status") {
    printJson(readOvernightStatus() ?? { status: "no-overnight-shift" });
    return;
  }

  if (command === "overnight-resume") {
    printJson(await resumeOvernight());
    return;
  }

  if (command === "overnight-report") {
    printJson(generateOvernightReport() ?? { status: "no-overnight-shift" });
    return;
  }

  if (command === "overnight-export") {
    const shiftIndex = process.argv.indexOf("--shift-id");
    const outputIndex = process.argv.indexOf("--output");
    if (shiftIndex < 0 || outputIndex < 0) throw new Error("overnight-export requires --shift-id <id> and --output <directory>");
    printJson({ shiftId: process.argv[shiftIndex + 1], output: exportOvernightEvidence(process.cwd(), process.argv[shiftIndex + 1], process.argv[outputIndex + 1]) });
    return;
  }

  if (command === "engineer-check") {
    printJson(await runTirionConnectivity());
    return;
  }

  if (command === "engineer") {
    if (!live) throw new Error("Use npm run engineer -- --live for live Engineer execution");
    const result = await runShift(liveInput());
    printJson({ source: "live", workflow: "patchproof-engineer", status: result.status, output: result.output });
    return;
  }

  if (command === "engineer-dev") {
    const result = await runShift({
      ...defaultShiftInput,
      engineerMode: "development",
      verificationMode: "development",
      reportMode: "development",
      candidateOverride: DEVELOPMENT_ENGINEER_CANDIDATE,
    });
    printJson({ source: "development-only", workflow: "patchproof-engineer", status: result.status, output: result.output });
    return;
  }

  if (command === "report") {
    const source = live ? "live" : "development";
    const shiftIndex = process.argv.indexOf("--shift-id");
    const previewIndex = process.argv.indexOf("--preview-dir");
    const shiftId = shiftIndex >= 0 ? process.argv[shiftIndex + 1] : undefined;
    printJson(generateReport({
      source,
      overnightStatePath: live && shiftId ? resolve(process.cwd(), "storage", "overnight", shiftId, "state.json") : undefined,
      outputDirectory: previewIndex >= 0 ? process.argv[previewIndex + 1] : undefined,
    }));
    return;
  }

  if (command === "report-status") {
    const source = live ? "live" : "development";
    printJson(readReportStatus(process.cwd(), source) ?? { status: "no-report" });
    return;
  }

  if (command === "verify") {
    const taskIndex = process.argv.indexOf("--task");
    const taskId = taskIndex >= 0 ? process.argv[taskIndex + 1] : undefined;
    if (live && !taskId) {
      printJson({
        source: "live",
        finalVerdict: "INCONCLUSIVE",
        qualityGateStatus: "PENDING",
        error: "No live Engineer evidence found; run Engineer first. Development evidence is not used.",
      });
      return;
    }
    if (!taskId) throw new Error("Verification requires --task <engineer-task-id>");
    const evidence = await verifySavedEngineerTask({
      taskId,
      source: live ? "live" : "development",
    });
    printJson(evidence);
    return;
  }

  if (command === "verify-status") {
    const source = live ? "live" : "development";
    const taskIndex = process.argv.indexOf("--task");
    const taskId = taskIndex >= 0 ? process.argv[taskIndex + 1] : undefined;
    if (!taskId) throw new Error("Verification status requires --task <engineer-task-id>");
    const result = await verifySavedEngineerTask({ taskId, source });
    printJson({ ...result, duplicateSkipped: true });
    return;
  }

  if (command === "scout") {
    if (!live) {
      printJson({
        source: "fixture",
        fixture: defaultShiftInput.fixturePath,
        findings: fixtureIssues().length,
        candidate: selectPatchCandidate(fixtureIssues()),
      });
      saveScoutEvidence(process.cwd(), "fixture", {
        source: "fixture",
        executedAt: new Date().toISOString(),
        issueCount: fixtureIssues().length,
        qualityGate: null,
        candidate: selectPatchCandidate(fixtureIssues()),
      });
      return;
    }

    const input = liveInput();
    const config = requireLiveSonarConfig();
    const client = new SonarCloudClient({ baseUrl: config.url, token: config.token });
    const issues = await client.listOpenIssues(input.componentKey);
    const qualityGate = await client.getQualityGateStatus(input.componentKey);
    printJson({
      source: "live",
      projectKey: input.componentKey,
      findings: issues.length,
      qualityGate,
      candidate: selectPatchCandidate(issues),
    });
    saveScoutEvidence(process.cwd(), "live", {
      source: "live",
      executedAt: new Date().toISOString(),
      issueCount: issues.length,
      qualityGate,
      candidate: selectPatchCandidate(issues),
    });
    return;
  }

  if (command === "shift") {
    const pauseAfter = process.argv.includes("--pause-after-retrieve")
      ? "retrieve-issues"
      : undefined;
    const input = live ? liveInput() : defaultShiftInput;
    const result = await runShift(input, { pauseAfter });
    printJson({
      source: input.mode,
      workflow: "patchproof-maintenance-shift",
      status: result.status,
      runId: result.id,
      checkpoints: result.checkpoints.length,
      output: result.output,
    });
    return;
  }

  if (command === "resume") {
    const result = await resumeShift();
    printJson({
      workflow: "patchproof-maintenance-shift",
      status: result.status,
      runId: result.id,
      checkpoints: result.checkpoints.length,
      output: result.output,
    });
    return;
  }

  if (command === "status") {
    printJson(readShiftStatus() ?? { status: "no-shift-checkpoint" });
    return;
  }

  console.error("Usage: engineer-check | engineer-dev | engineer --live | verify --task <id> [--live] | verify-status --task <id> [--live] | report [--live] | report-status [--live] | scout [--live] | shift [--live] [--pause-after-retrieve] | resume | status | recovery-test | recovery-demo | recovery-status | recovery-resume | overnight-check | overnight -- --live --minutes 15 | overnight-status | overnight-resume | overnight-report");
  process.exitCode = 1;
};

await main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "PatchProof command failed";
  console.error(JSON.stringify({ error: message }, null, 2));
  process.exitCode = 1;
});
