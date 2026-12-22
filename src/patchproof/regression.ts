import { createHash } from "node:crypto";
import type { CartItem, CouponCode, Inventory, MembershipTier, ShoppingCartInput, ShoppingCartTotal } from "../minicart/cart.ts";
import {
  calculateCartTotal,
  calculateCouponDiscount,
  calculateDeliveryCharge,
  calculateMembershipDiscount,
  calculateRewardPoints,
  calculateShoppingCart,
  hasStockAvailability,
  isCouponEligible,
} from "../minicart/cart.ts";

export const REGRESSION_CATEGORIES = [
  "delivery-threshold",
  "membership-discount",
  "coupon-eligibility",
  "coupon-maximum",
  "reward-points",
  "shopping-cart-totals",
  "stock-availability",
  "rounding-boundaries",
  "combined-discounts",
  "unusual-supported-inputs",
] as const;

export type RegressionCategory = typeof REGRESSION_CATEGORIES[number];

export type RegressionScenario = {
  id: string;
  category: RegressionCategory;
  seed: number;
  input: ShoppingCartInput;
  inputFingerprint: string;
  intentionalBoundary: boolean;
};

export type RegressionFailure = {
  scenario: RegressionScenario;
  expected: unknown;
  actual: unknown;
  reason: string;
};

export type RegressionBatchResult = {
  batchId: string;
  seed: number;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  scenarioCount: number;
  executionCount: number;
  passedCount: number;
  failedCount: number;
  skippedCount: number;
  uniqueInputCount: number;
  repeatedBoundaryCount: number;
  categoryCounts: Partial<Record<RegressionCategory, number>>;
  inputFingerprints: string[];
  scenarioIds: string[];
  failures: RegressionFailure[];
};

const round = (value: number): number => Math.round(value * 100) / 100;
const stable = (value: unknown): string => JSON.stringify(value);
const fingerprint = (input: ShoppingCartInput): string => createHash("sha256").update(stable(input)).digest("hex");

const nextValue = (seed: number, salt: number): number => {
  const digest = createHash("sha256").update(`${seed}:${salt}`).digest();
  return digest.readUInt32BE(0);
};

const item = (seed: number, index: number, priceOverride?: number, quantityOverride?: number): CartItem => ({
  name: `regression-item-${index}`,
  unitPrice: priceOverride ?? round(0.01 + (nextValue(seed, index) % 500000) / 100),
  quantity: quantityOverride ?? 1 + (nextValue(seed, index + 100) % 8),
});

const criticalInputs = (): Array<{ category: RegressionCategory; input: ShoppingCartInput }> => [
  { category: "delivery-threshold", input: { items: [{ name: "boundary-delivery-below", unitPrice: 999.99, quantity: 1 }], taxRate: 0 } },
  { category: "delivery-threshold", input: { items: [{ name: "boundary-delivery-at", unitPrice: 1000, quantity: 1 }], taxRate: 0 } },
  { category: "delivery-threshold", input: { items: [{ name: "boundary-delivery-above", unitPrice: 1000.01, quantity: 1 }], taxRate: 0 } },
  { category: "coupon-eligibility", input: { items: [{ name: "boundary-welcome-below", unitPrice: 499.99, quantity: 1 }], taxRate: 0, coupon: "WELCOME10" } },
  { category: "coupon-eligibility", input: { items: [{ name: "boundary-welcome-at", unitPrice: 500, quantity: 1 }], taxRate: 0, coupon: "WELCOME10" } },
  { category: "coupon-maximum", input: { items: [{ name: "boundary-welcome-cap", unitPrice: 5000, quantity: 1 }], taxRate: 0, coupon: "WELCOME10" } },
  { category: "membership-discount", input: { items: [{ name: "boundary-membership", unitPrice: 1000, quantity: 1 }], taxRate: 0, membership: "SILVER" } },
  { category: "reward-points", input: { items: [{ name: "boundary-points", unitPrice: 99.99, quantity: 1 }], taxRate: 0 } },
  { category: "rounding-boundaries", input: { items: [{ name: "boundary-rounding", unitPrice: 33.335, quantity: 3 }], taxRate: 18.125 } },
  { category: "unusual-supported-inputs", input: { items: [], taxRate: 0, membership: "NONE" } },
];

