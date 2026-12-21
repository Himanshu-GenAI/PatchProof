import { describe, expect, it } from "vitest";
import { runGenuineRecoveryTest } from "./recovery.ts";

describe("Night Shift pull-the-plug recovery", () => {
  it.skipIf(process.env.PATCHPROOF_DISABLE_RECOVERY_INTEGRATION === "1")("terminates one real child and resumes from the persisted verification batch", async () => {
    const evidence = await runGenuineRecoveryTest(process.cwd());

    expect(evidence.interrupted).toBe(true);
    expect(evidence.terminationObserved).toBe(true);
    expect(evidence.originalProcessId).toBeGreaterThan(0);
    expect(evidence.newProcessId).toBeGreaterThan(0);
    expect(evidence.lastCompletedComparison).toBeGreaterThan(0);
    expect(evidence.firstComparisonAfterRecovery).toBe(evidence.lastCompletedComparison + 1);
    expect(evidence.finalComparisonCount).toBe(100_000);
    expect(evidence.repeatedCompletedOperations).toBe(0);
    expect(evidence.tirionInvocationsDuringRecovery).toBeNull();
    expect(evidence.completedOperationsSkipped).toBe(evidence.lastCompletedComparison);
    expect(evidence.inputTraceMatchedReference).toBe(true);
    expect(evidence.finalVerificationResult).toEqual(evidence.referenceVerificationResult);
  }, 180_000);
});
