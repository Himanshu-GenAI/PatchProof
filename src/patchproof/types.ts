export type SonarSeverity =
  | "BLOCKER"
  | "CRITICAL"
  | "MAJOR"
  | "MINOR"
  | "INFO";

export type SonarIssue = {
  key: string;
  rule: string;
  severity: SonarSeverity;
  component: string;
  line?: number;
  message: string;
  status?: string;
  type?: string;
};

export type SonarQualityGate = {
  status: string;
  conditions?: Array<{
    metricKey?: string;
    status?: string;
    errorThreshold?: string;
    actualValue?: string;
  }>;
};

export type PatchCandidate = {
  id: string;
  fingerprint: string;
  rule: string;
  severity: SonarSeverity;
  file: string;
  line?: number;
  message: string;
  priorityScore: number;
  reasonForPriority: string;
  acceptanceCriteria: string[];
};
