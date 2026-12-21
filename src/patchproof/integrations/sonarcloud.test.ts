import { describe, expect, it } from "vitest";
import { SonarCloudClient } from "./sonarcloud.js";

describe("SonarCloudClient", () => {
  it("normalizes open issues from the API", async () => {
    let requestedUrl = "";
    const client = new SonarCloudClient({
      baseUrl: "https://sonar.example.com/",
      token: "test-token",
      fetcher: async (input, init) => {
        requestedUrl = String(input);
        expect(init?.headers).toEqual({
          Accept: "application/json",
          Authorization: "Bearer test-token",
        });
        return new Response(
          JSON.stringify({
            issues: [
              {
                key: "issue-1",
                rule: "typescript:S3776",
                severity: "MAJOR",
                component: "project:src/minicart/cart.ts",
                line: 7,
                message: "Reduce complexity",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });

    await expect(client.listOpenIssues("patchproof")).resolves.toEqual([
      {
        key: "issue-1",
        rule: "typescript:S3776",
        severity: "MAJOR",
        component: "project:src/minicart/cart.ts",
        line: 7,
        message: "Reduce complexity",
      },
    ]);
    expect(requestedUrl).toContain("componentKeys=patchproof");
    expect(requestedUrl).toContain("resolved=false");
  });

  it("returns an empty list when SonarQube reports no issues", async () => {
    const client = new SonarCloudClient({
      baseUrl: "https://sonar.example.com",
      fetcher: async () =>
        new Response(JSON.stringify({ issues: [] }), { status: 200 }),
    });

    await expect(client.listOpenIssues("patchproof")).resolves.toEqual([]);
  });

  it("retrieves quality gate status", async () => {
    const client = new SonarCloudClient({
      baseUrl: "https://sonar.example.com",
      fetcher: async (input) => {
        expect(String(input)).toContain("/api/qualitygates/project_status");
        return new Response(
          JSON.stringify({ projectStatus: { status: "OK" } }),
          { status: 200 },
        );
      },
    });

    await expect(client.getQualityGateStatus("patchproof")).resolves.toEqual({
      status: "OK",
    });
  });

  it("normalizes authentication failures without exposing credentials", async () => {
    const client = new SonarCloudClient({
      baseUrl: "https://sonar.example.com",
      token: "do-not-print-this",
      fetcher: async () => new Response("unauthorized", { status: 401 }),
    });

    await expect(client.listOpenIssues("patchproof")).rejects.toThrow(
      "authentication or authorization error",
    );
  });

  it("raises a clear error when the API fails", async () => {
    const client = new SonarCloudClient({
      baseUrl: "https://sonar.example.com",
      fetcher: async () => new Response("unavailable", { status: 503 }),
    });

    await expect(client.listOpenIssues("patchproof")).rejects.toThrow(
      "SonarQube issue request failed with HTTP 503",
    );
  });
});
