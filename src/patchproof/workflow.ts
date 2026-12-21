import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import {
  AgentWorkflowRunner,
  FileOmegaDurableTaskJournalStore,
  OmegaRuntime,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  type JsonObject,
} from "@future-agi/omega-core";
import { loadDotEnv, requireLiveSonarConfig } from "./config.ts";
import { selectPatchCandidate } from "./agents/scout.ts";
import { SonarCloudClient } from "./integrations/sonarcloud.ts";
import type { PatchCandidate, SonarIssue, SonarQualityGate } from "./types.ts";
import {
  readShiftCheckpoint,
  saveShiftCheckpoint,
  type SavedShiftCheckpoint,
} from "./storage/checkpoint-store.ts";

export type ShiftInput = {
  mode: "fixture" | "live";
  componentKey: string;
  fixturePath: string;
};

export type ShiftRunOptions = {
  projectRoot?: string;
  checkpointPath?: string;
  pauseAfter?: string;
  journalRunId?: string;
};

export const defaultShiftInput: ShiftInput = {
  mode: "fixture",
  componentKey: "patchproof",
  fixturePath: "fixtures/sonarqube-open-issues.json",
};

const projectPath = (projectRoot: string, relativePath: string): string => {
  if (isAbsolute(relativePath)) throw new Error("Fixture path must be relative to the project");
  const root = resolve(projectRoot);
  const resolved = resolve(root, relativePath);
  const fromRoot = relative(root, resolved);
  if (fromRoot.startsWith("..") || isAbsolute(fromRoot)) {
    throw new Error("Fixture path must remain inside the project");
  }
  return resolved;
};

const loadFixtureIssues = (projectRoot: string, fixturePath: string): SonarIssue[] => {
  const fixture = JSON.parse(
    readFileSync(projectPath(projectRoot, fixturePath), "utf8"),
  ) as { _fixture?: boolean; issues?: SonarIssue[] };
  if (fixture._fixture !== true) {
    throw new Error("Refusing to use an unlabeled SonarQube fixture");
  }
  return fixture.issues ?? [];
};

type RetrievedSonarData = {
  issues: SonarIssue[];
  qualityGate: SonarQualityGate | null;
};

const retrieveIssues = async (
  input: ShiftInput,
  projectRoot: string,
): Promise<RetrievedSonarData> => {
  if (input.mode === "fixture") {
    return {
      issues: loadFixtureIssues(projectRoot, input.fixturePath),
      qualityGate: null,
    };
  }

  loadDotEnv(projectRoot);
  const config = requireLiveSonarConfig();
  const client = new SonarCloudClient({ baseUrl: config.url, token: config.token });
  return {
    issues: await client.listOpenIssues(config.projectKey),
    qualityGate: await client.getQualityGateStatus(config.projectKey),
  };
};

const createTools = (projectRoot: string) => {
  const retrieveIssuesTool = tool<
  ShiftInput,
  RetrievedSonarData
>({
  name: "retrieve_sonarqube_issues",
  description: "Retrieve open SonarQube issues from a labeled fixture or SonarQube Cloud.",
  inputSchema: {
    mode: { type: "string", enum: ["fixture", "live"] },
    componentKey: "string",
    fixturePath: "string",
  },
  execute: async (input) => retrieveIssues(input, projectRoot),
  });

  const scoutTool = tool<
    { issues: SonarIssue[]; qualityGate: SonarQualityGate | null },
    { candidate: PatchCandidate | null; findings: number; qualityGate: SonarQualityGate | null }
  >({
  name: "scout_patch_candidate",
  description: "Select one safe, eligible MiniCart maintenance candidate.",
  inputSchema: {
    issues: { type: "array", items: { type: "object" } },
    qualityGate: { type: ["object", "null"] },
  },
    execute: ({ issues, qualityGate }) => ({
      candidate: selectPatchCandidate(issues),
      findings: issues.length,
      qualityGate,
    }),
  });

  return { retrieveIssuesTool, scoutTool };
};

export function createMaintenanceWorkflow(workflowTools: ReturnType<typeof createTools>) {
  return defineWorkflow({
    id: "patchproof-maintenance-shift",
    name: "PatchProof maintenance shift",
    version: "0.1.0",
    description: "Retrieve SonarQube issues and select one safe MiniCart maintenance task.",
    steps: [
      inputStep(),
      toolStep("retrieve-issues", workflowTools.retrieveIssuesTool, {
        arguments: {
          mode: "{{input.mode}}",
          componentKey: "{{input.componentKey}}",
          fixturePath: "{{input.fixturePath}}",
        },
      }),
      toolStep("scout", workflowTools.scoutTool, {
        arguments: {
          issues: "{{nodes.retrieve-issues.content.issues}}",
          qualityGate: "{{nodes.retrieve-issues.content.qualityGate}}",
        },
      }),
      outputStep("selected-task", {
        inputFrom: "nodes.scout.content",
      }),
    ],
  }).workflow;
}

