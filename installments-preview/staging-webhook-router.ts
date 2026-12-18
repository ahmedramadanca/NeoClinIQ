import { handle as installment } from "./installment.ts";
import { handle as candidate } from "./candidate.ts";
import { handle as existing } from "./existing.ts";

import { handleExecutive } from "./executive.ts";

Deno.serve(async (request) => {
  if (request.method === "POST") {
    const event = await request.clone().json().catch(() => null);
    const obj=event?.data?.object;
    if(event?.livemode===false && (
      (["checkout.session.completed","checkout.session.async_payment_succeeded","checkout.session.expired"].includes(event.type)&&obj?.metadata?.neo_installment_plan_id) ||
      (["invoice.paid","invoice.payment_failed"].includes(event.type)&&(obj?.metadata?.neo_final_recovery||obj?.parent?.subscription_details?.metadata?.neo_installment_plan_id||obj?.subscription_details?.metadata?.neo_installment_plan_id)) ||
      ["charge.refunded","charge.dispute.created"].includes(event.type)
    )) return installment(request);
    if (event?.livemode === false && event?.data?.object?.metadata?.mcq_tier === "executive") {
      return handleExecutive(request);
    }
    if (event?.livemode === false && event?.data?.object?.metadata?.neo15_reservation_id &&
        ["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(event.type)) {
      return candidate(request);
    }
  }
  return existing(request);
});