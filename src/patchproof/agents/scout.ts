import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { PatchCandidate, SonarIssue, SonarSeverity, SonarQualityGate } from "../types.js";

export type ScoutEvidence = {
  source: "fixture" | "live";
  executedAt: string;
  issueCount: number;
  issueKeys?: string[];
  qualityGate: SonarQualityGate | null;
  candidate: PatchCandidate | null;
};

export const saveScoutEvidence = (projectRoot: string, source: "fixture" | "live", evidence: ScoutEvidence): string => {
  const directory = resolve(projectRoot, "storage", `scout-${source}`);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `scout-${Date.now()}.json`);
  writeFileSync(path, `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
  return path;
};

const severityScore: Record<SonarSeverity, number> = {
  BLOCKER: 500,
  CRITICAL: 400,
  MAJOR: 300,
  MINOR: 200,
  INFO: 100,
};

const highRiskTypes = new Set(["SECURITY_HOTSPOT", "VULNERABILITY"]);
const sensitivePathPattern = /(secret|credential|password|token|private|auth|encrypt|decrypt)/i;
const maintainabilityPattern = /(complexity|duplicate|refactor|maintainab|code smell)/i;

const normalizePath = (file: string): string =>
  file.replaceAll("\\", "/").replace(/^\.\//, "");

export const sourcePath = (component: string): string => {
  const separator = component.indexOf(":");
  return normalizePath(separator === -1 ? component : component.slice(separator + 1));
};

export const isSuitableMiniCartSourceFile = (file: string): boolean => {
  const normalizedFile = normalizePath(file);
  return (
    /^src\/minicart\/[^/]+\.ts$/.test(normalizedFile) &&
    !/(?:test|spec)\.ts$/.test(normalizedFile) &&
    !sensitivePathPattern.test(normalizedFile)
  );
};

const isHighRiskIssue = (issue: SonarIssue): boolean =>
  (issue.type !== undefined && highRiskTypes.has(issue.type)) ||
  sensitivePathPattern.test(`${issue.rule} ${issue.message}`);

const issueFingerprint = (issue: SonarIssue, file: string): string =>
  [issue.rule, file, issue.line ?? "", issue.message.trim()].join("|");

const priorityReason = (issue: SonarIssue, file: string): string => {
  const reasons = ["eligible MiniCart source file", `${issue.severity} severity`];
  if (issue.line !== undefined) reasons.push("precise source location");
  if (issue.type !== undefined) reasons.push(`${issue.type.toLowerCase()} issue type`);
  if (maintainabilityPattern.test(issue.message)) reasons.push("maintenance-oriented message");
  return reasons.join(", ");
};

export function selectPatchCandidate(
  issues: SonarIssue[],
  attemptedFingerprints: ReadonlySet<string> = new Set(),
): PatchCandidate | null {
  const candidates = issues
    .map((issue) => {
      const file = sourcePath(issue.component);
      const fingerprint = issueFingerprint(issue, file);
      const safeFile = isSuitableMiniCartSourceFile(file);
      const safeIssue = !isHighRiskIssue(issue);
      return {
        issue,
        file,
        fingerprint,
        eligible: safeFile && safeIssue,
        priorityScore:
          severityScore[issue.severity] +
          (safeFile ? 100 : 0) +
          (issue.line === undefined ? 0 : 20) +
          (issue.type === "CODE_SMELL" || issue.type === "BUG" ? 15 : 0) +
          (maintainabilityPattern.test(issue.message) ? 10 : 0),
      };
    })
    .filter(({ eligible, fingerprint }) => eligible && !attemptedFingerprints.has(fingerprint))
    .sort((left, right) => {
      if (right.priorityScore !== left.priorityScore) {
        return right.priorityScore - left.priorityScore;
      }
      return left.fingerprint.localeCompare(right.fingerprint);
    });

  const selected = candidates[0];
  if (!selected) return null;

  return {
    id: selected.issue.key,
    fingerprint: selected.fingerprint,
    rule: selected.issue.rule,
    severity: selected.issue.severity,
    file: selected.file,
    ...(selected.issue.line === undefined ? {} : { line: selected.issue.line }),
    message: selected.issue.message,
    priorityScore: selected.priorityScore,
    reasonForPriority: priorityReason(selected.issue, selected.file),
    acceptanceCriteria: [
      `Resolve SonarQube issue ${selected.issue.key}.`,
      `Only modify the selected MiniCart source file: ${selected.file}.`,
      "Preserve the existing public behavior.",
      "Run the relevant automated tests before reporting success.",
    ],
  };
}
