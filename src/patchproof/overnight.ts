import { execFile as execFileCallback } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { dirname, join, resolve } from "node:path";
import { loadDotEnv, requireLiveSonarConfig } from "./config.ts";
import { checkTirionAvailability, engineerTaskId } from "./agents/engineer.ts";
import { generateReport } from "./agents/reporter.ts";
import { SonarCloudClient } from "./integrations/sonarcloud.ts";
import { runRegressionBatch, type RegressionBatchResult } from "./regression.ts";
import { runShift, type ShiftInput } from "./workflow.ts";

const execFile = promisify(execFileCallback);
const DEFAULT_SCOUT_INTERVAL_MS = 30 * 60 * 1000;
const DEFAULT_REGRESSION_INTERVAL_MS = 15 * 60 * 1000;
const MAX_ENGINEER_TASKS = 5;
const MAX_REPAIR_ATTEMPTS = 1;
const MAX_SIMULTANEOUS_ENGINEERS = 1;

export type OvernightOptions = {
  projectRoot?: string;
  live: boolean;
  durationMs: number;
  rehearsal?: boolean;
};

export type OvernightEvent = {
  timestamp: string;
  kind: "shift-start" | "cycle-start" | "scout" | "engineer" | "verifier" | "regression" | "report" | "wait" | "error" | "recovery" | "shift-end";
  cycleId?: string;
  detail: string;
  durationMs?: number;
  status?: string;
};

export type OvernightState = {
  version: "overnight-v1";
  shiftId: string;
  mode: "live";
  rehearsal: boolean;
  startedAt: string;
  intendedFinishAt: string;
  endedAt: string | null;
  originalCommit: string;
  durationMs: number;
  scoutIntervalMs: number;
  regressionIntervalMs: number;
  nextScheduledAt: string;
  nextScoutAt?: string;
  nextRegressionAt?: string;
  completedScheduledActivities?: string[];
  liveSonarQueries?: number;
  uniqueIssuesDiscovered?: number;
  sonarIssueKeys?: string[];
  eligibleMaintenanceTasks?: number;
  engineerProposals?: number;
  verifiedPatches?: number;
  rejectedPatches?: number;
  comparisonMismatches?: number;
  currentEngineerTaskId?: string | null;
  currentVerifierTaskId?: string | null;
  status: "ACTIVE" | "COMPLETED" | "INTERRUPTED" | "FAILED";
  completedCycles: number;
  completedTaskFingerprints: string[];
  regressionScenarioIds: string[];
  successfulOperations: number;
  failedOperations: number;
  skippedOperations: number;
  activeProcessingMs: number;
  scheduledWaitingMs: number;
  downtimeMs: number;
  lastCheckpointAt: string;
  lastSonar: {
    requestedAt: string;
    revision: string;
    findings: number;
    qualityGateStatus: string;
    eligibleCandidate: string | null;
    skippedCandidates: Array<{ id: string; reason: string }>;
    connectionFailure: string | null;
  } | null;
  lastRegression: RegressionBatchResult | null;
  failures: Array<{ timestamp: string; operation: string; error: string }>;
  recoveryHistory: Array<{ timestamp: string; reason: string; downtimeMs: number }>;
};

type PreflightItem = {
  name: string;
  status: "PASS" | "WARNING" | "FAIL" | "NOT VERIFIED";
  detail: string;
};

export type PreflightResult = {
  checkedAt: string;
  ready: boolean;
  items: PreflightItem[];
};

const overnightRoot = (projectRoot: string): string => resolve(projectRoot, "storage", "overnight");
const activePath = (projectRoot: string): string => join(overnightRoot(projectRoot), "active.json");
const lockPath = (projectRoot: string): string => join(overnightRoot(projectRoot), "active.lock");
const runEvidenceRoot = (projectRoot: string, shiftId: string): string => resolve(projectRoot, "runs", shiftId);
const statePath = (projectRoot: string, shiftId: string): string => join(overnightRoot(projectRoot), shiftId, "state.json");
const now = (): string => new Date().toISOString();