const generatedInput = (category: RegressionCategory, seed: number, index: number): ShoppingCartInput => {
  const count = 1 + (nextValue(seed, index + 1) % 4);
  const items: CartItem[] = Array.from({ length: count }, (_, itemIndex) => item(seed + index * 31, index * 10 + itemIndex));
  const membership: MembershipTier = ["NONE", "SILVER", "GOLD"][nextValue(seed, index + 2) % 3] as MembershipTier;
  const coupons: Array<CouponCode | undefined> = [undefined, "WELCOME10", "SAVE100"];
  const coupon = coupons[nextValue(seed, index + 3) % coupons.length];
  const taxRate = round((nextValue(seed, index + 4) % 3001) / 100);
  const inventory: Inventory = Object.fromEntries(items.map((current, itemIndex) => [current.name, nextValue(seed, index + itemIndex + 50) % 10]));

  if (category === "delivery-threshold") {
    const subtotalTarget = [999.98, 999.99, 1000, 1000.01, 1000.02][nextValue(seed, index + 60) % 5];
    return { items: [{ name: `delivery-${index}`, unitPrice: subtotalTarget, quantity: 1 }], taxRate: 0 };
  }
  if (category === "coupon-eligibility") {
    const subtotalTarget = [499.98, 499.99, 500, 500.01, 999.99, 1000][nextValue(seed, index + 61) % 6];
    return { items: [{ name: `coupon-${index}`, unitPrice: subtotalTarget, quantity: 1 }], taxRate, coupon };
  }
  if (category === "coupon-maximum") {
    return { items: [{ name: `coupon-cap-${index}`, unitPrice: round(1800 + (nextValue(seed, index + 62) % 500000) / 100), quantity: 1 }], taxRate, coupon: "WELCOME10" };
  }
  if (category === "stock-availability") {
    return { items, taxRate, inventory: Object.fromEntries(items.map((current) => [current.name, Math.max(0, current.quantity - (nextValue(seed, index + 70) % 2))])) };
  }
  if (category === "rounding-boundaries") {
    return { items: [{ name: `rounding-${index}`, unitPrice: round(0.01 + (nextValue(seed, index + 80) % 100000) / 100), quantity: 1 + (nextValue(seed, index + 81) % 7) }], taxRate: round((nextValue(seed, index + 82) % 3001) / 100) };
  }
  if (category === "unusual-supported-inputs") {
    return { items: nextValue(seed, index + 90) % 3 === 0 ? [] : [{ name: `unusual-${index}`, unitPrice: 0, quantity: nextValue(seed, index + 91) % 2 }], taxRate: nextValue(seed, index + 92) % 2 ? 0 : 30, membership, coupon };
  }
  return { items, taxRate, membership, coupon, inventory };
};

export const generateRegressionScenarios = (seed: number, cycleId: string, requestedCount = 1000): RegressionScenario[] => {
  const count = Math.max(criticalInputs().length, Math.floor(requestedCount));
  const scenarios: RegressionScenario[] = criticalInputs().map(({ category, input }, index) => ({
    id: `${cycleId}:boundary:${index}`,
    category,
    seed,
    input,
    inputFingerprint: fingerprint(input),
    intentionalBoundary: true,
  }));
  const used = new Set(scenarios.map((scenario) => scenario.inputFingerprint));
  let index = 0;
  while (scenarios.length < count) {
    const category = REGRESSION_CATEGORIES[index % REGRESSION_CATEGORIES.length];
    const scenarioSeed = seed * 100000 + index + 1;
    const input = generatedInput(category, scenarioSeed, index);
    const inputFingerprint = fingerprint(input);
    index += 1;
    if (used.has(inputFingerprint)) continue;
    used.add(inputFingerprint);
    scenarios.push({
      id: `${cycleId}:generated:${index}:${category}`,
      category,
      seed: scenarioSeed,
      input,
      inputFingerprint,
      intentionalBoundary: false,
    });
  }
  return scenarios;
};

