import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatDuration,
  formatStatus,
  formatTimestampIST,
  generateReport,
  readReportStatus,
  redactSecrets,
} from "./reporter.js";

const root = (): string => mkdtempSync(join(tmpdir(), "patchproof-reporter-test-"));

const writeEvidence = (projectRoot: string): void => {
  mkdirSync(join(projectRoot, "storage", "engineer-development"), { recursive: true });
  mkdirSync(join(projectRoot, "storage", "verifier-development"), { recursive: true });
  writeFileSync(join(projectRoot, "storage", "engineer-development", "task.json"), JSON.stringify({
    taskId: "task",
    source: "development",
    originalCommit: "abc123",
    sourceIssueId: "issue-1",
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:00:01.000Z",
    status: "PROPOSED",
    targetFile: "src/minicart/cart.ts",
    changedFiles: ["src/minicart/cart.ts"],
    changeSummary: "Readable discount total",
  }));
  writeFileSync(join(projectRoot, "storage", "verifier-development", "task.json"), JSON.stringify({
    taskId: "task",
    engineerEvidenceReference: "storage/engineer-development/task.json",
    originalCommit: "abc123",
    patchIdentity: "hash",
    verificationTimestamp: "2026-01-01T00:00:03.000Z",
    verificationDurationMs: 200,
    originalTests: { passed: true, testsPassed: 19, durationMs: 50, output: "" },
    modifiedTests: { passed: true, testsPassed: 19, durationMs: 50, output: "" },
    comparisonCount: 10000,
    matchingComparisons: 10000,
    mismatchCount: 0,
    mismatches: [],
    finalVerdict: "PASSED_LOCAL_CHECKS",
    qualityGateStatus: "PENDING",
    verificationConfig: { version: "verifier-v2", comparisonCount: 10000, seed: 1, timeoutMs: 1000 },
    source: "development",
  }));
};

