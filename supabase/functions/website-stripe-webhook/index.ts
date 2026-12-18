import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  LIVE_NEO15_PROMOTION,
  matchesNeo15Discount,
  neo15Amount,
} from "../_shared/website-neo15.ts";

// Production must never accept Stripe test events. Only the existing isolated staging project can opt in.
const STRIPE_TEST_MODE = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "") ===
  "https://aflbijopgdiewczhtvzf.supabase.co" && Deno.env.get("WEBSITE_STRIPE_TEST_MODE") === "true";

const neo15 = STRIPE_TEST_MODE
  ? {
    id: Deno.env.get("STRIPE_TEST_NEO15_PROMOTION_ID") ?? "",
    coupon: Deno.env.get("STRIPE_TEST_NEO15_COUPON_ID") ?? "",
  }
  : LIVE_NEO15_PROMOTION;

const stripeKey = Deno.env.get("STRIPE_SECRET_KEY") ?? "";
const webhookSecret = Deno.env.get(STRIPE_TEST_MODE ? "STRIPE_TEST_WEBHOOK_SECRET" : "STRIPE_WEBHOOK_SECRET") ?? "";
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const db = supabaseUrl && serviceKey
  ? createClient(supabaseUrl, serviceKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    })
  : null;

const PRICES: Record<string, { price: string; amount: number }> = {
  "mcq:initial": {
    price: "price_1UbXhAJcwpCPYZ6lurjLxMMo",
    amount: 150000,
  },
  "mcq:extension": {
    price: "price_1UbXipJcwpCPYZ6lYOqJvbe2",
    amount: 75000,
  },
  "osce:initial": {
    price: STRIPE_TEST_MODE ? Deno.env.get("STRIPE_TEST_OSCE_INITIAL_PRICE_ID") ?? "" : "price_1UbXlRJcwpCPYZ6lStJdV7hG",
    amount: 180000,
  },
  "osce:extension": {
    price: STRIPE_TEST_MODE ? Deno.env.get("STRIPE_TEST_OSCE_EXTENSION_PRICE_ID") ?? "" : "price_1UbXmWJcwpCPYZ6lA8OIeyP3",
    amount: 90000,
  },
};

const reply = (s: string, status = 200) =>
  new Response(s, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
    },
  });

type StripeEvent = {
  id: string;
  type: string;
  livemode: boolean;
  created?: number;
  data: {
    object: Record<string, any>;
  };
};

async function verified(body: string, header: string) {
  const parts = header.split(",").map((s) => s.trim());

  const timestamp = parts
    .find((s) => s.startsWith("t="))
    ?.slice(2);

  const signatures = parts
    .filter((s) => s.startsWith("v1="))
    .map((s) => s.slice(3).toLowerCase());

  if (
    !timestamp ||
    !signatures.length ||
    !/^\d+$/.test(timestamp)
  ) {
    return false;
  }

  const t = Number(timestamp);

  if (
    !Number.isSafeInteger(t) ||
    Math.abs(Date.now() / 1000 - t) > 300
  ) {
    return false;
  }

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(webhookSecret),
    {
      name: "HMAC",
      hash: "SHA-256",
    },
    false,
    ["sign"],
  );

  const digest = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(timestamp + "." + body),
    ),
  );

  const expected = Array.from(
    digest,
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");

  return signatures.some((sig) => {
    if (!/^[0-9a-f]{64}$/.test(sig)) return false;

    let difference = 0;

    for (let i = 0; i < 64; i++) {
      difference |=
        expected.charCodeAt(i) ^ sig.charCodeAt(i);
    }

    return difference === 0;
  });
}

async function stripeGet(path: string) {
  const r = await fetch(
    "https://api.stripe.com/v1" + path,
    {
      headers: {
        Authorization: "Bearer " + stripeKey,
      },
      signal: AbortSignal.timeout(10000),
    },
  );

  if (!r.ok) {
    throw Error("Stripe API returned " + r.status);
  }

  return await r.json();
}

async function rpc(
  name: string,
  args: Record<string, unknown>,
) {
  if (!db) throw Error("Supabase unavailable");

  const { data, error } = await db.rpc(name, args);

  if (error) {
    throw Error(name + ": " + error.message);
  }

  return data;
}

