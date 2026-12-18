import { createClient } from "npm:@supabase/supabase-js@2";
import {
  CHECKOUT_HOLD_SECONDS,
  LIVE_NEO15_PROMOTION,
  NEO15,
  neo15Amount,
  neo15Available,
} from "./website-neo15.ts";
import { websiteCommerceAnalytics } from "./website-ga4.ts";

// Production must never accept Stripe test events. Only the existing isolated staging project can opt in.
const STRIPE_TEST_MODE = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "") ===
  "https://aflbijopgdiewczhtvzf.supabase.co" && Deno.env.get("WEBSITE_STRIPE_TEST_MODE") === "true";

const SITE = "https://neocliniq.maplecanadaramadan.ca";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const STRIPE_KEY = Deno.env.get("STRIPE_SECRET_KEY")!;
const neo15 = STRIPE_TEST_MODE
  ? {
    id: Deno.env.get("STRIPE_TEST_NEO15_PROMOTION_ID") ?? "",
    coupon: Deno.env.get("STRIPE_TEST_NEO15_COUPON_ID") ?? "",
  }
  : LIVE_NEO15_PROMOTION;

async function stripeGet(path: string) {
  const response = await fetch("https://api.stripe.com/v1" + path, {
    headers: { Authorization: "Bearer " + STRIPE_KEY },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw Error("Stripe lookup failed: " + response.status);
  return await response.json();
}

function validCheckoutUrl(url: unknown): url is string {
  return typeof url === "string" && url.startsWith("https://checkout.stripe.com/");
}

type Program = "mcq" | "osce";
type PurchaseType = "initial" | "extension";

const oscePriceNames: Record<PurchaseType, string> = {
  initial: "STRIPE_PRICE_OSCE_INITIAL",
  extension: "STRIPE_PRICE_OSCE_EXTENSION",
};

const cors = {
  "Access-Control-Allow-Origin": SITE,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
  "Vary": "Origin",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }

  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  const origin = req.headers.get("Origin");
  if (origin && origin !== SITE) return json({ error: "Origin not allowed" }, 403);

  try {
    if (!STRIPE_KEY || !SERVICE_KEY || !SUPABASE_ANON_KEY) {
      return json({ error: "Server configuration incomplete" }, 503);
    }

    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return json({ error: "Sign in required" }, 401);
    }

    const token = authHeader.slice(7);

    const authClient = createClient(
      SUPABASE_URL,
      SUPABASE_ANON_KEY,
      { auth: { persistSession: false } }
    );

    const { data: userData, error: userError } =
      await authClient.auth.getUser(token);

    const user = userData.user;
    if (userError || !user) {
      return json({ error: "Invalid login session" }, 401);
    }

    const body = await req.json().catch(() => null);
    const program = body?.program as Program;
    const purchaseType = body?.purchaseType as PurchaseType;
    const tier = body?.tier;
    if (tier !== undefined &&
      (program !== "mcq" || !["initial","extension"].includes(purchaseType) || !["simulator","executive","ultra","ultimate"].includes(tier))) {
      return json({ error: "Invalid MCQ plan" }, 400);
    }

    if (
      !["mcq", "osce"].includes(program) ||
      !["initial", "extension"].includes(purchaseType)
    ) {
      return json({ error: "Invalid purchase option" }, 400);
    }

    const promotion = body?.promotionCode;
    if (promotion !== undefined && (typeof promotion !== "string" ||
        promotion.trim().toUpperCase() !== NEO15 || purchaseType !== "initial")) {
      return json({ error: "Enter a valid promotional code for an initial website enrolment." }, 400);
    }

    if (promotion !== undefined && user.is_anonymous) {
      return json({ error: "Sign in to a NeoClinIQ account to use NEO15." }, 401);
    }

    // Bundle cutover: the two legacy website MCQ offers cannot create a new Stripe session.
    if (program === "mcq" && tier === undefined) {
      return json({ error: "This MCQ offer has been retired. Choose a current MCQ package." }, 409);
    }

    const admin = createClient(SUPABASE_URL, SERVICE_KEY, {
      auth: { persistSession: false },
    });

    // Website entitlements ONLY. Never query mobile entitlements.
    const { data: entitlement, error: entitlementError } =
      await admin
        .from("program_entitlements")
        .select("active, expires_at, extension_used, mcq_tier")
        .eq("user_id", user.id)
        .eq("program", program)
        .maybeSingle();

    if (entitlementError) {
      console.error("Entitlement lookup failed");
      return json({ error: "Unable to verify eligibility" }, 503);
    }

    const expiry = entitlement?.expires_at
      ? Date.parse(entitlement.expires_at)
      : NaN;

    const hasValidExpiry = Number.isFinite(expiry);
    const isCurrent =
      entitlement?.active === true &&
      (entitlement.expires_at === null || (hasValidExpiry && expiry > Date.now()));

    let enrollmentPaymentId: string | null = null;
    if (purchaseType === "initial") {
      // Prevent buying an initial plan over an existing one.
      let mcqBlocked=false;
      if(program==="mcq" && tier!==undefined){
        const {data,error}=await admin.rpc("website_mcq_initial_checkout_blocked",{p_user_id:user.id});
        if(error||typeof data!=="boolean")return json({error:"Unable to verify active MCQ access"},503);
        mcqBlocked=data;
      }
      if (isCurrent || mcqBlocked) {
        return json({
          error: "You already have active website access",
        }, 409);
      }

      // A new full-price enrollment is allowed after the previous access expires.
      // The one-extension limit resets only after a verified new enrollment.
    } else if (tier !== undefined) {
      const {data: cycle, error: cycleError}=await admin.rpc("website_mcq_tier_extension_cycle",{
        p_user_id:user.id, p_tier:tier,
      });
      if (cycleError) return json({error:"Unable to verify extension eligibility"},503);
      if (typeof cycle!=="string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cycle)) {
        return json({error:"Not eligible for a discounted extension on this MCQ plan"},409);
      }
      enrollmentPaymentId=cycle;
    } else {
      // Preserve the existing OSCE extension policy.
      const withinGrace = entitlement?.active === true &&
        hasValidExpiry &&
        Date.now() <= expiry + 42 * 24 * 60 * 60 * 1000;
      if (
        !(isCurrent || withinGrace) ||
        entitlement?.extension_used === true
      ) {
        return json({
          error: "Not eligible for a discounted extension",
        }, 409);
      }
    }

    let priceId = program === "osce" ? Deno.env.get(STRIPE_TEST_MODE ? "STRIPE_TEST_OSCE_" + purchaseType.toUpperCase() + "_PRICE_ID" : oscePriceNames[purchaseType]) : undefined;
    let baseAmount = 180000;
    if (tier !== undefined) {
      const {data: plan, error: planError} = await admin.rpc("website_mcq_tier_price", {
        p_tier: tier, p_purchase_type:purchaseType, p_price_id: null, p_livemode: !STRIPE_TEST_MODE, p_for_checkout: true,
      });
      if (planError || !plan || typeof plan.price_id !== "string") {
        return json({error:"This MCQ plan is not yet available for purchase"},503);
      }
      const mcqPriceId: string = plan.price_id;
      priceId = mcqPriceId;
      baseAmount = plan.amount_cents;
      const lookup = await fetch("https://api.stripe.com/v1/prices/" + encodeURIComponent(mcqPriceId), {
        headers: {Authorization: "Bearer " + STRIPE_KEY},
        signal: AbortSignal.timeout(10000),
      });
      const authoritative = await lookup.json().catch(() => null);
      if (!lookup.ok || authoritative?.id !== priceId || authoritative?.product !== plan.product_id ||
        authoritative?.active !== true || authoritative?.type !== "one_time" ||
        authoritative?.recurring !== null || authoritative?.livemode !== !STRIPE_TEST_MODE ||
        authoritative?.currency !== "cad" || authoritative?.unit_amount !== plan.amount_cents) {
        console.error("Dedicated MCQ Stripe price verification failed");
        return json({error:"This MCQ plan is not yet available for purchase"},503);
      }
    }

    if (!priceId?.startsWith("price_")) {
      return json({ error: "Stripe price not configured" }, 503);
    }

    let reservationId: string | undefined;
    const expiresAt = Math.floor(Date.now() / 1000) + CHECKOUT_HOLD_SECONDS;
    if (promotion !== undefined) {
      if (!neo15.id || !neo15.coupon || neo15Amount(baseAmount) === null) {
        return json({ error: "NEO15 is unavailable for this plan." }, 503);
      }
      const [stripePromotion, coupon] = await Promise.all([
        stripeGet("/promotion_codes/" + encodeURIComponent(neo15.id)),
        stripeGet("/coupons/" + encodeURIComponent(neo15.coupon)),
      ]);
      if (!neo15Available(stripePromotion, coupon, neo15, !STRIPE_TEST_MODE, Math.floor(Date.now() / 1000))) {
        return json({ error: "NEO15 is no longer available." }, 409);
      }

      const reserve = () => admin.rpc("reserve_website_neo15", {
        p_user_id: user.id,
        p_price_id: priceId,
        p_expires_at: new Date(expiresAt * 1000).toISOString(),
      });
      let reservation = await reserve();
      if (reservation.error) return json({ error: "Unable to verify NEO15 eligibility." }, 503);
      if (reservation.data?.status === "pending" && reservation.data.session_id) {
        const previous = await stripeGet("/checkout/sessions/" + encodeURIComponent(reservation.data.session_id));
        if (previous.id !== reservation.data.session_id || previous.livemode !== !STRIPE_TEST_MODE ||
            previous.client_reference_id !== user.id ||
            previous.metadata?.neo15_reservation_id !== reservation.data.reservation_id) {
          return json({ error: "Unable to verify the previous NEO15 checkout." }, 503);
        }
        if (previous.status === "open" && previous.payment_status === "unpaid" &&
            previous.metadata?.price_id === priceId && validCheckoutUrl(previous.url)) {
          const expectedAmount = neo15Amount(baseAmount);
          const analytics = websiteCommerceAnalytics({
            sessionId: previous.id,
            program,
            purchaseType,
            tier,
            amountCents: previous.amount_total,
            currency: previous.currency,
            coupon: NEO15,
          }, false);
          if (!analytics || expectedAmount === null || previous.amount_subtotal !== baseAmount ||
              previous.amount_total !== expectedAmount ||
              previous.total_details?.amount_discount !== baseAmount - expectedAmount ||
              previous.metadata?.program !== program ||
              previous.metadata?.purchase_type !== purchaseType ||
              (tier !== undefined && previous.metadata?.mcq_tier !== tier)) {
            return json({ error: "Unable to verify the previous NEO15 checkout." }, 503);
          }
          return json({ url: previous.url, sessionId: previous.id, analytics });
        }
        if (previous.status === "expired" && previous.payment_status === "unpaid") {
          const { error } = await admin.rpc("release_website_neo15", {
            p_user_id: user.id,
            p_reservation_id: reservation.data.reservation_id,
            p_session_id: previous.id,
          });
          if (error) return json({ error: "Unable to verify NEO15 eligibility." }, 503);
          reservation = await reserve();
        }
      }
      if (reservation.error) return json({ error: "Unable to verify NEO15 eligibility." }, 503);
      if (reservation.data?.status === "redeemed") {
        return json({ error: "This account has already redeemed NEO15." }, 409);
      }
      if (reservation.data?.status !== "reserved") {
        return json({ error: "An existing NEO15 checkout is in progress for this account." }, 409);
      }
      reservationId = reservation.data.reservation_id;
    }

    const form = new URLSearchParams();
    form.set("mode", "payment");
    form.set("line_items[0][price]", priceId);
    form.set("line_items[0][quantity]", "1");
    form.set("client_reference_id", user.id);
    form.set("metadata[user_id]", user.id);
    form.set("metadata[program]", program);
    form.set("metadata[purchase_type]", purchaseType);
    form.set("metadata[platform]", "website");
    form.set("metadata[price_id]", priceId);
    if (reservationId) {
      form.set("discounts[0][promotion_code]", neo15.id);
      form.set("expires_at", String(expiresAt));
      form.set("metadata[neo15_reservation_id]", reservationId);
      form.set("payment_intent_data[metadata][neo15_reservation_id]", reservationId);
      form.set("payment_intent_data[metadata][program]", program);
      form.set("payment_intent_data[metadata][platform]", "website");
      form.set("payment_intent_data[metadata][user_id]", user.id);
      form.set("payment_intent_data[metadata][price_id]", priceId);
      form.set("payment_intent_data[metadata][purchase_type]", purchaseType);
    }
    if (tier !== undefined) {
      form.set("metadata[mcq_tier]", tier);
      form.set("payment_intent_data[metadata][purchase_type]", purchaseType);
      if (enrollmentPaymentId) {
        form.set("metadata[mcq_enrollment_payment_id]",enrollmentPaymentId);
        form.set("payment_intent_data[metadata][mcq_enrollment_payment_id]",enrollmentPaymentId);
      }
      form.set("payment_intent_data[metadata][platform]", "website");
      form.set("payment_intent_data[metadata][user_id]", user.id);
      form.set("payment_intent_data[metadata][mcq_tier]", tier);
      form.set("payment_intent_data[metadata][price_id]", priceId);
    }
    form.set("success_url",
      `${SITE}/${STRIPE_TEST_MODE ? "staging-login.html" : "learning.html"}?checkout=success&session_id={CHECKOUT_SESSION_ID}`
    );
    form.set("cancel_url",
      `${SITE}/${STRIPE_TEST_MODE ? "staging-login.html" : "learning.html"}?checkout=cancelled`
    );

    if (user.email) {
      form.set("customer_email", user.email);
    }

    // Card payments simplify fulfilment because they do not
    // require handling delayed bank-transfer settlement.
    form.set("payment_method_types[0]", "card");

    if (purchaseType === "initial") {
      const guard = await admin.rpc("website_guard_full_checkout", {
        p_user: user.id, p_program: program, p_promotional: Boolean(reservationId),
      });
      if (guard.error || guard.data !== true) {
        if (reservationId) {
          await admin.rpc("release_website_neo15", {
            p_user_id: user.id, p_reservation_id: reservationId, p_session_id: null,
          });
        }
        if (guard.error) return json({ error: "Unable to verify payment status." }, 503);
        return json({ error: "An installment plan or checkout already exists. Review your payment status before paying again." }, 409);
      }
    }

    const stripeResponse = await fetch(
      "https://api.stripe.com/v1/checkout/sessions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${STRIPE_KEY}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "Idempotency-Key": reservationId ?? crypto.randomUUID(),
        },
        body: form,
        signal: AbortSignal.timeout(10000),
      }
    );

    const checkout = await stripeResponse.json();
    if (stripeResponse.ok &&
      checkout.livemode !== !STRIPE_TEST_MODE) {
      return json({error:"Invalid checkout response"},502);
    }

    if (!stripeResponse.ok) {
      if (reservationId && stripeResponse.status === 400 && checkout?.error?.type === "invalid_request_error") {
        await admin.rpc("release_website_neo15", {
          p_user_id: user.id,
          p_reservation_id: reservationId,
          p_session_id: null,
        });
        return json({ error: "Stripe could not apply NEO15. Check the code or continue at the regular price." }, 409);
      }
      console.error(
        "Stripe checkout error",
        checkout?.error?.type ?? stripeResponse.status
      );
      return json({
        error: "Unable to create payment session",
      }, 502);
    }

    if (!validCheckoutUrl(checkout.url) || typeof checkout.id !== "string") {
      return json({ error: "Invalid checkout response" }, 502);
    }

    if (reservationId) {
      const expectedAmount = neo15Amount(baseAmount)!;
      if (checkout.currency !== "cad" || checkout.amount_subtotal !== baseAmount ||
          checkout.amount_total !== expectedAmount ||
          checkout.total_details?.amount_discount !== baseAmount - expectedAmount) {
        return json({ error: "Stripe returned an unexpected NEO15 total." }, 502);
      }
      const { data, error } = await admin.rpc("bind_website_neo15", {
        p_user_id: user.id,
        p_reservation_id: reservationId,
        p_session_id: checkout.id,
      });
      if (error || data !== true) {
        return json({ error: "Could not authorize the promotional checkout." }, 503);
      }
    }
    const analytics = websiteCommerceAnalytics({
      sessionId: checkout.id,
      program,
      purchaseType,
      tier,
      amountCents: checkout.amount_total,
      currency: checkout.currency,
      coupon: reservationId ? NEO15 : undefined,
    }, false);
    if (!analytics) return json({ error: "Invalid checkout response" }, 502);
    return json({ url: checkout.url, sessionId: checkout.id, analytics });
  } catch (error) {
    console.error("Checkout function error", error);
    return json({ error: "Checkout unavailable" }, 500);
  }
});

