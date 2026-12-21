import { describe, expect, it } from "vitest";
import {
  calculateCartTotal,
  calculateCouponDiscount,
  calculateDeliveryCharge,
  calculateMembershipDiscount,
  calculateRewardPoints,
  calculateShoppingCart,
  hasStockAvailability,
  isCouponEligible,
} from "./cart.js";

describe("calculateCartTotal", () => {
  it("calculates subtotal, tax, and total for a cart", () => {
    expect(
      calculateCartTotal({
        items: [
          { name: "widget", unitPrice: 10, quantity: 2 },
          { name: "gadget", unitPrice: 25, quantity: 1 },
        ],
        taxRate: 8,
      }),
    ).toEqual({
      subtotal: 45,
      tax: 3.6,
      total: 48.6,
    });
  });

  it.each([
    [999, 80],
    [1000, 0],
    [1001, 0],
  ])("charges delivery correctly at ₹%i", (subtotal, expected) => {
    expect(calculateDeliveryCharge(subtotal)).toBe(expected);
  });

  it("calculates membership discounts deterministically", () => {
    expect(calculateMembershipDiscount(1000, "NONE")).toBe(0);
    expect(calculateMembershipDiscount(1000, "SILVER")).toBe(50);
    expect(calculateMembershipDiscount(1000, "GOLD")).toBe(100);
  });

  it("enforces coupon boundaries at ₹999 and ₹1000", () => {
    expect(isCouponEligible(999, "SAVE100")).toBe(false);
    expect(isCouponEligible(1000, "SAVE100")).toBe(true);
    expect(calculateCouponDiscount(999, "SAVE100")).toBe(0);
    expect(calculateCouponDiscount(1000, "SAVE100")).toBe(100);
  });

  it("checks requested quantities against inventory", () => {
    const items = [{ name: "widget", unitPrice: 10, quantity: 2 }];
    expect(hasStockAvailability(items, { widget: 2 })).toBe(true);
    expect(hasStockAvailability(items, { widget: 1 })).toBe(false);
  });

  it("awards one point per complete ₹100", () => {
    expect(calculateRewardPoints(99.99)).toBe(0);
    expect(calculateRewardPoints(100)).toBe(1);
    expect(calculateRewardPoints(1001)).toBe(10);
  });

  it("combines cart, delivery, discount, stock, and reward calculations", () => {
    expect(
      calculateShoppingCart({
        items: [{ name: "rice", unitPrice: 600, quantity: 2 }],
        taxRate: 0,
        membership: "GOLD",
        coupon: "SAVE100",
        inventory: { rice: 2 },
      }),
    ).toEqual({
      subtotal: 1200,
      tax: 0,
      total: 1200,
      deliveryCharge: 0,
      membershipDiscount: 120,
      couponDiscount: 100,
      grandTotal: 980,
      rewardPoints: 9,
      stockAvailable: true,
    });
  });
});