const audit = (
  e: StripeEvent,
  status: string,
  details: Record<string, unknown> = {},
) =>
  rpc("record_website_stripe_event", {
    p_event_id: e.id,
    p_event_type: e.type,
    p_object_id: e.data?.object?.id ?? null,
    p_status: status,
    p_details: details,
  });

async function reconcile(
  key: string,
  type: string,
  reason: string,
  e: StripeEvent,
  details: Record<string, unknown> = {},
  ids: {
    sessionId?: string;
    intentId?: string;
    userId?: string;
  } = {},
) {
  return rpc("record_website_reconciliation", {
    p_case_key: key,
    p_case_type: type,
    p_reason: reason,
    p_session_id: ids.sessionId ?? null,
    p_payment_intent_id: ids.intentId ?? null,
    p_user_id: ids.userId ?? null,
    p_stripe_event_id: e.id,
    p_details: details,
  });
}

async function handleCheckout(e: StripeEvent) {
  const id = e.data?.object?.id;

  if (
    typeof id !== "string" ||
    !id.startsWith("cs_")
  ) {
    throw Error("Invalid session");
  }

  const sessionPath = "/checkout/sessions/" + encodeURIComponent(id);
  const s = await stripeGet(sessionPath);

  if (
    s.id !== id ||
    s.livemode !== e.livemode ||
    s.mode !== "payment" ||
    s.status !== "complete" ||
    s.payment_status !== "paid"
  ) {
    await audit(e, "ignored", {
      reason: "Session not paid",
    });
    return;
  }

  const m = s.metadata ?? {};
  const userId = m.user_id;
  const program = m.program;
  const purchaseType = m.purchase_type;
  const intentId = s.payment_intent;

  const tier = m.mcq_tier;
  const enrollmentPaymentId=m.mcq_enrollment_payment_id;
  const paidEventSeconds=e.created;
  if (tier !== undefined && (program !== "mcq" || !["initial","extension"].includes(purchaseType) ||
    !["simulator","ultra","ultimate"].includes(tier) || s.client_reference_id !== userId ||
    (purchaseType==="initial" && enrollmentPaymentId!==undefined) ||
    (purchaseType==="extension" && (typeof enrollmentPaymentId!=="string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(enrollmentPaymentId) ||
      typeof paidEventSeconds!=="number" || !Number.isSafeInteger(paidEventSeconds) ||
      !Number.isSafeInteger(s.created) || paidEventSeconds<s.created ||
      paidEventSeconds>Math.floor(Date.now()/1000)+60)))) {
    throw Error("Invalid MCQ tier checkout metadata");
  }
  // Never fulfill a staging test event through a legacy live price.
  if (STRIPE_TEST_MODE && tier === undefined && program === "mcq") {
    await audit(e,"ignored",{reason:"Not a tier test checkout"});
    return;
  }
  const registry = tier === undefined ? null
    : await rpc("website_mcq_tier_price", {
        p_tier:tier, p_purchase_type:purchaseType, p_price_id:m.price_id, p_livemode:e.livemode, p_for_checkout:false,
      });
  const expected = tier === undefined ? PRICES[program + ":" + purchaseType]
    : registry ? {price:registry.price_id, amount:registry.amount_cents, product:registry.product_id} : undefined;

  if (
    !expected ||
    m.platform !== "website" ||
    typeof userId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      userId,
    ) ||
    typeof intentId !== "string" ||
    !intentId.startsWith("pi_")
  ) {
    throw Error("Invalid checkout metadata");
  }

  const items = await stripeGet(
    "/checkout/sessions/" +
      encodeURIComponent(id) +
      "/line_items?limit=10",
  );

  const line = items.data?.[0];

  const reservationId = m.neo15_reservation_id;
  const chargedAmount = reservationId === undefined ? expected.amount : neo15Amount(expected.amount);
  const discountAmount = chargedAmount === null ? 0 : expected.amount - chargedAmount;
  const discountDetails = reservationId === undefined ? undefined
    : (await stripeGet(sessionPath + "?expand[]=total_details.breakdown")).total_details?.breakdown?.discounts;
  const correctDiscount = reservationId === undefined
    ? (s.total_details?.amount_discount ?? 0) === 0
    : purchaseType === "initial" && (tier !== undefined || program === "osce") &&
      typeof reservationId === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(reservationId) &&
      s.client_reference_id === userId && Boolean(neo15.id && neo15.coupon) &&
      chargedAmount !== null && matchesNeo15Discount(discountDetails, neo15, discountAmount) &&
      s.total_details?.amount_discount === discountAmount && line?.amount_discount === discountAmount &&
      line?.amount_subtotal === expected.amount;
  const correct =
    items.has_more === false &&
    items.data?.length === 1 &&
    line?.price?.id === expected.price &&
    line?.quantity === 1 &&
    line?.amount_total === chargedAmount &&
    s.currency?.toLowerCase() === "cad" &&
    s.amount_subtotal === expected.amount &&
    s.amount_total === chargedAmount &&
    correctDiscount &&
    (s.total_details?.amount_tax ?? 0) === 0 &&
    (!m.price_id || m.price_id === expected.price) &&
    (tier === undefined || (
      line?.price?.product === registry.product_id &&
      line?.price?.livemode === e.livemode &&
      line?.price?.type === "one_time" && line?.price?.recurring === null &&
      line?.price?.currency === "cad" && line?.price?.unit_amount === expected.amount
    ));

  if (!correct || chargedAmount === null) {
    await reconcile(
      "payment-mismatch:" + id,
      "payment_mismatch",
      "Checkout amount or price mismatch",
      e,
      {
        expected_price: expected.price,
        expected_amount: expected.amount,
        actual_amount: s.amount_total,
      },
      {
        sessionId: id,
        intentId,
        userId,
      },
    );

    await audit(e, "needs_review", {
      reason: "Price or amount mismatch",
    });

    return;
  }

  const payment = {
    p_user_id: userId,
    p_program: program,
    p_purchase_type: purchaseType,
    p_session_id: id,
    p_payment_intent_id: intentId,
    p_price_id: expected.price,
    p_amount_cents: chargedAmount,
    p_currency: "cad",
  };

  if (tier !== undefined || reservationId !== undefined) {
    // Confirm current payment and charge status. Checkout can remain paid after a refund.
    const intent = await stripeGet("/payment_intents/" + encodeURIComponent(intentId) + "?expand[]=latest_charge");
    const charge = intent.latest_charge;
    const wanted = intent.id === intentId && intent.livemode === e.livemode && intent.status === "succeeded" &&
      intent.amount_received === chargedAmount && intent.currency === "cad" &&
      intent.metadata?.platform === "website" && intent.metadata?.user_id === userId &&
      intent.metadata?.mcq_tier === tier && intent.metadata?.price_id === expected.price &&
      intent.metadata?.purchase_type === purchaseType &&
      intent.metadata?.mcq_enrollment_payment_id === enrollmentPaymentId &&
      intent.metadata?.neo15_reservation_id === reservationId &&
      (reservationId === undefined || intent.metadata?.program === program) &&
      charge?.payment_intent === intentId && charge?.paid === true && charge?.captured === true &&
      charge?.amount_refunded === 0 && charge?.disputed === false &&
      (reservationId === undefined || (charge.amount === chargedAmount && charge.currency === "cad"));
    if (!wanted) {
      const reason = "Payment state or intent metadata mismatch";
      await reconcile("payment-state:" + id, "manual_review", reason, e, {tier}, {sessionId:id,intentId,userId});
      await audit(e, "needs_review", {reason, tier});
      return;
    }
  }

  if (reservationId !== undefined) {
    const captured = await rpc("capture_website_neo15", {
      p_user_id: userId, p_reservation_id: reservationId, p_session_id: id,
      p_price_id: expected.price, p_amount_cents: chargedAmount,
    });
    if (captured !== true) {
      const reason = "NEO15 reservation does not match this paid session";
      await reconcile("promotion:" + id, "manual_review", reason, e, {tier}, {sessionId:id,intentId,userId});
      await audit(e, "needs_review", {reason, tier});
      return;
    }
  }

  if (tier !== undefined) {
    const settlement = await rpc("fulfill_website_mcq_tier_payment", {
      p_user_id:userId, p_tier:tier, p_purchase_type:purchaseType, p_session_id:id, p_payment_intent_id:intentId,
      p_price_id:expected.price, p_amount_cents:chargedAmount, p_currency:"cad", p_livemode:e.livemode,
      p_enrollment_payment_id:enrollmentPaymentId??null,
      p_paid_at:purchaseType==="extension" ? new Date(paidEventSeconds! * 1000).toISOString() : null,
    });
    if (settlement?.status === "needs_review") {
      await reconcile("fulfillment:" + id, "fulfillment_failed", settlement.reason, e,
        {program, purchase_type:purchaseType, tier}, {sessionId:id, intentId, userId});
      await audit(e,"needs_review",{reason:settlement.reason,tier});
      return;
    }
    if (!["fulfilled","already_fulfilled"].includes(settlement?.status)) {
      throw Error("Unexpected MCQ tier fulfillment result");
    }
    await audit(e,"processed",{session_id:id,program,purchase_type:purchaseType,tier});
    // Never send real purchase notifications from an isolated test run.
    if (!STRIPE_TEST_MODE && settlement.status === "fulfilled") {
      try { await rpc("invoke_neocliniq_email_dispatch", {}); }
      catch { console.error("Tier email dispatch unavailable; scheduled retry remains active"); }
    }
    return;
  }

  if (program === "mcq") {
    // Retired MCQ prices remain recognizable only for genuinely pre-cutover sessions and history.
    // The live Stripe session (not incoming browser data) supplies identity and creation time.
    const created = Number.isSafeInteger(s.created) && s.created > 0 &&
      s.created <= Math.floor(Date.now()/1000)+60 ? new Date(s.created * 1000).toISOString() : null;
    const status = await rpc("website_legacy_mcq_checkout_status", {
      p_session_id:id, p_created_at:created,
    });
    if (status === "settled") {
      await audit(e,"processed",{session_id:id,program,purchase_type:purchaseType,reason:"Previously fulfilled"});
      return;
    }
    if (status !== "pre_cutover" || s.client_reference_id !== userId) {
      const reason = "Retired MCQ offer: checkout is not a verified pre-cutover session";
      await reconcile("retired-mcq:" + id,"manual_review",reason,e,{program,purchase_type:purchaseType},{sessionId:id,intentId,userId});
      await audit(e,"needs_review",{reason});
      return;
    }
    const intent = await stripeGet("/payment_intents/" + encodeURIComponent(intentId) + "?expand[]=latest_charge");
    const charge = intent.latest_charge;
    if (intent.id !== intentId || intent.livemode !== e.livemode || intent.status !== "succeeded" ||
        intent.amount_received !== expected.amount || intent.currency !== "cad" ||
        charge?.payment_intent !== intentId || charge?.paid !== true || charge?.captured !== true ||
        charge?.amount_refunded !== 0 || charge?.disputed !== false) {
      const reason = "Pre-cutover MCQ payment requires review of current Stripe charge status";
      await reconcile("payment-state:" + id,"manual_review",reason,e,{program,purchase_type:purchaseType},{sessionId:id,intentId,userId});
      await audit(e,"needs_review",{reason});
      return;
    }
  }

  // Preserve existing OSCE and verified in-flight legacy MCQ settlement and receipts.
  await rpc("record_verified_website_payment", payment);

  try {
    await rpc("fulfill_website_payment", payment);
  } catch (err) {
    const reason = String(err);

    await reconcile(
      "fulfillment:" + id,
      "fulfillment_failed",
      reason,
      e,
      {
        program,
        purchase_type: purchaseType,
      },
      {
        sessionId: id,
        intentId,
        userId,
      },
    );

    const { error } = await db!
      .from("website_payment_intake")
      .update({
        processing_status: "needs_review",
      })
      .eq("stripe_checkout_session_id", id);

    if (error) throw error;

    await audit(e, "needs_review", {
      reason,
    });

    return;
  }

  const { error } = await db!
    .from("website_payment_intake")
    .update({
      processing_status: "fulfilled",
    })
    .eq("stripe_checkout_session_id", id);

  if (error) throw error;

  await audit(e, "processed", {
    session_id: id,
    program,
    purchase_type: purchaseType,
  });

  // Trigger purchase and owner confirmations immediately after verified fulfillment.
  // The scheduled dispatcher remains the retry/fallback mechanism.
  if (STRIPE_TEST_MODE) return;
  try {
    await rpc("invoke_neocliniq_email_dispatch", {});
  } catch (dispatchError) {
    console.error("Immediate email dispatch unavailable; scheduled retry remains active", String(dispatchError));
  }
}

