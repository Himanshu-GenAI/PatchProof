import type { SonarIssue, SonarQualityGate, SonarSeverity } from "../types.js";

type SonarIssueResponse = {
  issues?: Array<{
    key: string;
    rule: string;
    severity: SonarSeverity;
    component: string;
    line?: number;
    message: string;
    status?: string;
    type?: string;
  }>;
};

type SonarQualityGateResponse = {
  projectStatus?: SonarQualityGate;
};

export type SonarCloudClientOptions = {
  baseUrl: string;
  token?: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
};

export class SonarCloudClient {
  private readonly baseUrl: string;
  private readonly token?: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(options: SonarCloudClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.token = options.token;
    this.fetcher = options.fetcher ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.maxRetries = options.maxRetries ?? 2;
  }

  private async requestJson<T>(url: URL, requestName: string): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        const response = await this.fetcher(url, {
          headers,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (response.status === 401 || response.status === 403) {
          throw new Error(`SonarQube ${requestName} request failed: authentication or authorization error`);
        }
        if (!response.ok) {
          if (response.status >= 500 && attempt < this.maxRetries) {
            await new Promise((resolvePromise) => setTimeout(resolvePromise, 250 * 2 ** attempt));
            continue;
          }
          throw new Error(`SonarQube ${requestName} request failed with HTTP ${response.status}`);
        }
        return (await response.json()) as T;
      } catch (error) {
        lastError = error;
        if (error instanceof Error && /authentication|authorization/.test(error.message)) throw error;
        if (attempt < this.maxRetries) {
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 250 * 2 ** attempt));
          continue;
        }
      }
    }
    if (lastError instanceof Error && lastError.message.includes("SonarQube")) throw lastError;
    throw new Error(`SonarQube ${requestName} request failed: network error or timeout`);
  }

  async listOpenIssues(componentKey: string): Promise<SonarIssue[]> {
    const url = new URL(`${this.baseUrl}/api/issues/search`);
    url.searchParams.set("componentKeys", componentKey);
    url.searchParams.set("resolved", "false");
    url.searchParams.set("ps", "500");

    const payload = await this.requestJson<SonarIssueResponse>(url, "issue");
    return (payload.issues ?? []).map((issue) => ({
      key: issue.key,
      rule: issue.rule,
      severity: issue.severity,
      component: issue.component,
      ...(issue.line === undefined ? {} : { line: issue.line }),
      message: issue.message,
      ...(issue.status === undefined ? {} : { status: issue.status }),
      ...(issue.type === undefined ? {} : { type: issue.type }),
    }));
  }

  async getQualityGateStatus(componentKey: string): Promise<SonarQualityGate> {
    const url = new URL(`${this.baseUrl}/api/qualitygates/project_status`);
    url.searchParams.set("projectKey", componentKey);
    const payload = await this.requestJson<SonarQualityGateResponse>(url, "quality gate");
    if (!payload.projectStatus?.status) {
      throw new Error("SonarQube quality gate response did not include a status");
    }
    return payload.projectStatus;
  }
}
