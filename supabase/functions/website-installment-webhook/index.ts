// Installment webhook. Separate live endpoint; mode bound to project + key type.
import { createClient } from "npm:@supabase/supabase-js@2.89.0";
const URL=Deno.env.get("SUPABASE_URL")||"", service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"", key=Deno.env.get("STRIPE_SECRET_KEY")||"", secret=Deno.env.get("STRIPE_TEST_WEBHOOK_SECRET")||"";
const TEST_MODE=URL==="https://aflbijopgdiewczhtvzf.supabase.co"&&/^(sk|rk)_test_/.test(key);
const LIVE_MODE=URL==="https://uxnqoglkqptnslsdowxn.supabase.co"&&/^(sk|rk)_live_/.test(key);
const LIVEMODE=LIVE_MODE;
const json=(status:number,message:string)=>Response.json({status:message},{status});
const id=(v:any,prefix:string)=>typeof v==="string"&&v.startsWith(prefix)&&/^[A-Za-z0-9_]+$/.test(v);
const uuid=(v:any)=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const iso=(s:number)=>new Date(s*1000).toISOString();
function nextMonth(s:number){const d=new Date(s*1000),day=d.getUTCDate();d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+1);d.setUTCDate(Math.min(day,new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate()));return Math.floor(d.getTime()/1000);}
async function verify(body:string,header:string){
 const parts=header.split(",").map(s=>s.trim()),t=parts.find(s=>s.startsWith("t="))?.slice(2);
 if(!t||!/^\d+$/.test(t)||Math.abs(Date.now()/1000-Number(t))>300)return false;
 const k=await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const bytes=new Uint8Array(await crypto.subtle.sign("HMAC",k,new TextEncoder().encode(t+"."+body)));
 const expected=Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
 return parts.filter(s=>s.startsWith("v1=")).map(s=>s.slice(3).toLowerCase()).some(s=>{if(!/^[0-9a-f]{64}$/.test(s))return false;let n=0;for(let i=0;i<64;i++)n|=expected.charCodeAt(i)^s.charCodeAt(i);return n===0;});
}
async function stripe(path:string,fields?:Record<string,string>,ik?:string){
 const resp=await fetch("https://api.stripe.com/v1"+path,{method:fields?"POST":"GET",headers:{Authorization:"Bearer "+key,"Stripe-Version":"2026-11-18.endive",...(fields?{"Content-Type":"application/x-www-form-urlencoded"}:{}),...(ik?{"Idempotency-Key":ik}:{})},body:fields?new URLSearchParams(fields):undefined,signal:AbortSignal.timeout(15000)});
 const result=await resp.json();if(!resp.ok||(result.livemode!==undefined&&result.livemode!==LIVEMODE))throw Error("Stripe request rejected");return result;
}
async function verifiedIntent(piId:string,customer:string,amount:number){
 if(!id(piId,"pi_"))throw Error("Invalid payment");
 const pi=await stripe("/payment_intents/"+piId);
 if(pi.livemode!==LIVEMODE||pi.customer!==customer||pi.currency!=="cad"||pi.status!=="succeeded"||pi.amount_received!==amount||!id(pi.latest_charge,"ch_")||!id(pi.payment_method,"pm_"))throw Error("Invalid payment");
 const c=await stripe("/charges/"+pi.latest_charge);
 if(c.livemode!==LIVEMODE||c.payment_intent!==piId||c.customer!==customer||c.currency!=="cad"||c.amount_captured!==amount||!c.paid||!c.captured||c.refunded||c.disputed||c.amount_refunded!==0)throw Error("Unverified charge");
 return {pi,c};
}
export async function handle(req:Request){
 if(req.method!=="POST")return json(405,"method_not_allowed");
 if((!TEST_MODE&&!LIVE_MODE)||!service||!secret)return json(503,"unavailable");
 const body=await req.text();if(!await verify(body,req.headers.get("stripe-signature")||""))return json(400,"invalid_signature");
 let e:any;try{e=JSON.parse(body)}catch{return json(400,"invalid_json")}
 if(e.livemode!==LIVEMODE||!id(e.id,"evt_"))return json(400,"wrong_mode");
 const o=e.data?.object;const db=createClient(URL,service,{auth:{persistSession:false,autoRefreshToken:false}});
 try{
 if(["checkout.session.completed","checkout.session.async_payment_succeeded","checkout.session.expired"].includes(e.type)){
  const pid=o?.metadata?.neo_installment_plan_id;if(!uuid(pid))return json(200,"unrelated");
  const found=await db.from("website_installment_plans").select("*").eq("id",pid).single();if(found.error)throw Error("Unknown plan");const p=found.data;
  if(!id(o.id,LIVEMODE?"cs_live_":"cs_test_")||p.stripe_checkout_session_id!==o.id)throw Error("Session identity mismatch");
  const s=await stripe("/checkout/sessions/"+o.id);
  if(s.livemode!==LIVEMODE||s.mode!=="payment"||s.client_reference_id!==p.user_id||s.metadata?.neo_installment_plan_id!==pid||s.metadata?.neo_installment_owner!==p.user_id||s.metadata?.neo_installment_package!==p.package_key)throw Error("Session mismatch");
  if(e.type==="checkout.session.expired"){
   if(s.status==="expired"&&s.payment_status==="unpaid"&&p.plan_status==="pending"){
    const closed=await db.from("website_installment_plans").update({plan_status:"closed"}).eq("id",pid).eq("plan_status","pending").is("enrollment_payment_id",null);if(closed.error)throw Error("Expire failed");
   }return json(200,"expiry_processed");
  }
  if(s.status!=="complete"||s.payment_status!=="paid")return json(200,"awaiting_payment");
  if(p.enrollment_payment_id){
   const receipt=await db.from("website_installment_event_receipts").upsert({stripe_event_id:e.id},{onConflict:"stripe_event_id",ignoreDuplicates:true});
   if(receipt.error)throw Error("Event receipt unavailable");
   return json(200,"already_activated");
  }
  if(p.plan_status!=="pending")throw Error("Plan requires reconciliation");
  const reg=await db.from("website_installment_price_registry").select("*").eq("package_key",p.package_key).single();if(reg.error)throw Error("Missing registry");const r=reg.data;
  const amount=Math.floor(r.total_cents/3);
  if(r.livemode!==LIVEMODE||p.total_cents!==r.total_cents||p.original_price_id!==r.original_price_id||s.currency!=="cad"||s.amount_total!==amount||s.amount_subtotal!==amount||!id(s.customer,"cus_"))throw Error("Amount mismatch");
  const lines=await stripe("/checkout/sessions/"+s.id+"/line_items?limit=2");
  const line=lines.data?.[0];if(lines.has_more||lines.data?.length!==1||line.quantity!==1||line.amount_total!==amount||line.price?.product!==r.stripe_product_id||line.price?.unit_amount!==amount||line.price?.currency!=="cad"||!id(line.price?.id,"price_"))throw Error("Product mismatch");
  const {pi,c}=await verifiedIntent(s.payment_intent,s.customer,amount);
  if(pi.setup_future_usage!=="off_session"||pi.metadata?.neo_installment_plan_id!==pid||pi.metadata?.neo_installment_owner!==p.user_id)throw Error("Saved payment method mismatch");
  const pm=await stripe("/payment_methods/"+pi.payment_method);if(pm.customer!==s.customer||pm.type!=="card")throw Error("Invalid payment method");
  const start=nextMonth(c.created),second=nextMonth(start),end=nextMonth(second);
  if(start<=Date.now()/1000)throw Error("Late setup requires review");
  await stripe("/customers/"+s.customer,{"invoice_settings[default_payment_method]":pm.id},"neo-installment-default:"+pid);
  const fields:Record<string,string>={customer:s.customer,start_date:String(start),end_behavior:"cancel","default_settings[collection_method]":"charge_automatically","default_settings[default_payment_method]":pm.id,"metadata[neo_installment_plan_id]":pid};
  for(const [n,price,endDate] of [[0,r.base_price_id,second],[1,r.final_price_id,end]]){
   fields["phases["+n+"][items][0][price]"]=String(price);fields["phases["+n+"][items][0][quantity]"]="1";fields["phases["+n+"][end_date]"]=String(endDate);fields["phases["+n+"][proration_behavior]"]="none";fields["phases["+n+"][metadata][neo_installment_plan_id]"]=pid;
  }
  const schedule=await stripe("/subscription_schedules",fields,"neo-installment-schedule:"+pid);
  if(schedule.livemode!==LIVEMODE||schedule.customer!==s.customer||schedule.end_behavior!=="cancel"||schedule.phases?.length!==2||schedule.phases[0].start_date!==start||schedule.phases[0].end_date!==second||schedule.phases[1].start_date!==second||schedule.phases[1].end_date!==end||schedule.phases[0].items?.[0]?.price!==r.base_price_id||schedule.phases[1].items?.[0]?.price!==r.final_price_id)throw Error("Schedule mismatch");
  const activated=await db.rpc("website_installment_activate",{p_id:pid,p_session:s.id,p_intent:pi.id,p_customer:s.customer,p_schedule:schedule.id,p_actual_price:line.price.id,p_amount:amount,p_paid_at:iso(c.created),p_due2:iso(start),p_due3:iso(second)});
  if(activated.error)throw Error("Activation requires reconciliation");
  const receipt=await db.from("website_installment_event_receipts").upsert({stripe_event_id:e.id},{onConflict:"stripe_event_id",ignoreDuplicates:true});
  if(receipt.error)throw Error("Event receipt unavailable");
  return json(200,"activated");
 }
 if(["invoice.paid","invoice.payment_failed","invoice.payment_action_required"].includes(e.type)){
  const pid=o?.metadata?.neo_final_recovery||o?.parent?.subscription_details?.metadata?.neo_installment_plan_id||o?.subscription_details?.metadata?.neo_installment_plan_id;
  if(!uuid(pid))return json(200,"unrelated");
  if(!id(o.id,"in_"))throw Error("Invalid invoice");
  const found=await db.from("website_installment_plans").select("*").eq("id",pid).single();if(found.error)throw Error("Unknown plan");const p=found.data;
  const inv=await stripe("/invoices/"+o.id+"?expand[]=payments.data.payment.payment_intent");
  const recovery=inv.metadata?.neo_final_recovery===pid;
  if(recovery && (inv.parent?.subscription_details || inv.subscription || inv.metadata?.original_subscription!==p.stripe_subscription_id))throw Error("Recovery mismatch");
  const sub=recovery?p.stripe_subscription_id:inv.parent?.subscription_details?.subscription||inv.subscription;
  if(inv.livemode!==LIVEMODE||inv.customer!==p.stripe_customer_id||inv.currency!=="cad"||!id(sub,"sub_"))throw Error("Invoice mismatch");
  const sched=await stripe("/subscription_schedules/"+p.stripe_schedule_id);
  if(sched.customer!==p.stripe_customer_id||sched.metadata?.neo_installment_plan_id!==pid||![sched.subscription,sched.released_subscription,p.stripe_subscription_id].includes(sub))throw Error("Subscription mismatch");
  if(recovery && (sched.status!=="canceled" || sched.subscription!==sub))throw Error("Original schedule not cancelled");
  const lines=await stripe("/invoices/"+inv.id+"/lines?limit=2");
  if(lines.has_more||lines.data?.length!==1)throw Error("Unexpected invoice items");
  const line=lines.data[0],price=line.pricing?.price_details?.price||line.price?.id;
  const registry=await db.from("website_installment_price_registry").select("*").eq("package_key",p.package_key).single();
  const dues=await db.from("website_installment_invoices").select("*").eq("plan_id",pid).in("installment_number",[2,3]);if(registry.error||dues.error)throw Error("Ledger unavailable");
  const installment=dues.data.find(x=>Math.floor(Date.parse(x.due_at)/1000)===line.period?.start);
  if(recovery && (installment?.installment_number!==3 || installment.stripe_invoice_id!==inv.id || !dues.data.some(x=>x.installment_number===2 && x.paid_at) || line.pricing?.price_details?.product!==registry.data.stripe_product_id))throw Error("Recovery not reserved");
  if(!installment||!recovery && price!==(installment.installment_number===2?registry.data.base_price_id:registry.data.final_price_id)||inv.total!==installment.expected_cents||inv.amount_due!==installment.expected_cents||line.amount!==installment.expected_cents||line.quantity!==1)throw Error("Renewal amount mismatch");
  let paidAt=null,piId=null;
  if(inv.status==="paid"){
   if(inv.amount_paid!==installment.expected_cents||!inv.status_transitions?.paid_at)throw Error("Unverified paid invoice");
   const payments=inv.payments?.data?.filter((v:any)=>v.status==="paid"&&v.payment?.type==="payment_intent")||[];
   if(payments.length!==1||inv.payments?.has_more)throw Error("Ambiguous invoice payment");
   piId=payments[0].payment.payment_intent?.id||payments[0].payment.payment_intent;
   await verifiedIntent(piId,inv.customer,installment.expected_cents);paidAt=iso(inv.status_transitions.paid_at);
  }else if(inv.status!=="open"||!["invoice.payment_failed","invoice.payment_action_required"].includes(e.type))return json(200,"awaiting_payment");
  const result=await db.rpc("website_installment_invoice_event",{p_id:pid,p_number:installment.installment_number,p_event:e.id,p_invoice:inv.id,p_amount:installment.expected_cents,p_paid_at:paidAt,p_intent:piId,p_subscription:sub});
  if(result.error)throw Error("Renewal requires reconciliation");return json(200,result.data);
 }
 if(["charge.refunded","charge.dispute.created","charge.dispute.closed"].includes(e.type)){
  const chargeId=e.type==="charge.refunded"?o?.id:o?.charge;
  if(!id(chargeId,"ch_"))throw Error("Invalid charge");
  const c=await stripe("/charges/"+chargeId);
  if(c.livemode!==LIVEMODE||!id(c.payment_intent,"pi_")||!id(c.customer,"cus_"))return json(200,"unrelated");
  if(e.type==="charge.refunded"&&!(c.amount_refunded>0))return json(200,"unrelated");
  if(e.type==="charge.dispute.created"){
   if(!id(o.id,"dp_"))throw Error("Invalid dispute");
   const d=await stripe("/disputes/"+o.id);if(d.charge!==c.id||d.livemode!==LIVEMODE)throw Error("Dispute mismatch");
  }
  if(e.type==="charge.dispute.closed"){
   const d=await stripe("/disputes/"+o.id);if(d.charge!==c.id||d.livemode!==LIVEMODE)throw Error("Dispute mismatch");
   if(d.status!=="won")return json(200,"dispute_not_won");
   const cleared=await db.rpc("website_installment_risk_clear",{p_event:e.id,p_intent:c.payment_intent,p_customer:c.customer});
   if(cleared.error)throw Error("Risk reconciliation required");
   return json(200,cleared.data);
  }
  const result=await db.rpc("website_installment_risk_event",{p_event:e.id,p_intent:c.payment_intent,p_customer:c.customer,p_reason:e.type==="charge.refunded"?"refund":"dispute"});
  if(result.error)throw Error("Risk reconciliation required");
  if(result.data==="risk_hold"){
   const held=await db.from("website_installment_plans").select("stripe_schedule_id").eq("stripe_customer_id",c.customer).eq("risk_hold",true).not("stripe_schedule_id","is",null);
   for(const row of held.data||[]){try{await stripe("/subscription_schedules/"+row.stripe_schedule_id+"/cancel",{});}catch{/* schedule may already be canceled/completed; risk hold remains */}}
  }
  return json(200,result.data);
 }
 return json(200,"unrelated");
 }catch{return json(503,"reconciliation_required")}
}


Deno.serve(handle);
