export const NEO15 = "NEO15";
export const LIVE_NEO15_PROMOTION = {
  id: "promo_1UiQNPJcwpCPYZ6l5AuHDc5a",
  coupon: "da704ae3",
};
export const NEO15_MAX_REDEMPTIONS = 372;
export const CHECKOUT_HOLD_SECONDS = 35 * 60;

const eligibleSubtotals = new Set([70000, 100000, 130000, 180000]);

export function neo15Amount(subtotal: number) {
  return eligibleSubtotals.has(subtotal) ? subtotal * 85 / 100 : null;
}

export function stripeObjectId(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "id" in value && typeof value.id === "string") {
    return value.id;
  }
}

type Coupon = {
  id?: string;
  percent_off?: number;
  valid?: boolean;
  livemode?: boolean;
  max_redemptions?: number;
};
type Promotion = {
  id?: string;
  code?: string;
  active?: boolean;
  livemode?: boolean;
  times_redeemed?: number;
  max_redemptions?: number;
  expires_at?: number | null;
  promotion?: { coupon?: unknown };
  coupon?: unknown;
};

export function neo15Available(
  promotion: Promotion,
  coupon: Coupon,
  expected: typeof LIVE_NEO15_PROMOTION,
  livemode: boolean,
  nowSeconds: number,
) {
  return promotion.id === expected.id && promotion.code?.toUpperCase() === NEO15 &&
    promotion.active === true && promotion.livemode === livemode &&
    Number.isSafeInteger(promotion.expires_at) && promotion.expires_at! > nowSeconds &&
    promotion.max_redemptions === NEO15_MAX_REDEMPTIONS &&
    Number.isSafeInteger(promotion.times_redeemed) && promotion.times_redeemed! < NEO15_MAX_REDEMPTIONS &&
    stripeObjectId(promotion.promotion?.coupon ?? promotion.coupon) === expected.coupon &&
    coupon.id === expected.coupon && coupon.percent_off === 15 && coupon.valid === true &&
    coupon.livemode === livemode && coupon.max_redemptions === NEO15_MAX_REDEMPTIONS;
}

type DiscountBreakdown = {
  amount?: number;
  discount?: { promotion_code?: unknown; coupon?: unknown; source?: { coupon?: unknown } };
};

export function matchesNeo15Discount(
  discounts: DiscountBreakdown[] | undefined,
  expected: typeof LIVE_NEO15_PROMOTION,
  discountAmount: number,
) {
  if (discounts?.length !== 1) return false;
  const { amount, discount } = discounts[0];
  return amount === discountAmount &&
    stripeObjectId(discount?.promotion_code) === expected.id &&
    stripeObjectId(discount?.source?.coupon ?? discount?.coupon) === expected.coupon;
}
