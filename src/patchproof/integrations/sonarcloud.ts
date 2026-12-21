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
};

export class SonarCloudClient {
  private readonly baseUrl: string;
  private readonly token?: string;
  private readonly fetcher: typeof fetch;

  constructor(options: SonarCloudClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.token = options.token;
    this.fetcher = options.fetcher ?? fetch;
  }

  private async requestJson<T>(url: URL, requestName: string): Promise<T> {
    let response: Response;
    try {
      const headers: Record<string, string> = { Accept: "application/json" };
      if (this.token) headers.Authorization = `Bearer ${this.token}`;
      response = await this.fetcher(url, { headers });
    } catch {
      throw new Error(`SonarQube ${requestName} request failed: network error`);
    }

    if (response.status === 401 || response.status === 403) {
      throw new Error(`SonarQube ${requestName} request failed: authentication or authorization error`);
    }
    if (!response.ok) {
      throw new Error(`SonarQube ${requestName} request failed with HTTP ${response.status}`);
    }
    return (await response.json()) as T;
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
