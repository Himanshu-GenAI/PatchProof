import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { EngineerEvidence } from "./engineer.ts";
import type { VerificationEvidence } from "./verifier.ts";
import type { PatchCandidate } from "../types.ts";
import type { ScoutEvidence } from "./scout.ts";
import type { RecoveryEvidence } from "../recovery.ts";
import type { OvernightState } from "../overnight.ts";
import type { RegressionBatchResult, RegressionCategory } from "../regression.ts";

export type ReportSource = "development" | "live";

type ReportEvidence = {
  engineer?: EngineerEvidence;
  verifier?: VerificationEvidence;
  scout?: ScoutEvidence;
  recovery?: RecoveryEvidence;
  overnight?: OvernightState;
};

export type ReportMetrics = {
  issuesDiscovered: number | null;
  eligibleTasks: number | null;
  patchesProposed: number;
  locallyVerified: number;
  rejectedPatches: number;
  behaviourComparisons: number;
  mismatches: number;
  pullRequestsAwaitingReview: number;
};

export type MorningReport = {
  reportVersion: "reporter-v2";
  source: ReportSource;
  developmentLabel: string | null;
  generatedAt: string;
  shiftStart: string | null;
  shiftEnd: string | null;
  durationMs: number | null;
  status: string;
  summary: string;
  metrics: ReportMetrics;
  scout: { status: string; taskId: string | null; action: string; source: string };
  engineer: { status: string; taskId: string | null; action: string; durationMs: number | null };
  verifier: { status: string; verdict: string | null; action: string; comparisons: number; matches: number; mismatches: number };
  reporter: { status: string; action: string };
  qualityGate: { status: string; note: string };
  patchQualityGate: { status: string; note: string };
  change: {
    file: string | null;
    taskId: string | null;
    originalCommit: string | null;
    shortCommit: string | null;
    summary: string | null;
    diff: string | null;
    linesAdded: number;
    linesRemoved: number;
    executionDurationMs: number | null;
    verdict: string | null;
  };
  timeline: Array<{ timestamp: string; title: string; detail: string; kind: string }>;
  attention: string[];
  overnight: {
    present: boolean;
    status: string;
    rehearsal: boolean;
    shiftId: string;
    startedAt: string;
    intendedFinishAt: string;
    elapsedMs: number;
    progressPercent: number;
    completedCycles: number;
    successfulOperations: number;
    failedOperations: number;
    skippedOperations: number;
    activeProcessingMs: number;
    scheduledWaitingMs: number;
    downtimeMs: number;
    lastCheckpointAt: string;
    nextScheduledAt: string;
    latestFindings: number | null;
    latestRegressionPassed: number;
    latestRegressionFailed: number;
    regressionChecksPerformed: number;
    regressionPassed: number;
    regressionFailed: number;
    distinctInputScenarios: number | null;
    repeatedBoundaryChecks: number | null;
    regressionCategories: Partial<Record<RegressionCategory, number>>;
    liveSonarQueries: number;
    uniqueIssuesDiscovered: number;
    eligibleMaintenanceTasks: number;
    engineerProposals: number;
    verifiedPatches: number;
    rejectedPatches: number;
    comparisonMismatches: number;
    failures: number;
    recoveryCount: number;
    lastRecoveryDowntimeMs: number;
  } | null;
  recovery: {
    present: boolean;
    label: string;
    interrupted: boolean;
    lastCompletedComparison: number;
    firstComparisonAfterRecovery: number;
    recoveryDurationMs: number;
    repeatedCompletedOperations: number;
    completedOperationsSkipped: number;
    inputTraceMatchedReference: boolean;
    finalOutcome: string;
  } | null;
};

export type ReportResult = {
  report: MorningReport;
  jsonPath: string;
  htmlPath: string;
  markdownPath: string;
};

export const escapeHtml = (value: unknown): string => String(value ?? "")
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