const independentExpected = (input: ShoppingCartInput): ShoppingCartTotal => {
  const subtotal = round(input.items.reduce((sum, current) => sum + round(current.unitPrice * current.quantity), 0));
  const tax = round(subtotal * input.taxRate / 100);
  const total = round(subtotal + tax);
  const membershipRate = input.membership === "GOLD" ? 0.1 : input.membership === "SILVER" ? 0.05 : 0;
  const membershipDiscount = round(subtotal * membershipRate);
  const couponEligible = (input.coupon === "WELCOME10" && subtotal >= 500) || (input.coupon === "SAVE100" && subtotal >= 1000);
  const couponDiscount = !couponEligible ? 0 : input.coupon === "WELCOME10" ? Math.min(round(subtotal * 0.1), 200) : 100;
  const deliveryCharge = subtotal >= 1000 ? 0 : 80;
  const grandTotal = round(Math.max(0, total + deliveryCharge - membershipDiscount - couponDiscount));
  const stockAvailable = input.inventory
    ? input.items.every((current) => current.quantity >= 0 && (input.inventory?.[current.name] ?? 0) >= current.quantity)
    : true;
  return {
    subtotal,
    tax,
    total,
    deliveryCharge,
    membershipDiscount,
    couponDiscount,
    grandTotal,
    rewardPoints: Math.floor(Math.max(0, grandTotal) / 100),
    stockAvailable,
  };
};

const independentCategoryChecks = (scenario: RegressionScenario, actual: ShoppingCartTotal): string[] => {
  const checks: string[] = [];
  if (scenario.category === "delivery-threshold" && actual.deliveryCharge !== (actual.subtotal >= 1000 ? 0 : 80)) checks.push("delivery threshold rule failed");
  if (scenario.category === "coupon-eligibility" && scenario.input.coupon === "WELCOME10" && actual.subtotal < 500 && actual.couponDiscount !== 0) checks.push("WELCOME10 must be ineligible below ₹500");
  if (scenario.category === "coupon-maximum" && actual.couponDiscount > 200) checks.push("WELCOME10 must respect its ₹200 maximum");
  if (actual.grandTotal < 0) checks.push("final valid totals must not be negative");
  if (actual.rewardPoints !== Math.floor(Math.max(0, actual.grandTotal) / 100)) checks.push("reward points must follow floor(total / 100)");
  return checks;
};

export function runRegressionBatch(options: {
  batchId: string;
  seed: number;
  cycleId: string;
  batchSize?: number;
  completedScenarioIds?: ReadonlySet<string>;
}): RegressionBatchResult {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const scenarios = generateRegressionScenarios(options.seed, options.cycleId, options.batchSize ?? 1000);
  const failures: RegressionFailure[] = [];
  const inputFingerprints = new Set<string>();
  const categoryCounts: Partial<Record<RegressionCategory, number>> = {};
  let skippedCount = 0;
  let passedCount = 0;
  let repeatedBoundaryCount = 0;
  for (const scenario of scenarios) {
    if (options.completedScenarioIds?.has(scenario.id)) {
      skippedCount += 1;
      continue;
    }
    inputFingerprints.add(scenario.inputFingerprint);
    categoryCounts[scenario.category] = (categoryCounts[scenario.category] ?? 0) + 1;
    if (scenario.intentionalBoundary) repeatedBoundaryCount += 1;
    const actual = calculateShoppingCart(scenario.input);
    const expected = independentExpected(scenario.input);
    const checks = independentCategoryChecks(scenario, actual);
    if (stable(actual) !== stable(expected) || checks.length > 0) {
      failures.push({ scenario, expected, actual, reason: checks.join("; ") || "Independent expected result differed" });
    } else {
      passedCount += 1;
    }
  }
  const endedAt = new Date().toISOString();
  return {
    batchId: options.batchId,
    seed: options.seed,
    startedAt,
    endedAt,
    durationMs: Date.now() - started,
    scenarioCount: scenarios.length,
    executionCount: passedCount + failures.length,
    passedCount,
    failedCount: failures.length,
    skippedCount,
    uniqueInputCount: inputFingerprints.size,
    repeatedBoundaryCount,
    categoryCounts,
    inputFingerprints: [...inputFingerprints],
    scenarioIds: scenarios.map((scenario) => scenario.id),
    failures,
  };
}

export const regressionApiSmoke = (): Record<string, unknown> => ({
  deliveryAtThreshold: calculateDeliveryCharge(1000),
  deliveryBelowThreshold: calculateDeliveryCharge(999.99),
  welcomeEligibleAt500: isCouponEligible(500, "WELCOME10"),
  welcomeMaximum: calculateCouponDiscount(5000, "WELCOME10"),
  silverDiscount: calculateMembershipDiscount(1000, "SILVER"),
  rewardPoints: calculateRewardPoints(250),
  stockAvailable: hasStockAvailability([{ name: "item", unitPrice: 1, quantity: 1 }], { item: 1 }),
  cartTotal: calculateCartTotal({ items: [item(1, 1)], taxRate: 0 }),
});

export type { CouponCode, Inventory, MembershipTier };
