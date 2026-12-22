import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";
import type { ShiftInput } from "../workflow.ts";

export type SavedShiftCheckpoint = {
  workflowRunId: string;
  workflowId: string;
  input: ShiftInput;
  checkpoint: AgentWorkflowCheckpoint;
  updatedAt: string;
  journalRunId?: string;
};

export function saveShiftCheckpoint(
  filePath: string,
  value: SavedShiftCheckpoint,
): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(temporaryPath, filePath);
}

export function readShiftCheckpoint(filePath: string): SavedShiftCheckpoint {
  return JSON.parse(readFileSync(filePath, "utf8")) as SavedShiftCheckpoint;
}