async function handleFinancial(e: StripeEvent) {
  const obj = e.data?.object ?? {};

  const intentId =
    typeof obj.payment_intent === "string"
      ? obj.payment_intent
      : null;

  if (!intentId) {
    await audit(e, "needs_review", {
      reason: "Missing payment intent",
    });
    return;
  }

  const { data: payment, error } = await db!
    .from("website_payment_intake")
    .select("user_id,stripe_checkout_session_id")
    .eq("stripe_payment_intent_id", intentId)
    .limit(1)
    .maybeSingle();

  if (error) throw error;

  let matched = payment;
  if (!matched) {
    // Stripe can deliver a refund/dispute before the Checkout completion event.
    // Use server-bound PaymentIntent metadata for tier orders only; never grant access here.
    const intent = await stripeGet("/payment_intents/" + encodeURIComponent(intentId));
    const m = intent.metadata ?? {};
    const tier = m.mcq_tier;
    if (intent.id===intentId && intent.livemode===e.livemode && m.platform==="website" &&
      typeof m.user_id==="string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(m.user_id) &&
      ["simulator","ultra","ultimate"].includes(tier) && ["initial","extension"].includes(m.purchase_type)) {
      const config = await rpc("website_mcq_tier_price", {
        p_tier:tier,p_purchase_type:m.purchase_type,p_price_id:m.price_id,p_livemode:e.livemode,p_for_checkout:false,
      });
      if (config && intent.amount===config.amount_cents && intent.currency==="cad") {
        matched={user_id:m.user_id,stripe_checkout_session_id:null};
      }
    }
    if (!matched) {
      await audit(e, "ignored", {reason:"Not a recorded website payment"});
      return;
    }
  }

  const type =
    e.type === "charge.refunded"
      ? "refund_succeeded"
      : e.type === "charge.dispute.created"
        ? "dispute_opened"
        : "dispute_closed";

  await reconcile(
    e.type + ":" + e.id,
    type,
    "Financial event requires manual entitlement review",
    e,
    {
      stripe_object_id: obj.id,
      dispute_status: obj.status ?? null,
      amount_refunded: obj.amount_refunded ?? null,
      amount: obj.amount ?? null,
      currency: obj.currency ?? null,
    },
    {
      sessionId: matched.stripe_checkout_session_id ?? undefined,
      intentId,
      userId: matched.user_id,
    },
  );

  // Refunds and disputes require policy-aware review.
  // Access is not automatically revoked.
  await audit(e, "needs_review", {
    case_type: type,
    payment_intent_id: intentId,
  });
}

