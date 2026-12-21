import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { selectPatchCandidate } from "./agents/scout.ts";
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
  };
};

const printJson = (value: unknown): void => {
  console.log(JSON.stringify(value, null, 2));
};

const main = async (): Promise<void> => {
  const command = process.argv[2] ?? "status";
  const live = process.argv.includes("--live");

  if (command === "scout") {
    if (!live) {
      printJson({
        source: "fixture",
        fixture: defaultShiftInput.fixturePath,
        findings: fixtureIssues().length,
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

  console.error("Usage: scout [--live] | shift [--live] [--pause-after-retrieve] | resume | status");
  process.exitCode = 1;
};

await main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "PatchProof command failed";
  console.error(JSON.stringify({ error: message }, null, 2));
  process.exitCode = 1;
});