const checkpointFile = (projectRoot: string, configuredPath?: string): string =>
  configuredPath ?? resolve(projectRoot, "storage", "shift-checkpoint.json");

const journalFile = (projectRoot: string): string =>
  resolve(projectRoot, "storage", "tool-journal.json");

const journalId = (input: ShiftInput, options: ShiftRunOptions): string =>
  options.journalRunId ?? `patchproof-shift-${input.mode}-${input.componentKey}-${Date.now()}`;

export async function runShift(
  input: ShiftInput = defaultShiftInput,
  options: ShiftRunOptions = {},
) {
  const projectRoot = options.projectRoot ?? process.cwd();
  const checkpointPath = checkpointFile(projectRoot, options.checkpointPath);
  const logicalJournalRunId = journalId(input, options);
  const tools = new ToolRegistry({ validateInput: true });
  const workflowTools = createTools(projectRoot);
  tools.register(workflowTools.retrieveIssuesTool).register(workflowTools.scoutTool);
  const drainController = new AbortController();
  const workflow = createMaintenanceWorkflow(workflowTools);
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({
      tools,
      autoTracing: false,
      journal: {
        store: new FileOmegaDurableTaskJournalStore(journalFile(projectRoot)),
        runId: logicalJournalRunId,
        epochId: "maintenance-shift",
      },
    }),
    journal: {
      store: new FileOmegaDurableTaskJournalStore(journalFile(projectRoot)),
      runId: logicalJournalRunId,
      epochId: "maintenance-shift",
    },
    durability: "sync",
    onCheckpoint: async (checkpoint, context) => {
      const saved: SavedShiftCheckpoint = {
        workflowRunId: context.workflowRunId,
        workflowId: context.workflowId,
        input,
        checkpoint,
        updatedAt: new Date().toISOString(),
        journalRunId: logicalJournalRunId,
      };
      saveShiftCheckpoint(checkpointPath, saved);
      if (
        options.pauseAfter &&
        checkpoint.completedNodeIds.includes(options.pauseAfter)
      ) {
        drainController.abort();
      }
    },
  });

  return runner.run(workflow, {
    input: input as unknown as JsonObject,
    drain: options.pauseAfter ? drainController.signal : undefined,
  });
}

export async function resumeShift(options: ShiftRunOptions = {}) {
  const projectRoot = options.projectRoot ?? process.cwd();
  const checkpointPath = checkpointFile(projectRoot, options.checkpointPath);
  const saved = readShiftCheckpoint(checkpointPath);
  const logicalJournalRunId = saved.journalRunId ?? saved.workflowRunId;
  const tools = new ToolRegistry({ validateInput: true });
  const workflowTools = createTools(projectRoot);
  tools.register(workflowTools.retrieveIssuesTool).register(workflowTools.scoutTool);
  const workflow = createMaintenanceWorkflow(workflowTools);
  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({
      tools,
      autoTracing: false,
      journal: {
        store: new FileOmegaDurableTaskJournalStore(journalFile(projectRoot)),
        runId: logicalJournalRunId,
        epochId: "maintenance-shift",
      },
    }),
    journal: {
      store: new FileOmegaDurableTaskJournalStore(journalFile(projectRoot)),
      runId: logicalJournalRunId,
      epochId: "maintenance-shift",
    },
    durability: "sync",
    onCheckpoint: async (checkpoint, context) => {
      saveShiftCheckpoint(checkpointPath, {
        workflowRunId: context.workflowRunId,
        workflowId: context.workflowId,
        input: saved.input,
        checkpoint,
        updatedAt: new Date().toISOString(),
        journalRunId: logicalJournalRunId,
      });
    },
  });

  return runner.resume(
    workflow,
    { input: saved.input as unknown as JsonObject },
    { checkpoint: saved.checkpoint, runId: saved.workflowRunId },
  );
}

export function readShiftStatus(options: ShiftRunOptions = {}) {
  const projectRoot = options.projectRoot ?? process.cwd();
  const checkpointPath = checkpointFile(projectRoot, options.checkpointPath);
  try {
    return readShiftCheckpoint(checkpointPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
