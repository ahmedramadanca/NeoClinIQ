import {createClient} from "npm:@supabase/supabase-js@2.89.0";
const url=Deno.env.get("SUPABASE_URL")||"",key=Deno.env.get("STRIPE_SECRET_KEY")||"",service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
async function stripe(path:string,fields?:Record<string,string>,ik?:string){const resp=await fetch("https://api.stripe.com/v1"+path,{method:fields?"POST":"GET",headers:{Authorization:"Bearer "+key,"Stripe-Version":"2026-11-18.endive",...(ik?{"Idempotency-Key":ik}:{}),...(fields?{"Content-Type":"application/x-www-form-urlencoded"}:{})},body:fields?new URLSearchParams(fields):undefined,signal:AbortSignal.timeout(15000)});const x=await resp.json();if(!resp.ok||(x.livemode!==undefined&&x.livemode!==/^(sk|rk)_live_/.test(key)))throw Error(path+": "+String(x.error?.message||resp.status).slice(0,200));return x}
Deno.serve(async req=>{
const TEST_MODE=url==="https://aflbijopgdiewczhtvzf.supabase.co"&&/^(sk|rk)_test_/.test(key),LIVE_MODE=url==="https://uxnqoglkqptnslsdowxn.supabase.co"&&/^(sk|rk)_live_/.test(key);
if((!TEST_MODE&&!LIVE_MODE)||req.method!=="POST"||!service||req.headers.get("Authorization")!=="Bearer "+service)return new Response("Forbidden",{status:403});
const db=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
try{
const {plan}=await req.json();
if(!/^[0-9a-f-]{36}$/.test(plan))throw Error("Invalid plan");
const {data:p,error}=await db.from("website_installment_plans").select("*").eq("id",plan).single();
if(error||p.risk_hold||!(TEST_MODE?["clock-qa-fixture","neo-three-months-v1"]:["neo-three-months-v1"]).includes(p.consent_version)||!p.consent_at||p.quoted_grace_hours!==72)throw Error("Unverified fixture");
const u=await db.auth.admin.getUserById(p.user_id);
if(TEST_MODE&&!u.data.user?.app_metadata?.installment_qa)throw Error("Only clock fixtures");
const {data:dues}=await db.from("website_installment_invoices").select("*").eq("plan_id",plan).order("installment_number");
if(dues?.length!==3||!dues[0].paid_at||!dues[1].paid_at)throw Error("Prior installments required");
const last=dues[2],due=Date.parse(last.due_at)/1000;
if(last.paid_at)return Response.json({status:"already_paid"});
if(p.plan_status!=="active"||last.expected_cents!==p.total_cents-2*Math.floor(p.total_cents/3))throw Error("Check balance");
const s=await stripe("/subscription_schedules/"+p.stripe_schedule_id);
const sub=await stripe("/subscriptions/"+p.stripe_subscription_id);
if(s.status!=="canceled"||s.metadata?.neo_installment_plan_id!==plan||s.customer!==p.stripe_customer_id||s.subscription!==sub.id||sub.customer!==s.customer||sub.status!=="canceled"||sub.cancellation_details?.reason!=="payment_failed")throw Error("No confirmed cancellation");
const clock=s.test_clock?await stripe("/test_helpers/test_clocks/"+s.test_clock):{status:"ready",frozen_time:Date.now()/1000};
if(!Number.isFinite(due)||clock.status!=="ready"||clock.frozen_time<due)throw Error("Final payment not due");
const invoices=await stripe("/invoices?customer="+s.customer+"&limit=100");
if(invoices.has_more||!invoices.data.some(x=>x.id===dues[1].stripe_invoice_id&&x.status==="paid"&&x.amount_paid===dues[1].expected_cents))throw Error("Unverified history");
const other=invoices.data.filter(x=>x.id!==dues[1].stripe_invoice_id);
if(other.length>1||other.some(x=>x.metadata?.neo_final_recovery!==plan))throw Error("Conflicting invoices");
const keyBase="neo-final-"+plan;
const inv=other[0]||await stripe("/invoices",{customer:s.customer,currency:"cad",auto_advance:"false",pending_invoice_items_behavior:"exclude","metadata[neo_final_recovery]":plan,"metadata[original_subscription]":sub.id},keyBase+"-invoice");
if(last.stripe_invoice_id&&last.stripe_invoice_id!==inv.id)throw Error("Conflicting reservation");
if(!last.stripe_invoice_id){
 const bind=await db.from("website_installment_invoices").update({stripe_invoice_id:inv.id}).eq("plan_id",plan).eq("installment_number",3).is("paid_at",null).is("stripe_invoice_id",null).select("plan_id").single();
 if(bind.error)throw Error("Reservation failed");
}
const {data:r}=await db.from("website_installment_price_registry").select("*").eq("package_key",p.package_key).eq("livemode",LIVE_MODE).single();
if(!r||r.total_cents!==p.total_cents)throw Error("Invalid package");
if(inv.status==="draft"&&inv.lines.data.length===0)await stripe("/invoiceitems",{customer:s.customer,invoice:inv.id,"price_data[currency]":"cad","price_data[product]":r.stripe_product_id,"price_data[unit_amount]":String(last.expected_cents),"period[start]":String(due),"period[end]":String(s.phases[1].end_date),quantity:"1",description:"Final installment 3 of 3"},keyBase+"-line");
const check=await stripe("/invoices/"+inv.id);
if(check.lines.data.length!==1||check.lines.has_more||check.lines.data[0].pricing?.price_details?.product!==r.stripe_product_id||check.total!==last.expected_cents||check.amount_due!==last.expected_cents||check.currency!=="cad")throw Error("Invalid final invoice");
if(check.status==="draft")await stripe("/invoices/"+inv.id+"/finalize",{auto_advance:"false"},keyBase+"-finalize");
if(check.status==="paid")return Response.json({status:"awaiting_webhook"});
return Response.json({status:"hosted_invoice_ready"});
}catch(e){return Response.json({error:"Reconciliation required"},{status:409})}});