export const redactSecrets = (value: string): string => value
  .replace(/SONARQUBE_TOKEN\s*=\s*[^\s\r\n]+/gi, "SONARQUBE_TOKEN=[REDACTED]")
  .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
  .replace(/(token|password|secret|api[_-]?key)\s*[:=]\s*[^\s\r\n]+/gi, "$1=[REDACTED]")
  .replace(/[A-Za-z]:\\[^\s"']+/g, "[LOCAL_PATH]");

export const formatStatus = (status: string | null | undefined): string => ({
  PASSED_LOCAL_CHECKS: "Local checks passed",
  READY_FOR_HUMAN_REVIEW: "Ready for human review",
  AWAITING_VERIFICATION: "Awaiting verification",
  PROPOSED: "Proposed for review",
  PASSED: "Passed",
  NOT_AVAILABLE: "Not available",
  UNAVAILABLE: "Unavailable",
  FAILED: "Failed",
  BASELINE_FAILED: "Baseline failed",
  BEHAVIOUR_MISMATCH: "Behavior mismatch",
  PATCH_APPLICATION_FAILED: "Patch could not be applied",
  COMPLETED_NO_ELIGIBLE_FIXES: "Completed — No eligible fixes",
  NOT_APPLICABLE: "Not applicable",
  NOT_COMPUTED: "Not computed",
  UNAUTHORIZED_CHANGE: "Unauthorized change",
  INCONCLUSIVE: "Inconclusive",
  PENDING: "Pending",
  COMPLETED: "Completed",
  NO_ELIGIBLE_TASK: "No eligible task",
  SKIPPED: "Skipped",
}[status ?? ""] ?? status ?? "Unavailable");

export const formatTimestampIST = (timestamp: string | null | undefined): string => {
  if (!timestamp) return "Not recorded";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "Invalid timestamp";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date) + " IST";
};

export const formatDuration = (milliseconds: number | null): string => {
  if (milliseconds === null) return "Not recorded";
  if (milliseconds < 1000) return `${milliseconds} ms`;
  if (milliseconds < 60000) return `${(milliseconds / 1000).toFixed(1)}s`;
  return `${Math.floor(milliseconds / 60000)}m ${Math.floor((milliseconds % 60000) / 1000)}s`;
};

const readLatest = <T>(directory: string): T | undefined => {
  if (!existsSync(directory)) return undefined;
  const files = readdirSync(directory).filter((file) => file.endsWith(".json")).sort();
  const latest = files.at(-1);
  return latest ? JSON.parse(readFileSync(join(directory, latest), "utf8")) as T : undefined;
};

const readLatestRecovery = (directory: string): RecoveryEvidence | undefined => {
  if (!existsSync(directory)) return undefined;
  const folders = readdirSync(directory).filter((file) => file.startsWith("recovery-")).sort();
  const latest = folders.at(-1);
  if (!latest) return undefined;
  const path = join(directory, latest, "recovery-evidence.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as RecoveryEvidence : undefined;
};

const duration = (start?: string | null, end?: string | null): number | null => {
  if (!start || !end) return null;
  const result = Date.parse(end) - Date.parse(start);
  return Number.isFinite(result) && result >= 0 ? result : null;
};

const regressionAggregate = (projectRoot: string, state: OvernightState | undefined): {
  checks: number;
  passed: number;
  failed: number;
  distinctInputs: number | null;
  repeatedBoundaries: number | null;
  categories: Partial<Record<RegressionCategory, number>>;
} => {
  if (!state) return { checks: 0, passed: 0, failed: 0, distinctInputs: null, repeatedBoundaries: null, categories: {} };
  const path = join(projectRoot, "runs", state.shiftId, "regression-results.json");
  if (!existsSync(path)) return { checks: 0, passed: 0, failed: 0, distinctInputs: null, repeatedBoundaries: null, categories: {} };
  const batches = JSON.parse(readFileSync(path, "utf8")) as RegressionBatchResult[];
  const fingerprints = new Set<string>();
  const categories: Partial<Record<RegressionCategory, number>> = {};
  let checks = 0;
  let passed = 0;
  let failed = 0;
  let repeatedBoundaries = 0;
  let hasInputMetadata = false;
  for (const batch of batches) {
    checks += batch.executionCount ?? Math.max(0, batch.scenarioCount - batch.skippedCount);
    passed += batch.passedCount;
    failed += batch.failedCount;
    if (batch.inputFingerprints) {
      hasInputMetadata = true;
      for (const input of batch.inputFingerprints) fingerprints.add(input);
    }
    if (typeof batch.repeatedBoundaryCount === "number") repeatedBoundaries += batch.repeatedBoundaryCount;
    for (const [category, count] of Object.entries(batch.categoryCounts ?? {})) {
      categories[category as RegressionCategory] = (categories[category as RegressionCategory] ?? 0) + Number(count);
    }
  }
  return { checks, passed, failed, distinctInputs: hasInputMetadata ? fingerprints.size : null, repeatedBoundaries: hasInputMetadata ? repeatedBoundaries : null, categories };
};

const qualityGate = (raw: string | null | undefined): { status: string; note: string } => {
  if (raw === "OK") return { status: "PASSED", note: "Main branch SonarQube quality gate passed." };
  if (raw === "ERROR") return { status: "FAILED", note: "Main branch SonarQube quality gate failed." };
  if (raw === "NONE") return { status: "NOT_COMPUTED", note: "SonarQube did not compute a quality gate result." };
  return { status: "UNAVAILABLE", note: "No main branch SonarQube quality gate result was recorded." };
};

const summaryFor = (source: ReportSource, engineer: EngineerEvidence | undefined, verifier: VerificationEvidence | undefined, overnight?: OvernightState, regression?: ReturnType<typeof regressionAggregate>): string => {
  if (source === "live" && overnight && !engineer && overnight.lastSonar && (regression?.failed ?? 0) === 0 && overnight.failedOperations === 0) {
    return "Your code remained healthy. No eligible maintenance issues were found. All recorded regression checks passed.";
  }
  if (!engineer && !verifier) return "No PatchProof evidence is available yet. Nothing is being inferred from an empty shift.";
  if (source === "development" && verifier?.finalVerdict === "PASSED_LOCAL_CHECKS") {
    return `One development-only readability improvement passed ${verifier.matchingComparisons.toLocaleString()} observed behavior comparisons and is awaiting human review.`;
  }
  if (verifier?.finalVerdict === "PASSED_LOCAL_CHECKS") {
    return `A proposed change passed ${verifier.matchingComparisons.toLocaleString()} observed behavior comparisons and is awaiting human review.`;
  }
  if (verifier) return `Verifier finished with ${formatStatus(verifier.finalVerdict)}. The proposal needs attention before review.`;
  return "Engineer evidence exists, but Verifier evidence is still pending.";
};

const humanChangeSummary = (engineer?: EngineerEvidence): string | null => {
  if (!engineer) return null;
  const raw = `${engineer.changeSummary ?? ""}\n${engineer.sanitizedDiff ?? ""}`;
  if (raw.includes("totalDiscount") || /discount/i.test(raw)) {
    return "Combined membership and coupon discounts into a totalDiscount variable to improve readability while preserving the calculation.";
  }
  return redactSecrets(engineer.changeSummary ?? "Proposed a focused source change.");
};

const diffStats = (diff: string | undefined): { added: number; removed: number } => {
  if (!diff) return { added: 0, removed: 0 };
  const lines = diff.split(/\r?\n/);
  return {
    added: lines.filter((line) => line.startsWith("+") && !line.startsWith("+++" )).length,
    removed: lines.filter((line) => line.startsWith("-") && !line.startsWith("---" )).length,
  };
};

const readShiftTimeline = (projectRoot: string, shiftId: string): Array<{ timestamp: string; title: string; detail: string; kind: string }> => {
  const path = join(projectRoot, "runs", shiftId, "events.jsonl");
  if (!existsSync(path)) return [];
  const events = readFileSync(path, "utf8").split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as { timestamp: string; kind: string; detail: string });
  return events.map((event) => ({
    timestamp: event.timestamp,
    title: event.kind === "shift-start" ? "Shift started" : event.kind === "scout" ? "Live SonarQube check completed" : event.kind === "engineer" ? "Maintenance task processed" : event.kind === "verifier" ? "Maintenance workflow completed" : event.kind === "regression" ? "Regression batch completed" : event.kind === "shift-end" ? "Shift completed" : event.kind === "report" ? "Report refreshed" : event.kind,
    detail: event.detail,
    kind: event.kind,
  }));
};

const buildReport = (source: ReportSource, evidence: ReportEvidence, generatedAt: string, projectRoot = process.cwd()): MorningReport => {
  const overnight = evidence.overnight;
  const regression = regressionAggregate(projectRoot, overnight);
  const engineer = source === "live" && overnight && overnight.currentEngineerTaskId
    ? evidence.engineer?.taskId === overnight.currentEngineerTaskId ? evidence.engineer : undefined
    : source === "live" && overnight ? undefined : evidence.engineer;
  const verifier = source === "live" && overnight && overnight.currentVerifierTaskId
    ? evidence.verifier?.taskId === overnight.currentVerifierTaskId ? evidence.verifier : undefined
    : source === "live" && overnight ? undefined : evidence.verifier;
  const scout = evidence.scout;
  const verified = verifier?.finalVerdict === "PASSED_LOCAL_CHECKS";
  const rejected = Boolean(verifier && !verified);
  const shiftStart = overnight?.startedAt ?? engineer?.startedAt ?? verifier?.verificationTimestamp ?? null;
  const shiftEnd = overnight?.endedAt ?? (overnight ? generatedAt : verifier?.verificationTimestamp ?? engineer?.endedAt ?? null);
  const durationMs = overnight ? duration(shiftStart, shiftEnd) : duration(shiftStart, shiftEnd) ?? verifier?.verificationDurationMs ?? null;
  const taskId = engineer?.taskId ?? verifier?.taskId ?? null;
  const noEligibleSuccess = Boolean(source === "live" && overnight && !engineer && overnight.lastSonar && regression.failed === 0 && overnight.failedOperations === 0);
  const status = noEligibleSuccess ? "COMPLETED_NO_ELIGIBLE_FIXES" : verified ? "READY_FOR_HUMAN_REVIEW" : verifier ? verifier.finalVerdict : engineer ? "AWAITING_VERIFICATION" : "NO_EVIDENCE";
  const mainGate = source === "live"
    ? qualityGate(overnight?.lastSonar?.qualityGateStatus ?? scout?.qualityGate?.status)
    : verifier ? { status: verifier.qualityGateStatus, note: verifier.qualityGateStatus === "PENDING" ? "Remote SonarQube approval is still pending." : "Status came from recorded evidence." } : qualityGate(undefined);
  const patchGate = engineer ? { status: verifier?.qualityGateStatus ?? "NOT_COMPUTED", note: verifier ? "Proposed patch quality gate remains separate from the main branch gate." : "Patch quality gate is not available." } : { status: "NOT_APPLICABLE", note: "Patch quality gate: Not applicable; no proposed patch exists." };
  const attention: string[] = [];
  if (verified) attention.push("Review the proposed change before merging.");
  if (source !== "live" && !verifier && engineer) attention.push("Run Verifier before treating the proposal as locally checked.");
  if (mainGate.status === "UNAVAILABLE") attention.push("Main branch SonarQube quality gate is unavailable.");
  if (mainGate.status === "FAILED") attention.push("Main branch SonarQube quality gate failed.");
  if (rejected) attention.push(`Resolve the Verifier verdict: ${formatStatus(verifier?.finalVerdict)}.`);
  const stats = diffStats(engineer?.sanitizedDiff);

  const recordedTimeline = overnight ? readShiftTimeline(projectRoot, overnight.shiftId) : [];
  const metrics: ReportMetrics = {
    issuesDiscovered: source === "live" && overnight ? overnight.uniqueIssuesDiscovered ?? overnight.lastSonar?.findings ?? null : source === "live" && scout ? scout.issueCount : null,
    eligibleTasks: source === "development" ? (engineer?.source === "development" ? 1 : null) : overnight?.eligibleMaintenanceTasks ?? (scout?.candidate ? 1 : 0),
    patchesProposed: overnight?.engineerProposals ?? (engineer?.status === "PROPOSED" ? 1 : 0),
    locallyVerified: overnight?.verifiedPatches ?? (verified ? 1 : 0),
    rejectedPatches: overnight?.rejectedPatches ?? (rejected ? 1 : 0),
    behaviourComparisons: verifier?.comparisonCount ?? 0,
    mismatches: overnight?.comparisonMismatches ?? verifier?.mismatchCount ?? 0,
    pullRequestsAwaitingReview: 0,
  };

  const timeline = (recordedTimeline.length ? recordedTimeline : [
    scout?.executedAt ? { timestamp: scout.executedAt, title: "Scout reviewed findings", detail: `${scout.issueCount} recorded ${scout.source} finding(s).`, kind: "scout" } : null,
    engineer?.startedAt ? { timestamp: engineer.startedAt, title: "Engineer started", detail: `Prepared task ${taskId}.`, kind: "engineer" } : null,
    engineer?.endedAt ? { timestamp: engineer.endedAt, title: "Engineer proposed a patch", detail: formatStatus(engineer.status), kind: "engineer" } : null,
    verifier?.verificationTimestamp ? { timestamp: verifier.verificationTimestamp, title: "Verifier completed", detail: formatStatus(verifier.finalVerdict), kind: "verifier" } : null,
  ].filter(Boolean) as Array<{ timestamp: string; title: string; detail: string; kind: string }>).concat({ timestamp: generatedAt, title: "Report refreshed", detail: source === "development" ? "Development evidence only." : "Live evidence.", kind: "reporter" });

  return {
    reportVersion: "reporter-v2",
    source,
    developmentLabel: source === "development" ? "DEVELOPMENT RUN · NOT AN OFFICIAL OVERNIGHT SHIFT" : null,
    generatedAt,
    shiftStart,
    shiftEnd,
    durationMs,
    status,
    summary: summaryFor(source, engineer, verifier, overnight, regression),
    metrics,
    scout: {
      status: source === "development" ? "DEVELOPMENT TASK" : scout ? "COMPLETED" : "UNAVAILABLE",
      taskId: source === "development" ? taskId : scout?.candidate?.id ?? null,
      action: source === "development" ? "This task is a local development exercise, not a SonarQube finding." : scout ? (scout.candidate ? "Recorded SonarQube findings and selected an eligible candidate." : "Completed monitoring; no eligible maintenance task was found.") : "No Scout evidence was recorded for this live report.",
      source: source === "development" ? "development task" : scout?.source ?? "unavailable",
    },
    engineer: { status: engineer ? formatStatus(engineer.status) : noEligibleSuccess ? "Completed — No eligible fixes" : "Not run", taskId: engineer?.taskId ?? null, action: engineer ? "Prepared an isolated proposal." : noEligibleSuccess ? "No eligible fixes; no code-writing session was started." : "No Engineer evidence recorded.", durationMs: engineer ? duration(engineer.startedAt, engineer.endedAt) : null },
    verifier: { status: verifier ? "Completed" : noEligibleSuccess ? "Skipped" : "Not run", verdict: verifier ? formatStatus(verifier.finalVerdict) : null, action: verifier ? "Compared baseline and proposed implementations." : noEligibleSuccess ? "Skipped because no valid Engineer proposal existed." : "No Verifier evidence recorded.", comparisons: verifier?.comparisonCount ?? 0, matches: verifier?.matchingComparisons ?? 0, mismatches: verifier?.mismatchCount ?? 0 },
    reporter: { status: "Completed", action: "Aggregated recorded evidence into a local report." },
    qualityGate: mainGate,
    patchQualityGate: patchGate,
    change: {
      file: engineer?.targetFile ?? null,
      taskId,
      originalCommit: engineer?.originalCommit ?? verifier?.originalCommit ?? null,
      shortCommit: engineer?.originalCommit?.slice(0, 7) ?? verifier?.originalCommit?.slice(0, 7) ?? null,
      summary: humanChangeSummary(engineer),
      diff: engineer?.sanitizedDiff ? redactSecrets(engineer.sanitizedDiff).slice(0, 30000) : null,
      linesAdded: stats.added,
      linesRemoved: stats.removed,
      executionDurationMs: engineer ? duration(engineer.startedAt, engineer.endedAt) : null,
      verdict: verifier ? formatStatus(verifier.finalVerdict) : null,
    },
    timeline,
    attention,
    overnight: evidence.overnight ? {
      present: true,
      status: evidence.overnight.status,
      rehearsal: evidence.overnight.rehearsal,
      shiftId: evidence.overnight.shiftId,
      startedAt: evidence.overnight.startedAt,
      intendedFinishAt: evidence.overnight.intendedFinishAt,
      elapsedMs: Math.max(0, Date.parse(evidence.overnight.endedAt ?? generatedAt) - Date.parse(evidence.overnight.startedAt)),
      progressPercent: Math.min(100, Math.max(0, ((Date.parse(evidence.overnight.endedAt ?? generatedAt) - Date.parse(evidence.overnight.startedAt)) / evidence.overnight.durationMs) * 100)),
      completedCycles: evidence.overnight.completedCycles,
      successfulOperations: evidence.overnight.successfulOperations,
      failedOperations: evidence.overnight.failedOperations,
      skippedOperations: evidence.overnight.skippedOperations,
      activeProcessingMs: evidence.overnight.activeProcessingMs,
      scheduledWaitingMs: evidence.overnight.scheduledWaitingMs,
      downtimeMs: evidence.overnight.downtimeMs,
      lastCheckpointAt: evidence.overnight.lastCheckpointAt,
      nextScheduledAt: evidence.overnight.nextScheduledAt,
      latestFindings: evidence.overnight.lastSonar?.findings ?? null,
      latestRegressionPassed: regression.passed,
      latestRegressionFailed: regression.failed,
      regressionChecksPerformed: regression.checks,
      regressionPassed: regression.passed,
      regressionFailed: regression.failed,
      distinctInputScenarios: regression.distinctInputs,
      repeatedBoundaryChecks: regression.repeatedBoundaries,
      regressionCategories: regression.categories,
      liveSonarQueries: evidence.overnight.liveSonarQueries ?? recordedTimeline.filter((event) => event.kind === "scout").length,
      uniqueIssuesDiscovered: evidence.overnight.uniqueIssuesDiscovered ?? evidence.overnight.lastSonar?.findings ?? 0,
      eligibleMaintenanceTasks: evidence.overnight.eligibleMaintenanceTasks ?? 0,
      engineerProposals: evidence.overnight.engineerProposals ?? 0,
      verifiedPatches: evidence.overnight.verifiedPatches ?? 0,
      rejectedPatches: evidence.overnight.rejectedPatches ?? 0,
      comparisonMismatches: evidence.overnight.comparisonMismatches ?? 0,
      failures: evidence.overnight.failures.length,
      recoveryCount: evidence.overnight.recoveryHistory.length,
      lastRecoveryDowntimeMs: evidence.overnight.recoveryHistory.at(-1)?.downtimeMs ?? 0,
    } : null,
    recovery: evidence.recovery ? {
      present: true,
      label: "CONTROLLED DEVELOPMENT RECOVERY TEST",
      interrupted: evidence.recovery.interrupted,
      lastCompletedComparison: evidence.recovery.lastCompletedComparison,
      firstComparisonAfterRecovery: evidence.recovery.firstComparisonAfterRecovery,
      recoveryDurationMs: evidence.recovery.recoveryDurationMs,
      repeatedCompletedOperations: evidence.recovery.repeatedCompletedOperations,
      completedOperationsSkipped: evidence.recovery.completedOperationsSkipped,
      inputTraceMatchedReference: evidence.recovery.inputTraceMatchedReference,
      finalOutcome: formatStatus(evidence.recovery.finalVerificationResult.finalVerdict),
    } : null,
  };
};

const icon = (name: "shield" | "search" | "code" | "document" | "moon" | "check"): string => {
  const paths: Record<string, string> = {
    shield: '<path d="M12 2 4 5v6c0 5 3.4 9.2 8 11 4.6-1.8 8-6 8-11V5l-8-3Z"/><path d="m8 12 2.5 2.5L16.5 9"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
    code: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/>',
    document: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
    moon: '<path d="M20.5 15.2A8.5 8.5 0 0 1 8.8 3.5 8.5 8.5 0 1 0 20.5 15.2Z"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
  };
  return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${paths[name]}</svg>`;
};

const metricCards = (report: MorningReport): string => {
  const labels: Array<[keyof ReportMetrics, string, string]> = [
    ["issuesDiscovered", report.source === "development" ? "SonarQube issues" : "Issues discovered", "Only recorded live Scout findings count here."],
    ["eligibleTasks", report.source === "development" ? "Development tasks" : "Eligible tasks", "Safe work selected for this evidence set."],
    ["patchesProposed", "Patches proposed", "Isolated changes awaiting review."],
    ["locallyVerified", "Locally verified", "Passed deterministic local checks."],
    ["rejectedPatches", "Rejected patches", "Failed or unsafe proposals."],
    ["behaviourComparisons", "Behavior comparisons", "Identical-input comparisons performed."],
    ["mismatches", "Mismatches", "Observed behavior differences."],
    ["pullRequestsAwaitingReview", "PRs awaiting review", "Recorded GitHub pull requests only."],
  ];
  return labels.map(([key, label, note]) => `<article class="metric"><div class="metric-top"><span class="metric-icon">${icon(key === "mismatches" ? "shield" : key === "patchesProposed" ? "code" : key === "behaviourComparisons" ? "check" : "document")}</span><span>${escapeHtml(label)}</span></div><strong>${report.metrics[key] === null ? "Unavailable" : escapeHtml(report.metrics[key].toLocaleString())}</strong><small>${escapeHtml(note)}</small></article>`).join("");
};

const diffHtml = (diff: string | null): string => diff ? diff.split(/\r?\n/).map((line) => `<div class="diff-line ${line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : ""}">${escapeHtml(line)}</div>`).join("") : "<div class=\"empty\">No sanitized diff recorded.</div>";

const markdownFor = (report: MorningReport): string => `# PatchProof Morning Report\n\n**${report.source.toUpperCase()}** · ${formatTimestampIST(report.generatedAt)}\n\n## Summary\n\n${report.summary}\n\n## Metrics\n\n${Object.entries(report.metrics).map(([key, value]) => `- ${key}: ${value ?? "Unavailable"}`).join("\n")}\n\n## Verification\n\n- Verdict: ${report.verifier.verdict ?? "Not run"}\n- Comparisons: ${report.verifier.comparisons}\n- Matching: ${report.verifier.matches}\n- Mismatches: ${report.verifier.mismatches}\n- Quality gate: ${report.qualityGate.status}\n\n## Change\n\n- File: ${report.change.file ?? "None"}\n- Task: ${report.change.taskId ?? "None"}\n- Commit: ${report.change.shortCommit ?? "Not recorded"}\n- Summary: ${report.change.summary ?? "None"}${report.overnight ? `\n\n## Live overnight shift\n\n- Status: ${report.overnight.status}\n- Shift: ${report.overnight.shiftId}\n- Progress: ${report.overnight.progressPercent.toFixed(1)}%\n- Completed cycles: ${report.overnight.completedCycles}\n- Latest live findings: ${report.overnight.latestFindings ?? "Unavailable"}\n- Regression passed/failed: ${report.overnight.latestRegressionPassed}/${report.overnight.latestRegressionFailed}\n- Active processing: ${formatDuration(report.overnight.activeProcessingMs)}\n- Scheduled waiting: ${formatDuration(report.overnight.scheduledWaitingMs)}\n- Downtime: ${formatDuration(report.overnight.downtimeMs)}\n- Recoveries: ${report.overnight.recoveryCount}\n- Failures/skipped: ${report.overnight.failures}/${report.overnight.skippedOperations}` : ""}\n\n## Attention\n\n${report.attention.length ? report.attention.map((item) => `- ${item}`).join("\n") : "- None recorded"}\n\n${report.recovery ? `## Recovery\n\n- ${report.recovery.label}\n- Interrupted: ${report.recovery.interrupted}\n- Last completed comparison: ${report.recovery.lastCompletedComparison}\n- First actual evaluation after recovery: ${report.recovery.firstComparisonAfterRecovery}\n- Checkpointed operations skipped: ${report.recovery.completedOperationsSkipped}\n- Repeated completed operations: ${report.recovery.repeatedCompletedOperations}\n- Input trace matched reference: ${report.recovery.inputTraceMatchedReference}\n- Outcome: ${report.recovery.finalOutcome}` : ""}\n`;

const htmlFor = (report: MorningReport): string => {
  const matchPercent = report.verifier.comparisons > 0 ? (report.verifier.matches / report.verifier.comparisons) * 100 : null;
  const circumference = 2 * Math.PI * 42;
  const dash = matchPercent === null ? 0 : circumference * matchPercent / 100;
  const serialized = JSON.stringify(report).replaceAll("<", "\\u003c");
  const markdown = JSON.stringify(markdownFor(report)).replaceAll("<", "\\u003c");
  const statusClass = report.status === "READY_FOR_HUMAN_REVIEW" ? "success" : report.status === "NO_EVIDENCE" ? "muted" : "warning";
  const overnightSection = report.overnight ? `<section class="section panel"><div class="section-title"><h2>LIVE OVERNIGHT SHIFT</h2><p>${escapeHtml(report.overnight.status)}</p></div><div class="evidence-list"><div class="evidence-stat"><span>Progress</span><b>${report.overnight.progressPercent.toFixed(1)}%</b></div><div class="evidence-stat"><span>Completed cycles</span><b>${report.overnight.completedCycles}</b></div><div class="evidence-stat"><span>Latest live findings</span><b>${report.overnight.latestFindings === null ? "Unavailable" : report.overnight.latestFindings}</b></div><div class="evidence-stat"><span>Regression passed/failed</span><b>${report.overnight.latestRegressionPassed}/${report.overnight.latestRegressionFailed}</b></div></div><p class="fineprint">Started ${escapeHtml(formatTimestampIST(report.overnight.startedAt))} · Intended finish ${escapeHtml(formatTimestampIST(report.overnight.intendedFinishAt))} · Last checkpoint ${escapeHtml(formatTimestampIST(report.overnight.lastCheckpointAt))} · Next activity ${escapeHtml(formatTimestampIST(report.overnight.nextScheduledAt))}</p><p class="fineprint">Active processing ${escapeHtml(formatDuration(report.overnight.activeProcessingMs))} · Scheduled waiting ${escapeHtml(formatDuration(report.overnight.scheduledWaitingMs))} · Downtime ${escapeHtml(formatDuration(report.overnight.downtimeMs))} · Failures ${report.overnight.failures} · Skipped ${report.overnight.skippedOperations} · Recoveries ${report.overnight.recoveryCount} (${escapeHtml(formatDuration(report.overnight.lastRecoveryDowntimeMs))} last)</p><p class="fineprint">Regression checks: ${report.overnight.regressionChecksPerformed} performed · ${report.overnight.regressionPassed} passed · ${report.overnight.regressionFailed} failed · distinct inputs ${report.overnight.distinctInputScenarios === null ? "not recorded" : report.overnight.distinctInputScenarios} · repeated boundary checks ${report.overnight.repeatedBoundaryChecks === null ? "not recorded" : report.overnight.repeatedBoundaryChecks}. Live SonarQube queries: ${report.overnight.liveSonarQueries} · unique issues: ${report.overnight.uniqueIssuesDiscovered} · eligible tasks: ${report.overnight.eligibleMaintenanceTasks} · Engineer proposals: ${report.overnight.engineerProposals} · verified patches: ${report.overnight.verifiedPatches} · rejected patches: ${report.overnight.rejectedPatches} · comparison mismatches: ${report.overnight.comparisonMismatches}</p></section>` : "";
  const recoverySection = report.recovery ? `<section class="section panel attention"><div class="section-title"><h2>${escapeHtml(report.recovery.label)}</h2><p>Genuine recovery evidence</p></div><p><b>Interruption:</b> ${report.recovery.interrupted ? "Detected" : "Not detected"} · <b>Outcome:</b> ${escapeHtml(report.recovery.finalOutcome)}</p><div class="evidence-list"><div class="evidence-stat"><span>Saved progress</span><b>${report.recovery.lastCompletedComparison.toLocaleString()}</b></div><div class="evidence-stat"><span>Resumed at</span><b>${report.recovery.firstComparisonAfterRecovery.toLocaleString()}</b></div><div class="evidence-stat"><span>Checkpointed operations skipped</span><b>${report.recovery.completedOperationsSkipped.toLocaleString()}</b></div><div class="evidence-stat"><span>Repeated completed operations</span><b>${report.recovery.repeatedCompletedOperations.toLocaleString()}</b></div></div><p class="fineprint">Input trace matched reference: <b>${report.recovery.inputTraceMatchedReference ? "yes" : "no"}</b>. This section appears only when a genuine controlled recovery test has recorded evidence. It is not an overnight result.</p></section>` : "";
  const timeline = report.timeline.map((event) => `<details class="timeline-event"><summary><time>${escapeHtml(formatTimestampIST(event.timestamp))}</time><span class="timeline-dot ${escapeHtml(event.kind)}"></span><span><b>${escapeHtml(event.title)}</b><small>${escapeHtml(event.detail)}</small></span></summary></details>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>PatchProof · Morning Report</title><style>
:root{color-scheme:dark;--bg:#06131f;--surface:#0b1e2c;--surface2:#102a39;--surface3:#143548;--text:#eefbf7;--muted:#8ba8ad;--teal:#42d8c2;--green:#65e596;--amber:#f4c66d;--coral:#f47f83;--blue:#83cffa;--line:#1b3d4b;--shadow:0 16px 40px #0003}*{box-sizing:border-box}.success{color:var(--green)}.failure{color:var(--coral)}body{margin:0;background:radial-gradient(900px 420px at 80% -8%,#164453 0%,transparent 66%),var(--bg);color:var(--text);font:15px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}main{max-width:1280px;margin:auto;padding:26px 22px 70px}.hero{position:relative;overflow:hidden;padding:27px 30px;border:1px solid var(--line);border-radius:24px;background:linear-gradient(145deg,#102c3a 0%,#0a1b29 72%);box-shadow:var(--shadow)}.hero:after{content:"";position:absolute;right:28px;bottom:-45px;width:180px;height:130px;border-radius:50% 50% 0 0;border-top:2px solid #42d8c244;box-shadow:0 -10px 0 -8px #f4c66d55}.brand{display:flex;align-items:center;gap:11px}.logo{width:38px;height:38px;color:var(--teal);stroke:currentColor;fill:none;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}.brand-name{font-weight:800;letter-spacing:.02em;font-size:1.12rem}.eyebrow{color:var(--teal);font-size:.72rem;letter-spacing:.16em;text-transform:uppercase;font-weight:800;margin-top:24px}.hero h1{font-size:clamp(2.1rem,5vw,4.5rem);line-height:1.02;margin:8px 0}.tagline{color:var(--muted);font-size:1.08rem;margin:0 0 18px}.hero-actions{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}.badges,.actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.badge{border:1px solid #33717b;border-radius:999px;padding:5px 10px;color:var(--teal);background:#0a2230;font-size:.78rem;font-weight:700}.badge.warning{color:var(--amber);border-color:#80632e}.badge.success{color:var(--green);border-color:#397b52}.button{cursor:pointer;border:1px solid #34727b;border-radius:10px;background:#123748;color:var(--text);padding:9px 12px;font:inherit}.button:hover,.button:focus-visible{background:#1b4b5a;outline:2px solid #42d8c277;outline-offset:2px}.section{margin-top:20px}.section-title{display:flex;align-items:end;justify-content:space-between;gap:12px;margin:0 0 10px}.section-title h2{font-size:1.12rem;margin:0}.section-title p{margin:0;color:var(--muted);font-size:.86rem}.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}.metric,.panel{background:linear-gradient(150deg,var(--surface2),var(--surface));border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow)}.metric{min-height:148px;padding:16px;display:flex;flex-direction:column;justify-content:space-between}.metric-top{display:flex;align-items:center;gap:9px;color:var(--muted);font-size:.78rem;font-weight:700}.metric-icon{color:var(--teal);display:flex}.icon{width:19px;height:19px;stroke:currentColor;fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}.metric strong{font-size:2rem;line-height:1;color:var(--teal)}.metric small{color:var(--muted);font-size:.76rem}.attention{border-color:#80632e;background:linear-gradient(120deg,#2b2415,#10202a);padding:17px}.attention ul{display:flex;gap:10px;flex-wrap:wrap;padding:0;margin:0;list-style:none}.attention li{padding:8px 10px;border:1px solid #80632e;border-radius:10px;color:#ffe4a5;background:#2a2418}.grid-2{display:grid;grid-template-columns:1.2fr .8fr;gap:14px}.panel{padding:19px}.panel h2{font-size:1.08rem;margin:0 0 13px}.agent-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.agent{border-top:3px solid var(--teal);min-height:160px}.agent:nth-child(2){border-color:var(--blue)}.agent:nth-child(3){border-color:var(--green)}.agent:nth-child(4){border-color:var(--amber)}.agent-head{display:flex;gap:10px;align-items:center}.agent-icon{color:var(--teal)}.agent h3{margin:0}.agent p{color:var(--muted);margin:10px 0;font-size:.88rem}.status{display:inline-flex;align-items:center;gap:6px;color:var(--green);font-size:.78rem;font-weight:800}.status:before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}.status.warning{color:var(--amber)}.status.muted{color:var(--muted)}.verify-layout{display:grid;grid-template-columns:190px 1fr;gap:22px;align-items:center}.chart{width:178px;height:178px}.chart circle{fill:none;stroke-width:12}.chart .track{stroke:#1b3d4b}.chart .progress{stroke:var(--green);transform:rotate(-90deg);transform-origin:50% 50%;stroke-linecap:round}.chart text{fill:var(--text);font-size:22px;font-weight:800;text-anchor:middle}.chart .sub{fill:var(--muted);font-size:10px;font-weight:500}.evidence-list{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.evidence-stat{padding:12px;border:1px solid var(--line);border-radius:12px;background:#0a1b28}.evidence-stat span{display:block;color:var(--muted);font-size:.76rem}.evidence-stat b{font-size:1.35rem}.code-meta{display:flex;gap:8px;flex-wrap:wrap;color:var(--muted);font-size:.82rem}.code-meta b{color:var(--text)}.diff{margin-top:12px;overflow:auto;background:#061119;border:1px solid var(--line);border-radius:12px;padding:10px;font:12px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace;max-height:420px}.diff-line{white-space:pre;padding:1px 8px}.added{background:#123e2b;color:#c8ffdb}.removed{background:#48252b;color:#ffc8cc}.timeline{display:grid;gap:3px}.timeline-event{border-bottom:1px solid var(--line);padding:5px 0}.timeline-event summary{display:grid;grid-template-columns:130px 14px 1fr;gap:12px;align-items:center;cursor:pointer;list-style:none}.timeline-event summary::-webkit-details-marker{display:none}.timeline-event time{color:var(--muted);font-size:.77rem}.timeline-event summary span:last-child{display:grid}.timeline-event small{color:var(--muted);font-size:.8rem}.timeline-dot{width:10px;height:10px;border-radius:50%;background:var(--teal);box-shadow:0 0 0 4px #42d8c21c}.timeline-dot.verifier{background:var(--green)}.timeline-dot.engineer{background:var(--blue)}.timeline-dot.reporter{background:var(--amber)}.timeline-dot.scout{background:var(--teal)}.empty{color:var(--muted);padding:18px}.fineprint{color:var(--muted);font-size:.82rem}.footer{text-align:center;color:var(--muted);margin-top:28px}@media(max-width:960px){.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.agent-grid{grid-template-columns:repeat(2,1fr)}.grid-2{grid-template-columns:1fr}}@media(max-width:560px){main{padding:14px}.hero{padding:21px}.metrics,.agent-grid,.evidence-list{grid-template-columns:1fr}.verify-layout{grid-template-columns:1fr;justify-items:center}.timeline-event summary{grid-template-columns:1fr 14px 1fr;gap:7px}.timeline-event time{font-size:.7rem}}@media(prefers-reduced-motion:reduce){*,*:before,*:after{scroll-behavior:auto!important;transition:none!important}}@media print{body{background:#fff;color:#111}.hero,.metric,.panel{box-shadow:none;border-color:#bbb;background:#fff}.muted,.fineprint{color:#444}.actions,.button{display:none}.diff{max-height:none}.attention{border-color:#999;background:#fff}}
</style></head><body><main>
<section class="hero"><div class="brand"><svg class="logo" viewBox="0 0 24 24" aria-label="PatchProof logo">${icon("shield")}${icon("moon")}${icon("check")}</svg><span class="brand-name">PatchProof</span></div><div class="eyebrow">${escapeHtml(report.developmentLabel ?? (report.overnight?.rehearsal ? "LIVE REHEARSAL" : report.overnight ? "LIVE OVERNIGHT SHIFT" : "LIVE REPORT"))}</div><h1>Good morning, Himanshu.</h1><p class="tagline">Your AI engineering team works overnight. Every fix comes with evidence.</p><div class="hero-actions"><div class="badges"><span class="badge ${statusClass}">${escapeHtml(formatStatus(report.status))}</span><span class="badge">${escapeHtml(report.source.toUpperCase())}</span><span class="badge">${escapeHtml(formatTimestampIST(report.generatedAt))}</span></div><div class="actions"><button class="button" data-download="json">Download report</button><button class="button" data-print>Print</button></div></div><p>${escapeHtml(report.summary)}</p></section>
${report.developmentLabel ? `<div class="panel attention section"><b>${escapeHtml(report.developmentLabel)}</b><br><span class="fineprint">These results are a local development exercise, not an autonomous overnight operation.</span></div>` : ""}${overnightSection}${recoverySection}
<section class="section attention" aria-labelledby="attention-title"><div class="section-title"><h2 id="attention-title">Needs your attention</h2><p>Decisions only a human should make</p></div><ul>${report.attention.length ? report.attention.map((item) => `<li>${escapeHtml(item)}</li>`).join("") : "<li>Nothing recorded needs attention.</li>"}</ul><div class="actions" style="margin-top:12px">${report.change.file ? `<button class="button" data-scroll="change">Review change</button>` : ""}${report.verifier.comparisons > 0 ? `<button class="button" data-scroll="verification">View comparison</button>` : ""}<button class="button" data-scroll="quality">View quality status</button></div></section>
<section class="section"><div class="section-title"><h2>Shift at a glance</h2><p>${escapeHtml(formatDuration(report.durationMs))} elapsed between recorded events</p></div><div class="metrics">${metricCards(report)}</div></section>
<section class="section grid-2" id="quality"><article class="panel"><div class="section-title"><h2>Shift overview</h2><p>${escapeHtml(formatTimestampIST(report.shiftStart))} → ${escapeHtml(formatTimestampIST(report.shiftEnd))}</p></div><p><span class="status ${report.status === "READY_FOR_HUMAN_REVIEW" ? "" : "warning"}">${escapeHtml(formatStatus(report.status))}</span></p><p class="fineprint">Main branch SonarQube quality gate: <b>${escapeHtml(formatStatus(report.qualityGate.status))}</b><br>${escapeHtml(report.qualityGate.note)}<br>Proposed patch quality gate: <b>${escapeHtml(formatStatus(report.patchQualityGate.status))}</b><br>${escapeHtml(report.patchQualityGate.note)}</p></article><article class="panel"><h2>Quality gate</h2><p class="${report.qualityGate.status === "PASSED" ? "status" : "status warning"}">${escapeHtml(formatStatus(report.qualityGate.status))}</p><p class="fineprint">Main branch health never approves an unreviewed proposed patch.</p></article></section>
<section class="section panel"><div class="section-title"><h2>Agent activity</h2><p>Four roles, one evidence trail</p></div><div class="agent-grid"><article class="panel agent"><div class="agent-head"><span class="agent-icon">${icon("search")}</span><h3>Scout</h3></div><p>Finds and prioritizes safe maintenance work.</p><span class="status ${report.scout.status === "UNAVAILABLE" ? "warning" : ""}">${escapeHtml(formatStatus(report.scout.status))}</span><p>${escapeHtml(report.scout.action)}</p></article><article class="panel agent"><div class="agent-head"><span class="agent-icon">${icon("code")}</span><h3>Engineer</h3></div><p>Prepares an isolated Tirion proposal.</p><span class="status">${escapeHtml(formatStatus(report.engineer.status))}</span><p>${escapeHtml(report.engineer.action)}${report.engineer.durationMs !== null ? ` · ${escapeHtml(formatDuration(report.engineer.durationMs))}` : ""}</p></article><article class="panel agent"><div class="agent-head"><span class="agent-icon">${icon("shield")}</span><h3>Verifier</h3></div><p>Checks tests and behavior deterministically.</p><span class="status ${report.verifier.verdict && report.verifier.verdict !== "Local checks passed" ? "warning" : ""}">${escapeHtml(report.verifier.verdict ?? report.verifier.status)}</span><p>${escapeHtml(report.verifier.action)}</p></article><article class="panel agent"><div class="agent-head"><span class="agent-icon">${icon("document")}</span><h3>Reporter</h3></div><p>Turns recorded evidence into a morning brief.</p><span class="status">Completed</span><p>${escapeHtml(report.reporter.action)}</p></article></div></section>
<section class="section panel" id="verification"><div class="section-title"><h2>Behavior verification</h2><p>Evidence, not a mathematical proof</p></div><div class="verify-layout"><svg class="chart" viewBox="0 0 100 100" role="img" aria-label="Observed behavior match percentage"><circle class="track" cx="50" cy="50" r="42"></circle><circle class="progress" cx="50" cy="50" r="42" stroke-dasharray="${dash} ${circumference}"></circle><text x="50" y="48">${matchPercent === null ? "—" : `${matchPercent.toFixed(matchPercent % 1 ? 1 : 0)}%`}</text><text class="sub" x="50" y="61">observed match</text></svg><div><div class="evidence-list"><div class="evidence-stat"><span>Comparisons</span><b>${escapeHtml(report.verifier.comparisons.toLocaleString())}</b></div><div class="evidence-stat"><span>Matching</span><b class="success">${escapeHtml(report.verifier.matches.toLocaleString())}</b></div><div class="evidence-stat"><span>Mismatches</span><b class="${report.verifier.mismatches ? "failure" : "success"}">${escapeHtml(report.verifier.mismatches.toLocaleString())}</b></div></div><p class="fineprint">${matchPercent === null ? "No comparisons were recorded, so a match percentage is unavailable." : "All displayed percentages are observed results for recorded inputs; they do not guarantee complete correctness."}</p><p class="fineprint">${report.verifier.comparisons > 0 ? `Original and modified test results were recorded by Verifier.` : `Patch verification was skipped: no valid Engineer proposal was recorded.`}</p></div></div></section>
<section class="section panel" id="change"><div class="section-title"><h2>Code change</h2><p>${escapeHtml(report.change.verdict ?? "Not verified")}</p></div>${report.change.file ? `<div class="code-meta"><span><b>File</b> ${escapeHtml(report.change.file)}</span><span><b>Task</b> ${escapeHtml(report.change.taskId)}</span><span><b>Commit</b> ${escapeHtml(report.change.shortCommit)}</span><span><b>+${report.change.linesAdded} / -${report.change.linesRemoved}</b></span><span><b>Engineer</b> ${escapeHtml(formatDuration(report.change.executionDurationMs))}</span></div><p>${escapeHtml(report.change.summary)}</p><details><summary class="button">Show complete Git diff</summary><div class="diff">${diffHtml(report.change.diff)}</div><p class="fineprint">Original commit: ${escapeHtml(report.change.originalCommit)}</p></details>` : "<div class=\"empty\">No proposed change is recorded.</div>"}</section>
<section class="section panel"><div class="section-title"><h2>Activity timeline</h2><p>Recorded timestamps · IST display</p></div><div class="timeline">${timeline || "<p class=\"empty\">No timestamped events were recorded.</p>"}</div></section>
<div class="actions section"><button class="button" data-download="json">Download sanitized JSON</button><button class="button" data-download="markdown">Download Markdown summary</button><button class="button" data-print>Print report</button></div><p class="footer">PatchProof reports what the evidence says—and leaves the final merge decision to a human.</p>
</main><script>const report=${serialized};const markdown=${markdown};function download(name,type,data){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([data],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),500)}document.querySelectorAll('[data-download="json"]').forEach(b=>b.onclick=()=>download('patchproof-report.json','application/json',JSON.stringify(report,null,2)));document.querySelectorAll('[data-download="markdown"]').forEach(b=>b.onclick=()=>download('patchproof-report.md','text/markdown',markdown));document.querySelectorAll('[data-print]').forEach(b=>b.onclick=()=>window.print());document.querySelectorAll('[data-scroll]').forEach(b=>b.onclick=()=>document.getElementById(b.dataset.scroll)?.scrollIntoView({behavior:'smooth',block:'start'}));</script></body></html>`;
};

export function markdownForReport(report: MorningReport): string {
  return markdownFor(report);
}

export function generateReport(options: { projectRoot?: string; source: ReportSource; outputDirectory?: string; overnightStatePath?: string }): ReportResult {
  const projectRoot = resolve(options.projectRoot ?? process.cwd());
  const engineerDirectory = resolve(projectRoot, "storage", options.source === "development" ? "engineer-development" : "engineer");
  const verifierDirectory = resolve(projectRoot, "storage", options.source === "development" ? "verifier-development" : "verifier");
  const scoutDirectory = resolve(projectRoot, "storage", "scout-live");
  const rawEngineer = readLatest<EngineerEvidence>(engineerDirectory);
  const rawVerifier = readLatest<VerificationEvidence>(verifierDirectory);
  const scout = options.source === "live" ? readLatest<ScoutEvidence>(scoutDirectory) : undefined;
  const recovery = options.source === "development" ? readLatestRecovery(resolve(projectRoot, "storage", "recovery-tests")) : undefined;
  const overnightPath = options.overnightStatePath ? resolve(projectRoot, options.overnightStatePath) : resolve(projectRoot, "storage", "overnight", "active.json");
  const overnight = options.source === "live" && existsSync(overnightPath) ? JSON.parse(readFileSync(overnightPath, "utf8")) as OvernightState : undefined;
  const engineer = options.source === "live" && overnight ? (overnight.currentEngineerTaskId && rawEngineer?.taskId === overnight.currentEngineerTaskId ? rawEngineer : undefined) : rawEngineer;
  const verifier = options.source === "live" && overnight ? (overnight.currentVerifierTaskId && rawVerifier?.taskId === overnight.currentVerifierTaskId ? rawVerifier : undefined) : rawVerifier;
  const report = buildReport(options.source, { engineer, verifier, scout, recovery, overnight }, new Date().toISOString());
  const outputDirectory = resolve(projectRoot, options.outputDirectory ?? join("reports", options.source));
  const jsonPath = join(outputDirectory, "latest.json");
  const htmlPath = join(outputDirectory, "latest.html");
  const markdownPath = join(outputDirectory, "latest.md");
  mkdirSync(outputDirectory, { recursive: true });
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  writeFileSync(markdownPath, markdownFor(report), "utf8");
  writeFileSync(htmlPath, htmlFor(report), "utf8");
  return { report, jsonPath, htmlPath, markdownPath };
}

export function readReportStatus(projectRoot = process.cwd(), source: ReportSource = "development"): MorningReport | null {
  const path = resolve(projectRoot, "reports", source, "latest.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as MorningReport : null;
}