Deno.serve(async (request) => {
  if (request.method !== "POST") {
    return reply("Method not allowed", 405);
  }

  if (!stripeKey || !webhookSecret || !db) {
    return reply("Server configuration error", 500);
  }

  const signature = request.headers.get(
    "stripe-signature",
  );

  if (!signature) {
    return reply("Missing Stripe signature", 400);
  }

  const raw = await request.text();

  if (!(await verified(raw, signature))) {
    return reply("Invalid Stripe signature", 400);
  }

  let event: StripeEvent | undefined;

  try {
    event = JSON.parse(raw);

    if (
      !event ||
      typeof event.id !== "string" ||
      typeof event.type !== "string" ||
      event.livemode !== !STRIPE_TEST_MODE
    ) {
      return reply("Invalid live Stripe event", 400);
    }

    // Installment sessions are fulfilled by website-installment-webhook (separate endpoint).
    if ((event as any).data?.object?.metadata?.neo_installment_plan_id) {
      return reply("Installment event handled separately", 200);
    }

    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        await handleCheckout(event);
        break;

      case "charge.refunded":
      case "charge.dispute.created":
      case "charge.dispute.closed":
        await handleFinancial(event);
        break;

      default:
        await audit(event, "ignored", {
          reason: "Unsupported event",
        });
    }

    return reply("Event processed", 200);
  } catch (error) {
    console.error("Webhook failure", {
      event_id: event?.id ?? null,
      event_type: event?.type ?? null,
      error: String(error),
    });

    return reply(
      "Processing failed; retry required",
      500,
    );
  }
});
