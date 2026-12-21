export type CartItem = {
  name: string;
  unitPrice: number;
  quantity: number;
};

export type CartInput = {
  items: CartItem[];
  taxRate: number;
};

export type CartTotal = {
  subtotal: number;
  tax: number;
  total: number;
};

export type MembershipTier = "NONE" | "SILVER" | "GOLD";
export type CouponCode = "WELCOME10" | "SAVE100";
export type Inventory = Record<string, number>;

export type ShoppingCartInput = CartInput & {
  membership?: MembershipTier;
  coupon?: CouponCode;
  inventory?: Inventory;
};

export type ShoppingCartTotal = CartTotal & {
  deliveryCharge: number;
  membershipDiscount: number;
  couponDiscount: number;
  grandTotal: number;
  rewardPoints: number;
  stockAvailable: boolean;
};

const FREE_DELIVERY_THRESHOLD = 1000;
const STANDARD_DELIVERY_CHARGE = 80;
const roundToCents = (amount: number): number => Math.round(amount * 100) / 100;

export function calculateCartTotal(input: CartInput): CartTotal {
  const subtotal = roundToCents(
    input.items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0),
  );
  const tax = roundToCents((subtotal * input.taxRate) / 100);

  return {
    subtotal,
    tax,
    total: roundToCents(subtotal + tax),
  };
}

export function calculateDeliveryCharge(subtotal: number): number {
  return subtotal >= FREE_DELIVERY_THRESHOLD ? 0 : STANDARD_DELIVERY_CHARGE;
}

export function calculateMembershipDiscount(
  subtotal: number,
  membership: MembershipTier = "NONE",
): number {
  const rate = membership === "GOLD" ? 0.1 : membership === "SILVER" ? 0.05 : 0;
  return roundToCents(subtotal * rate);
}

export function isCouponEligible(
  subtotal: number,
  coupon?: CouponCode,
): boolean {
  if (coupon === "WELCOME10") return subtotal >= 500;
  if (coupon === "SAVE100") return subtotal >= 1000;
  return false;
}

export function calculateCouponDiscount(
  subtotal: number,
  coupon?: CouponCode,
): number {
  if (!isCouponEligible(subtotal, coupon)) return 0;
  if (coupon === "WELCOME10") return Math.min(roundToCents(subtotal * 0.1), 200);
  return 100;
}

export function hasStockAvailability(
  items: CartItem[],
  inventory: Inventory,
): boolean {
  return items.every(
    (item) => item.quantity >= 0 && (inventory[item.name] ?? 0) >= item.quantity,
  );
}

export function calculateRewardPoints(total: number): number {
  return Math.floor(Math.max(0, total) / 100);
}

export function calculateShoppingCart(input: ShoppingCartInput): ShoppingCartTotal {
  const cart = calculateCartTotal(input);
  const membershipDiscount = calculateMembershipDiscount(
    cart.subtotal,
    input.membership,
  );
  const couponDiscount = calculateCouponDiscount(cart.subtotal, input.coupon);
  const deliveryCharge = calculateDeliveryCharge(cart.subtotal);
  const grandTotal = roundToCents(
    Math.max(0, cart.total + deliveryCharge - membershipDiscount - couponDiscount),
  );

  return {
    ...cart,
    deliveryCharge,
    membershipDiscount,
    couponDiscount,
    grandTotal,
    rewardPoints: calculateRewardPoints(grandTotal),
    stockAvailable: input.inventory
      ? hasStockAvailability(input.items, input.inventory)
      : true,
  };
}