describe("Reporter", () => {
  it("generates separate development report files with real metrics", () => {
    const projectRoot = root();
    writeEvidence(projectRoot);
    const result = generateReport({ projectRoot, source: "development" });
    expect(existsSync(result.htmlPath)).toBe(true);
    expect(existsSync(result.jsonPath)).toBe(true);
    expect(existsSync(result.markdownPath)).toBe(true);
    expect(result.report.developmentLabel).toContain("DEVELOPMENT RUN");
    expect(result.report.metrics.behaviourComparisons).toBe(10000);
    expect(result.report.metrics.issuesDiscovered).toBeNull();
    expect(result.report.metrics.eligibleTasks).toBe(1);
    expect(result.report.scout.status).toBe("DEVELOPMENT TASK");
    expect(result.report.change.summary).toContain("totalDiscount");
    expect(result.report.qualityGate.status).toBe("PENDING");
  });

  it("escapes HTML and redacts secrets", () => {
    const projectRoot = root();
    writeEvidence(projectRoot);
    writeFileSync(join(projectRoot, "storage", "engineer-development", "task.json"), JSON.stringify({
      taskId: "<script>", source: "development", originalCommit: "abc", startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:00:01Z", status: "PROPOSED", targetFile: "src/minicart/cart.ts", changedFiles: [], changeSummary: "SONARQUBE_TOKEN=secret-value"
    }));
    const result = generateReport({ projectRoot, source: "development" });
    const html = readFileSync(result.htmlPath, "utf8");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("secret-value");
    expect(redactSecrets("Bearer secret-value")).toContain("[REDACTED]");
  });

  it("creates an honest empty report when evidence is missing", () => {
    const result = generateReport({ projectRoot: root(), source: "live" });
    expect(result.report.status).toBe("NO_EVIDENCE");
    expect(result.report.metrics.behaviourComparisons).toBe(0);
    expect(result.report.metrics.issuesDiscovered).toBeNull();
    expect(result.report.developmentLabel).toBeNull();
    expect(result.report.verifier.verdict).toBeNull();
    expect(result.report.scout.status).toBe("UNAVAILABLE");
  });

  it("keeps live and development report directories separate", () => {
    const projectRoot = root();
    writeEvidence(projectRoot);
    const development = generateReport({ projectRoot, source: "development" });
    const live = generateReport({ projectRoot, source: "live" });
    expect(development.htmlPath).not.toBe(live.htmlPath);
    expect(readReportStatus(projectRoot, "development")?.source).toBe("development");
    expect(readReportStatus(projectRoot, "live")?.source).toBe("live");
  });

  it("formats statuses, timestamps, and short durations for people", () => {
    expect(formatStatus("PASSED_LOCAL_CHECKS")).toBe("Local checks passed");
    expect(formatStatus("PROPOSED")).toBe("Proposed for review");
    expect(formatDuration(44646)).toBe("44.6s");
    expect(formatTimestampIST("2026-01-01T00:00:00.000Z")).toContain("IST");
  });

  it("does not show a match percentage when there are zero comparisons", () => {
    const projectRoot = root();
    mkdirSync(join(projectRoot, "storage", "engineer-development"), { recursive: true });
    mkdirSync(join(projectRoot, "storage", "verifier-development"), { recursive: true });
    writeFileSync(join(projectRoot, "storage", "verifier-development", "empty.json"), JSON.stringify({
      taskId: "task",
      verificationTimestamp: "2026-01-01T00:00:01.000Z",
      comparisonCount: 0,
      matchingComparisons: 0,
      mismatchCount: 0,
      mismatches: [],
      finalVerdict: "INCONCLUSIVE",
      qualityGateStatus: "NOT_AVAILABLE",
    }));
    const result = generateReport({ projectRoot, source: "development" });
    const html = readFileSync(result.htmlPath, "utf8");
    expect(html).toContain("No comparisons were recorded");
    expect(html).not.toContain("100% observed match");
  });

  it("reports a completed no-eligible live shift without stale patch evidence", () => {
    const projectRoot = root();
    const shiftId = "shift-preview";
    const state = {
      version: "overnight-v1", shiftId, mode: "live", rehearsal: true,
      startedAt: "2026-01-01T00:00:00.000Z", intendedFinishAt: "2026-01-01T00:15:00.000Z", endedAt: "2026-01-01T00:15:02.000Z",
      originalCommit: "abc", durationMs: 900000, scoutIntervalMs: 120000, regressionIntervalMs: 60000,
      nextScheduledAt: "2026-01-01T00:15:02.000Z", status: "COMPLETED", completedCycles: 15,
      completedTaskFingerprints: [], regressionScenarioIds: [], successfulOperations: 30, failedOperations: 0, skippedOperations: 0,
      activeProcessingMs: 17500, scheduledWaitingMs: 882500, downtimeMs: 0, lastCheckpointAt: "2026-01-01T00:15:02.000Z",
      lastSonar: { requestedAt: "2026-01-01T00:14:00.000Z", revision: "abc", findings: 0, qualityGateStatus: "OK", eligibleCandidate: null, skippedCandidates: [], connectionFailure: null },
      lastRegression: { batchId: "b", seed: 1, startedAt: "2026-01-01T00:14:00.000Z", endedAt: "2026-01-01T00:14:01.000Z", durationMs: 1, scenarioCount: 1000, executionCount: 1000, passedCount: 1000, failedCount: 0, skippedCount: 0, uniqueInputCount: 1000, repeatedBoundaryCount: 10, categoryCounts: {}, inputFingerprints: [], scenarioIds: [], failures: [] },
      failures: [], recoveryHistory: [], liveSonarQueries: 8, uniqueIssuesDiscovered: 0, eligibleMaintenanceTasks: 0,
      engineerProposals: 0, verifiedPatches: 0, rejectedPatches: 0, comparisonMismatches: 0, currentEngineerTaskId: null, currentVerifierTaskId: null,
    };
    mkdirSync(join(projectRoot, "storage", "overnight", shiftId), { recursive: true });
    mkdirSync(join(projectRoot, "runs", shiftId), { recursive: true });
    writeFileSync(join(projectRoot, "storage", "overnight", shiftId, "state.json"), JSON.stringify(state));
    writeFileSync(join(projectRoot, "runs", shiftId, "regression-results.json"), JSON.stringify([state.lastRegression]));
    writeFileSync(join(projectRoot, "runs", shiftId, "events.jsonl"), JSON.stringify({ timestamp: state.startedAt, kind: "shift-start", detail: "started" }) + "\n");
    const result = generateReport({ projectRoot, source: "live", overnightStatePath: join("storage", "overnight", shiftId, "state.json"), outputDirectory: join("preview", shiftId) });
    expect(result.report.status).toBe("COMPLETED_NO_ELIGIBLE_FIXES");
    expect(result.report.summary).toContain("No eligible maintenance issues were found");
    expect(result.report.qualityGate.status).toBe("PASSED");
    expect(result.report.patchQualityGate.status).toBe("NOT_APPLICABLE");
    expect(result.report.metrics.rejectedPatches).toBe(0);
    expect(result.report.verifier.status).toBe("Skipped");
    expect(result.report.change.taskId).toBeNull();
    expect(result.htmlPath).toContain("preview");
  });

  it("orders recorded timeline events chronologically", () => {
    const projectRoot = root();
    writeEvidence(projectRoot);
    const report = generateReport({ projectRoot, source: "development" }).report;
    const timestamps = report.timeline.map((event) => Date.parse(event.timestamp));
    expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));
  });
});
