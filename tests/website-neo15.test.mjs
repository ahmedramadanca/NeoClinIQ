import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LIVE_NEO15_PROMOTION,
  matchesNeo15Discount,
  neo15Amount,
  neo15Available,
} from "../supabase/functions/_shared/website-neo15.ts";

const ids = LIVE_NEO15_PROMOTION;
const now = 1_796_270_000;
const coupon = { id: ids.coupon, percent_off: 15, valid: true, livemode: true, max_redemptions: 372 };
const promotion = {
  id: ids.id, code: "NEO15", active: true, livemode: true, expires_at: now + 1,
  max_redemptions: 372, times_redeemed: 371, promotion: { coupon: ids.coupon },
};

test("computes the five CAD plan amounts from the verified subtotal", () => {
  assert.deepEqual([70000, 100000, 130000, 180000, 180000].map(neo15Amount), [59500, 85000, 110500, 153000, 153000]);
  assert.deepEqual([35000, 50000, 65000, 90000, 150000].map(neo15Amount), [null, null, null, null, null]);
});

test("rejects invalid, expired, exhausted, wrong-mode and wrong-coupon offers", () => {
  assert.equal(neo15Available(promotion, coupon, ids, true, now), true);
  for (const override of [
    { code: "INVALID" }, { active: false }, { expires_at: now }, { times_redeemed: 372 },
    { max_redemptions: 373 }, { livemode: false }, { promotion: { coupon: "different" } },
  ]) {
    assert.equal(neo15Available({ ...promotion, ...override }, coupon, ids, true, now), false);
  }
  assert.equal(neo15Available(promotion, { ...coupon, valid: false }, ids, true, now), false);
});

test("verifies the exact promotion, source coupon and discount with no stacking", () => {
  const discount = { amount: 10500, discount: { source: { coupon: ids.coupon }, promotion_code: ids.id } };
  assert.equal(matchesNeo15Discount([discount], ids, 10500), true);
  assert.equal(matchesNeo15Discount([discount, discount], ids, 10500), false);
  assert.equal(matchesNeo15Discount([discount], ids, 10501), false);
  assert.equal(matchesNeo15Discount([{ ...discount, discount: { ...discount.discount, promotion_code: "promo_other" } }], ids, 10500), false);
  assert.equal(matchesNeo15Discount([{ ...discount, discount: { ...discount.discount, source: { coupon: "other" } } }], ids, 10500), false);
});