const atomicWrite = (filePath: string, value: unknown): void => {
  mkdirSync(dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(temporary, filePath);
};

const redact = (value: string): string => value
  .replace(/SONARQUBE_TOKEN\s*=\s*[^\s\r\n]+/gi, "SONARQUBE_TOKEN=[REDACTED]")
  .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
  .replace(/[A-Za-z]:\\[^\s"']+/g, "[LOCAL_PATH]");

const appendEvent = (projectRoot: string, shiftId: string, event: OvernightEvent): void => {
  const root = runEvidenceRoot(projectRoot, shiftId);
  mkdirSync(root, { recursive: true });
  const line = `${JSON.stringify({ ...event, detail: redact(event.detail) })}\n`;
  appendFileSync(join(root, "events.jsonl"), line, "utf8");
  appendFileSync(join(root, "activity.log"), `[${event.timestamp}] ${event.kind.toUpperCase()} ${redact(event.detail)}\n`, "utf8");
};

const saveState = (projectRoot: string, state: OvernightState): void => {
  atomicWrite(statePath(projectRoot, state.shiftId), state);
  atomicWrite(activePath(projectRoot), state);
  atomicWrite(join(runEvidenceRoot(projectRoot, state.shiftId), "summary.json"), state);
};

const readActiveState = (projectRoot: string): OvernightState | null => {
  const path = activePath(projectRoot);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as OvernightState : null;
};

const processIsAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const acquireLock = (projectRoot: string, shiftId: string): void => {
  mkdirSync(overnightRoot(projectRoot), { recursive: true });
  if (existsSync(lockPath(projectRoot))) {
    const lock = JSON.parse(readFileSync(lockPath(projectRoot), "utf8")) as { pid?: number; shiftId?: string; createdAt?: string };
    if (lock.pid && processIsAlive(lock.pid)) throw new Error(`An overnight shift is already active: ${lock.shiftId ?? "unknown"}`);
    rmSync(lockPath(projectRoot), { force: true });
  }
  atomicWrite(lockPath(projectRoot), { pid: process.pid, shiftId, createdAt: now() });
};

const releaseLock = (projectRoot: string): void => {
  if (existsSync(lockPath(projectRoot))) rmSync(lockPath(projectRoot), { force: true });
};

const gitCommit = async (projectRoot: string): Promise<string> => {
  const result = await execFile("git", ["rev-parse", "HEAD"], { cwd: projectRoot, encoding: "utf8" });
  return result.stdout.trim();
};

const liveInput = (attemptedFingerprints: string[] = []): ShiftInput => {
  loadDotEnv();
  const config = requireLiveSonarConfig();
  return {
    mode: "live",
    componentKey: config.projectKey,
    fixturePath: "fixtures/sonarqube-open-issues.json",
    engineerMode: "live",
    verificationMode: "live",
    reportMode: "live",
    candidateOverride: null,
    attemptedFingerprints,
  };
};

export const parseOvernightArgs = (args: string[]): { live: boolean; durationMs: number; rehearsal: boolean } => {
  const live = args.includes("--live");
  const minutesIndex = args.indexOf("--minutes");
  const hoursIndex = args.indexOf("--hours");
  if (minutesIndex >= 0 && hoursIndex >= 0) throw new Error("Use either --minutes or --hours, not both");
  if (minutesIndex < 0 && hoursIndex < 0) throw new Error("Overnight requires --minutes <positive number> or --hours <positive number>");
  const index = minutesIndex >= 0 ? minutesIndex : hoursIndex;
  const amount = Number(args[index + 1]);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("Overnight duration must be a positive number");
  const durationMs = minutesIndex >= 0 ? amount * 60_000 : amount * 60 * 60_000;
  if (durationMs > 24 * 60 * 60_000) throw new Error("Overnight duration cannot exceed 24 hours");
  return { live, durationMs, rehearsal: minutesIndex >= 0 && amount <= 15 };
};

const makeState = async (projectRoot: string, options: OvernightOptions): Promise<OvernightState> => {
  if (!options.live) throw new Error("Overnight automation requires explicit --live mode");
  const startedAt = now();
  const startedMs = Date.parse(startedAt);
  const shiftId = `shift-${startedAt.replace(/[-:.TZ]/g, "")}-${Math.random().toString(16).slice(2, 8)}`;
  const rehearsal = options.rehearsal ?? options.durationMs <= 15 * 60_000;
  const scoutIntervalMs = rehearsal ? 2 * 60_000 : DEFAULT_SCOUT_INTERVAL_MS;
  const regressionIntervalMs = rehearsal ? 60_000 : DEFAULT_REGRESSION_INTERVAL_MS;
  return {
    version: "overnight-v1",
    shiftId,
    mode: "live",
    rehearsal,
    startedAt,
    intendedFinishAt: new Date(startedMs + options.durationMs).toISOString(),
    endedAt: null,
    originalCommit: await gitCommit(projectRoot),
    durationMs: options.durationMs,
    scoutIntervalMs,
    regressionIntervalMs,
    nextScheduledAt: startedAt,
    nextScoutAt: startedAt,
    nextRegressionAt: startedAt,
    completedScheduledActivities: [],
    liveSonarQueries: 0,
    uniqueIssuesDiscovered: 0,
    sonarIssueKeys: [],
    eligibleMaintenanceTasks: 0,
    engineerProposals: 0,
    verifiedPatches: 0,
    rejectedPatches: 0,
    comparisonMismatches: 0,
    currentEngineerTaskId: null,
    currentVerifierTaskId: null,
    status: "ACTIVE",
    completedCycles: 0,
    completedTaskFingerprints: [],
    regressionScenarioIds: [],
    successfulOperations: 0,
    failedOperations: 0,
    skippedOperations: 0,
    activeProcessingMs: 0,
    scheduledWaitingMs: 0,
    downtimeMs: 0,
    lastCheckpointAt: startedAt,
    lastSonar: null,
    lastRegression: null,
    failures: [],
    recoveryHistory: [],
  };
};

const latestScoutEvidence = (projectRoot: string, notBeforeMs?: number): { executedAt?: string; issueCount: number; issueKeys?: string[]; qualityGate: { status?: string } | null; candidate: { fingerprint?: string; id?: string } | null; source: string } | null => {
  const directory = resolve(projectRoot, "storage", "scout-live");
  if (!existsSync(directory)) return null;
  const files = readdirSync(directory).filter((file) => file.endsWith(".json")).sort();
  const file = files.at(-1);
  if (!file) return null;
  const evidence = JSON.parse(readFileSync(join(directory, file), "utf8")) as { executedAt?: string; issueCount: number; issueKeys?: string[]; qualityGate: { status?: string } | null; candidate: { fingerprint?: string; id?: string } | null; source: string };
  return notBeforeMs !== undefined && (!evidence.executedAt || Date.parse(evidence.executedAt) < notBeforeMs) ? null : evidence;
};

const copyReportToRun = (projectRoot: string, shiftId: string): void => {
  const sourceRoot = resolve(projectRoot, "reports", "live");
  const destinationRoot = runEvidenceRoot(projectRoot, shiftId);
  mkdirSync(destinationRoot, { recursive: true });
  for (const name of ["latest.json", "latest.md", "latest.html"]) {
    const source = join(sourceRoot, name);
    if (existsSync(source)) {
      const sanitized = redact(readFileSync(source, "utf8"));
      writeFileSync(join(destinationRoot, name.replace("latest", "morning-report")), sanitized, "utf8");
    }
  }
};

const recordRegression = (projectRoot: string, shiftId: string, result: RegressionBatchResult): void => {
  const path = join(runEvidenceRoot(projectRoot, shiftId), "regression-results.json");
  const current = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as RegressionBatchResult[] : [];
  atomicWrite(path, [...current, result]);
};

const latestEvidenceSince = <T extends { taskId?: string; status?: string }>(projectRoot: string, directoryName: string, notBeforeMs: number): T | null => {
  const directory = resolve(projectRoot, "storage", directoryName);
  if (!existsSync(directory)) return null;
  const files = readdirSync(directory).filter((file) => file.endsWith(".json")).sort();
  for (const file of files.reverse()) {
    const path = join(directory, file);
    if (statSync(path).mtimeMs >= notBeforeMs) return JSON.parse(readFileSync(path, "utf8")) as T;
  }
  return null;
};

const omegaSucceeded = (result: { status?: unknown }): boolean => {
  const status = String(result.status ?? "").toLowerCase();
  return ["completed", "succeeded", "success", "ok"].includes(status);
};

const executeScheduledActivity = async (projectRoot: string, state: OvernightState, activity: "scout" | "regression", scheduledAt: string): Promise<void> => {
  const cycleNumber = state.completedCycles + 1;
  const cycleId = `${state.shiftId}-${activity}-${cycleNumber}`;
  const started = Date.now();
  appendEvent(projectRoot, state.shiftId, { timestamp: now(), kind: "cycle-start", cycleId, detail: `Starting scheduled ${activity} activity` });
  try {
    if (activity === "scout") {
      const input = liveInput(state.completedTaskFingerprints);
      if (state.completedTaskFingerprints.length >= MAX_ENGINEER_TASKS) input.engineerMode = "none";
      const result = await runShift(input, {
        projectRoot,
        checkpointPath: join(overnightRoot(projectRoot), state.shiftId, "cycles", `${cycleId}.omega-checkpoint.json`),
        journalRunId: cycleId,
      });
      if (!omegaSucceeded(result)) throw new Error(`Omega Scout workflow returned status ${String(result.status)}`);
      const scout = latestScoutEvidence(projectRoot, started);
      if (!scout) throw new Error("No fresh Scout evidence was recorded for this scheduled query");
      const fingerprint = scout.candidate?.fingerprint ?? null;
      const repeated = Boolean(fingerprint && state.completedTaskFingerprints.includes(fingerprint));
      state.lastSonar = {
        requestedAt: scout.executedAt ?? now(),
        revision: state.originalCommit,
        findings: scout.issueCount,
        qualityGateStatus: scout.qualityGate?.status ?? "NONE",
        eligibleCandidate: repeated ? null : scout.candidate?.id ?? null,
        skippedCandidates: repeated && scout.candidate?.id ? [{ id: scout.candidate.id, reason: "Already completed in this shift" }] : [],
        connectionFailure: null,
      };
      state.liveSonarQueries = (state.liveSonarQueries ?? 0) + 1;
      if (scout.issueKeys) {
        state.sonarIssueKeys = [...new Set([...(state.sonarIssueKeys ?? []), ...scout.issueKeys])];
        state.uniqueIssuesDiscovered = state.sonarIssueKeys.length;
      } else {
        state.uniqueIssuesDiscovered = Math.max(state.uniqueIssuesDiscovered ?? 0, scout.issueCount);
      }
      if (scout.candidate && !repeated && state.completedTaskFingerprints.length < MAX_ENGINEER_TASKS) {
        state.eligibleMaintenanceTasks = (state.eligibleMaintenanceTasks ?? 0) + 1;
        if (fingerprint) state.completedTaskFingerprints.push(fingerprint);
        const engineer = latestEvidenceSince<{ taskId: string; status: string }>(projectRoot, "engineer", started);
        if (engineer?.status === "PROPOSED") {
          state.currentEngineerTaskId = engineer.taskId;
          state.engineerProposals = (state.engineerProposals ?? 0) + 1;
          const verifier = latestEvidenceSince<{ taskId: string; finalVerdict: string; mismatchCount?: number }>(projectRoot, "verifier", started);
          if (verifier && verifier.taskId === engineer.taskId) {
            state.currentVerifierTaskId = verifier.taskId;
            state.comparisonMismatches = (state.comparisonMismatches ?? 0) + (verifier.mismatchCount ?? 0);
            if (verifier.finalVerdict === "PASSED_LOCAL_CHECKS") state.verifiedPatches = (state.verifiedPatches ?? 0) + 1;
            else state.rejectedPatches = (state.rejectedPatches ?? 0) + 1;
          }
        }
        appendEvent(projectRoot, state.shiftId, { timestamp: now(), kind: "engineer", cycleId, detail: `Eligible maintenance task ${scout.candidate.id} processed` });
      } else {
        appendEvent(projectRoot, state.shiftId, { timestamp: now(), kind: "scout", cycleId, detail: `${scout.issueCount} live findings; no eligible maintenance task` });
      }
      state.successfulOperations += 1;
    } else {
      const regression = runRegressionBatch({
        batchId: `${cycleId}-regression`,
        cycleId,
        seed: state.completedCycles + 1,
        batchSize: 1000,
        completedScenarioIds: new Set(state.regressionScenarioIds),
      });
      state.lastRegression = regression;
      state.regressionScenarioIds.push(...regression.scenarioIds);
      recordRegression(projectRoot, state.shiftId, regression);
      appendEvent(projectRoot, state.shiftId, { timestamp: regression.endedAt, kind: "regression", cycleId, detail: `${regression.executionCount} independent regression scenarios executed; ${regression.failedCount} failed`, durationMs: regression.durationMs, status: regression.failedCount ? "FAILED" : "PASSED" });
      state.completedCycles += 1;
      state.successfulOperations += 1;
    }
    state.completedScheduledActivities = [...(state.completedScheduledActivities ?? []), `${activity}:${scheduledAt}`];
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown scheduled activity failure";
    state.failedOperations += 1;
    state.failures.push({ timestamp: now(), operation: cycleId, error: redact(message) });
    appendEvent(projectRoot, state.shiftId, { timestamp: now(), kind: "error", cycleId, detail: message, status: "FAILED" });
  }
  state.activeProcessingMs += Date.now() - started;
  state.lastCheckpointAt = now();
  saveState(projectRoot, state);
  try {
    generateReport({ projectRoot, source: "live" });
    copyReportToRun(projectRoot, state.shiftId);
    appendEvent(projectRoot, state.shiftId, { timestamp: now(), kind: "report", cycleId, detail: "Live dashboard refreshed" });
  } catch (error) {
    state.failures.push({ timestamp: now(), operation: "report", error: redact(error instanceof Error ? error.message : "Report failed") });
  }
  saveState(projectRoot, state);
};

const sleepUntil = async (targetMs: number): Promise<number> => {
  const start = Date.now();
  const delay = Math.max(0, targetMs - start);
  if (delay > 0) await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, delay));
  return Date.now() - start;
};

const nextDueAfter = (scheduledAt: string, intervalMs: number, currentMs: number): number => {
  let due = Date.parse(scheduledAt) + intervalMs;
  while (due <= currentMs) due += intervalMs;
  return due;
};

export async function runOvernight(options: OvernightOptions): Promise<OvernightState> {
  const projectRoot = resolve(options.projectRoot ?? process.cwd());
  const state = await makeState(projectRoot, options);
  acquireLock(projectRoot, state.shiftId);
  mkdirSync(runEvidenceRoot(projectRoot, state.shiftId), { recursive: true });
  saveState(projectRoot, state);
  appendEvent(projectRoot, state.shiftId, { timestamp: state.startedAt, kind: "shift-start", detail: `Live ${state.rehearsal ? "rehearsal" : "overnight"} shift started for ${state.durationMs}ms` });
  try {
    while (Date.now() < Date.parse(state.intendedFinishAt)) {
      const nextScout = Date.parse(state.nextScoutAt ?? state.nextScheduledAt);
      const nextRegression = Date.parse(state.nextRegressionAt ?? state.nextScheduledAt);
      const nextDue = Math.min(nextScout, nextRegression, Date.parse(state.intendedFinishAt));
      state.nextScheduledAt = new Date(nextDue).toISOString();
      if (Date.now() < nextDue) {
        const waited = await sleepUntil(nextDue);
        state.scheduledWaitingMs += waited;
        appendEvent(projectRoot, state.shiftId, { timestamp: now(), kind: "wait", detail: `Scheduled waiting completed after ${waited}ms`, durationMs: waited });
      }
      if (Date.now() >= Date.parse(state.intendedFinishAt)) break;
      const current = Date.now();
      if (current >= nextScout && current < Date.parse(state.intendedFinishAt)) {
        const scheduledAt = state.nextScoutAt ?? state.startedAt;
        await executeScheduledActivity(projectRoot, state, "scout", scheduledAt);
        state.nextScoutAt = new Date(nextDueAfter(scheduledAt, state.scoutIntervalMs, Date.now())).toISOString();
      }
      if (Date.now() >= Date.parse(state.intendedFinishAt)) break;
      if (Date.now() >= nextRegression) {
        const scheduledAt = state.nextRegressionAt ?? state.startedAt;
        await executeScheduledActivity(projectRoot, state, "regression", scheduledAt);
        state.nextRegressionAt = new Date(nextDueAfter(scheduledAt, state.regressionIntervalMs, Date.now())).toISOString();
      }
      state.nextScheduledAt = new Date(Math.min(Date.parse(state.nextScoutAt ?? state.intendedFinishAt), Date.parse(state.nextRegressionAt ?? state.intendedFinishAt))).toISOString();
      saveState(projectRoot, state);
    }
    state.status = "COMPLETED";
    state.endedAt = now();
    state.lastCheckpointAt = state.endedAt;
    appendEvent(projectRoot, state.shiftId, { timestamp: state.endedAt, kind: "shift-end", detail: "Configured wall-clock duration elapsed; shift completed" });
    saveState(projectRoot, state);
    generateReport({ projectRoot, source: "live" });
    copyReportToRun(projectRoot, state.shiftId);
    return state;
  } catch (error) {
    state.status = "FAILED";
    state.endedAt = now();
    state.failures.push({ timestamp: state.endedAt, operation: "shift", error: redact(error instanceof Error ? error.message : "Overnight shift failed") });
    saveState(projectRoot, state);
    throw error;
  } finally {
    releaseLock(projectRoot);
  }
}

export async function resumeOvernight(projectRoot = process.cwd()): Promise<OvernightState> {
  const root = resolve(projectRoot);
  const state = readActiveState(root);
  if (!state) throw new Error("No persisted overnight shift is available to resume");
  if (state.status === "COMPLETED") return state;
  const previousCheckpoint = Date.parse(state.lastCheckpointAt);
  const downtimeMs = Number.isFinite(previousCheckpoint) ? Math.max(0, Date.now() - previousCheckpoint) : 0;
  state.downtimeMs += downtimeMs;
  state.recoveryHistory.push({ timestamp: now(), reason: "Process resumed from persisted shift state", downtimeMs });
  state.status = "ACTIVE";
  state.nextScheduledAt = new Date(Math.max(Date.now(), Date.parse(state.nextScheduledAt))).toISOString();
  saveState(root, state);
  appendEvent(root, state.shiftId, { timestamp: now(), kind: "recovery", detail: `Resumed after ${downtimeMs}ms downtime`, durationMs: downtimeMs });
  acquireLock(root, state.shiftId);
  try {
    while (Date.now() < Date.parse(state.intendedFinishAt)) {
      const nextScout = Date.parse(state.nextScoutAt ?? state.nextScheduledAt);
      const nextRegression = Date.parse(state.nextRegressionAt ?? state.nextScheduledAt);
      const nextDue = Math.min(nextScout, nextRegression, Date.parse(state.intendedFinishAt));
      state.nextScheduledAt = new Date(nextDue).toISOString();
      if (Date.now() < nextDue) {
        const waited = await sleepUntil(nextDue);
        state.scheduledWaitingMs += waited;
      }
      if (Date.now() >= Date.parse(state.intendedFinishAt)) break;
      const current = Date.now();
      if (current >= nextScout) {
        const scheduledAt = state.nextScoutAt ?? state.startedAt;
        await executeScheduledActivity(root, state, "scout", scheduledAt);
        state.nextScoutAt = new Date(nextDueAfter(scheduledAt, state.scoutIntervalMs, Date.now())).toISOString();
      }
      if (Date.now() >= Date.parse(state.intendedFinishAt)) break;
      if (Date.now() >= nextRegression) {
        const scheduledAt = state.nextRegressionAt ?? state.startedAt;
        await executeScheduledActivity(root, state, "regression", scheduledAt);
        state.nextRegressionAt = new Date(nextDueAfter(scheduledAt, state.regressionIntervalMs, Date.now())).toISOString();
      }
      state.nextScheduledAt = new Date(Math.min(Date.parse(state.nextScoutAt ?? state.intendedFinishAt), Date.parse(state.nextRegressionAt ?? state.intendedFinishAt))).toISOString();
      saveState(root, state);
    }
    state.status = "COMPLETED";
    state.endedAt = now();
    appendEvent(root, state.shiftId, { timestamp: state.endedAt, kind: "shift-end", detail: "Resumed shift completed" });
    saveState(root, state);
    generateReport({ projectRoot: root, source: "live" });
    copyReportToRun(root, state.shiftId);
    return state;
  } finally {
    releaseLock(root);
  }
}

export const readOvernightStatus = (projectRoot = process.cwd()): OvernightState | null => readActiveState(resolve(projectRoot));

export const exportOvernightEvidence = (projectRoot: string, shiftId: string, destination: string): string => {
  const sourceRoot = runEvidenceRoot(resolve(projectRoot), shiftId);
  const destinationRoot = resolve(projectRoot, destination);
  if (!existsSync(sourceRoot)) throw new Error(`No evidence exists for shift ${shiftId}`);
  mkdirSync(destinationRoot, { recursive: true });
  for (const name of ["events.jsonl", "activity.log", "summary.json", "regression-results.json", "morning-report.md", "morning-report.html", "morning-report.json"]) {
    const source = join(sourceRoot, name);
    if (existsSync(source)) writeFileSync(join(destinationRoot, name), redact(readFileSync(source, "utf8")), "utf8");
  }
  return destinationRoot;
};

export const generateOvernightReport = (projectRoot = process.cwd()): OvernightState | null => {
  const root = resolve(projectRoot);
  const state = readActiveState(root);
  if (!state) return null;
  generateReport({ projectRoot: root, source: "live" });
  copyReportToRun(root, state.shiftId);
  return state;
};

const check = (name: string, status: PreflightItem["status"], detail: string): PreflightItem => ({ name, status, detail });

export async function runOvernightPreflight(projectRoot = process.cwd()): Promise<PreflightResult> {
  const root = resolve(projectRoot);
  const items: PreflightItem[] = [];
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  const nodeMinor = Number(process.versions.node.split(".")[1]);
  items.push(check("Node.js compatibility", nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 18) ? "PASS" : "FAIL", process.version));
  items.push(check("Omega package", existsSync(resolve(root, "node_modules", "@future-agi", "omega-core")) ? "PASS" : "FAIL", "@future-agi/omega-core is installed"));
  const tirion = await checkTirionAvailability();
  items.push(check("Tirion executable", tirion.available ? "PASS" : "WARNING", tirion.available ? `${tirion.executable} ${tirion.version ?? ""}`.trim() : "Not available; live Engineer tasks will be blocked"));
  try {
    loadDotEnv(root);
    const config = requireLiveSonarConfig();
    items.push(check("SonarQube credentials", "PASS", "Required variables are present; values are not printed"));
    const client = new SonarCloudClient({ baseUrl: config.url, token: config.token });
    const requestedAt = now();
    const [issues, gate] = await Promise.all([client.listOpenIssues(config.projectKey), client.getQualityGateStatus(config.projectKey)]);
    items.push(check("SonarQube connectivity", "PASS", `${issues.length} open findings retrieved at ${requestedAt}`));
    items.push(check("SonarQube quality gate", gate.status === "OK" ? "PASS" : "WARNING", `Actual status: ${gate.status}`));
  } catch (error) {
    items.push(check("SonarQube connectivity", "FAIL", redact(error instanceof Error ? error.message : "SonarQube check failed")));
  }
  try {
    const status = await execFile("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
    items.push(check("Git repository", "PASS", status.stdout.trim() ? "Repository has local changes; shift will evaluate current HEAD" : "Working tree is clean"));
  } catch {
    items.push(check("Git repository", "FAIL", "Git repository could not be inspected"));
  }
  const active = readActiveState(root);
  items.push(check("Active shifts", active?.status === "ACTIVE" ? "WARNING" : "PASS", active?.status === "ACTIVE" ? `Shift ${active.shiftId} is already active` : "No active shift"));
  try {
    const directory = join(overnightRoot(root), "preflight");
    mkdirSync(directory, { recursive: true });
    const probe = join(directory, ".write-check.tmp");
    writeFileSync(probe, "ok", "utf8");
    rmSync(probe, { force: true });
    items.push(check("Evidence directory write access", "PASS", directory));
  } catch {
    items.push(check("Evidence directory write access", "FAIL", "Could not write the private evidence directory"));
  }
  try {
    const disk = statfsSync(root);
    items.push(check("Disk space", disk.bavail > 1024 * 1024 ? "PASS" : "WARNING", `${Math.round((disk.bavail * disk.bsize) / 1024 / 1024)} MiB available`));
  } catch {
    items.push(check("Disk space", "NOT VERIFIED", "Windows filesystem capacity was not available through Node"));
  }
  items.push(check("Model spending budget", "NOT VERIFIED", "Provider usage pricing is not exposed by the configured Tirion executable"));
  const ready = !items.some((item) => item.status === "FAIL");
  return { checkedAt: now(), ready, items };
}
