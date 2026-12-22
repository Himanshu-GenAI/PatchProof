import { describe, expect, it } from "vitest";
import {
  REGRESSION_CATEGORIES,
  generateRegressionScenarios,
  runRegressionBatch,
} from "./regression.ts";

describe("Independent overnight regression workload", () => {
  it("generates deterministic, varied, unique scenarios with recurring boundaries", () => {
    const first = generateRegressionScenarios(11, "cycle-a", 1000);
    const second = generateRegressionScenarios(11, "cycle-a", 1000);
    expect(first.map((scenario) => scenario.id)).toEqual(second.map((scenario) => scenario.id));
    expect(first).toHaveLength(1000);
    expect(new Set(first.map((scenario) => scenario.inputFingerprint)).size).toBe(1000);
    expect(first.filter((scenario) => scenario.intentionalBoundary)).toHaveLength(10);
    expect(new Set(first.map((scenario) => scenario.category))).toEqual(new Set(REGRESSION_CATEGORIES));
    expect(new Set(first.slice(10).map((scenario) => JSON.stringify(scenario.input))).size).toBe(990);
  });

  it("runs independent expected-value and invariant checks", () => {
    const result = runRegressionBatch({ batchId: "batch-a", cycleId: "cycle-a", seed: 11, batchSize: 1000 });
    expect(result.scenarioCount).toBe(1000);
    expect(result.executionCount).toBe(1000);
    expect(result.uniqueInputCount).toBe(1000);
    expect(result.repeatedBoundaryCount).toBe(10);
    expect(result.passedCount).toBe(1000);
    expect(result.failedCount).toBe(0);
    expect(result.failures).toEqual([]);
  });

  it("persists scenario identity semantics by skipping completed scenarios", () => {
    const first = runRegressionBatch({ batchId: "batch-a", cycleId: "cycle-a", seed: 11 });
    const second = runRegressionBatch({
      batchId: "batch-b",
      cycleId: "cycle-a",
      seed: 11,
      completedScenarioIds: new Set(first.scenarioIds),
    });
    expect(second.skippedCount).toBe(1000);
    expect(second.passedCount).toBe(0);
    expect(second.failedCount).toBe(0);
  });
});
