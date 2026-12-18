import {createClient} from "npm:@supabase/supabase-js@2.89.0";
const URL=Deno.env.get("SUPABASE_URL")||"",service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"",stripeKey=Deno.env.get("STRIPE_SECRET_KEY")||"",resend=Deno.env.get("RESEND_API_KEY")||"";
const TEST_MODE=URL==="https://aflbijopgdiewczhtvzf.supabase.co"&&/^(sk|rk)_test_/.test(stripeKey);
const LIVE_MODE=URL==="https://uxnqoglkqptnslsdowxn.supabase.co"&&/^(sk|rk)_live_/.test(stripeKey);
const LIVEMODE=LIVE_MODE;
const sender=Deno.env.get("NEOCLINIQ_EMAIL_FROM")||"NeoClinIQ <support@auth.maplecanadaramadan.ca>";
const names:Record<string,string>={simulator:"MCQ Simulator",executive:"MCQ Executive",ultra:"MCQ Ultra",ultimate:"MCQ Ultimate",osce:"OSCE Tutor"};
const money=(x:number)=>"CAD "+(x/100).toFixed(2);
const date=(x:number)=>new Intl.DateTimeFormat("en-CA",{dateStyle:"medium",timeStyle:"short",timeZone:"America/Toronto"}).format(new Date(x))+" Eastern time";
async function stripe(path:string,post=false,idempotency?:string){
 const resp=await fetch("https://api.stripe.com/v1"+path,{method:post?"POST":"GET",headers:{Authorization:"Bearer "+stripeKey,"Stripe-Version":"2026-11-18.endive",...(post?{"Content-Type":"application/x-www-form-urlencoded","Idempotency-Key":idempotency||""}:{})},body:post?new URLSearchParams({off_session:"true"}):undefined,signal:AbortSignal.timeout(15000)});
 const data=await resp.json();if(data.livemode!==undefined&&data.livemode!==LIVEMODE)throw Error("Wrong-mode response rejected");
 return {ok:resp.ok,data};
}
Deno.serve(async req=>{
 if(req.method!=="POST")return Response.json({error:"Method not allowed"},{status:405});
 if((!TEST_MODE&&!LIVE_MODE)||!service||req.headers.get("Authorization")!=="Bearer "+(Deno.env.get("INSTALLMENT_DISPATCH_SECRET")||service))return Response.json({error:"Unauthorized"},{status:401});
 const db=createClient(URL,service,{auth:{persistSession:false,autoRefreshToken:false}});
 const queued=await db.rpc("website_installment_queue_due");if(queued.error)return Response.json({error:"Queue unavailable"},{status:503});
 const jobs=await db.rpc("website_installment_claim_actions",{p_limit:20});if(jobs.error)return Response.json({error:"Claim failed"},{status:503});
 const results=[];
 for(const j of jobs.data||[]){
 const row=db.from("website_installment_notification_outbox").update({sent_at:new Date().toISOString(),claimed_at:null,last_error:null}).eq("plan_id",j.plan_id).eq("installment_number",j.installment_number).eq("kind",j.kind).eq("attempts",j.attempts);
 const status=await db.rpc("website_installment_actionable_outbox");
 if(status.error||!status.data.some((a:any)=>a.plan_id===j.plan_id&&a.installment_number===j.installment_number&&a.kind===j.kind)){
  await db.from("website_installment_notification_outbox").update({claimed_at:null,last_error:"Stale action"}).eq("plan_id",j.plan_id).eq("installment_number",j.installment_number).eq("kind",j.kind).eq("attempts",j.attempts);continue;
 }
 try{
 const p=await db.from("website_installment_plans").select("*").eq("id",j.plan_id).single();
 const i=await db.from("website_installment_invoices").select("*").eq("plan_id",j.plan_id).eq("installment_number",j.installment_number).single();
 const settings=await db.from("website_installment_settings").select("grace_hours").eq("singleton",true).single();
 if(p.error||i.error||settings.error)throw Error("Missing ledger");
 const user=await db.auth.admin.getUserById(p.data.user_id);
 if(user.error||!user.data.user.email||!user.data.user.email_confirmed_at)throw Error("No confirmed recipient");
 if(TEST_MODE&&(user.data.user.app_metadata?.installment_qa!==true||!user.data.user.email.startsWith("installment-hosted-qa-")))throw Error("Non-QA user excluded");
 const due=Date.parse(i.data.due_at),deadline=due+settings.data.grace_hours*3600000,packageName=names[p.data.package_key];
 if(j.kind==="retry"){
   if(!/^in_[A-Za-z0-9]+$/.test(i.data.stripe_invoice_id||""))throw Error("Missing invoice");
   const inv=await stripe("/invoices/"+i.data.stripe_invoice_id);
   const sub=inv.data.parent?.subscription_details?.subscription||inv.data.subscription;
   const sched=await stripe("/subscription_schedules/"+p.data.stripe_schedule_id);
   if(!inv.ok||!sched.ok||inv.data.customer!==p.data.stripe_customer_id||sched.data.customer!==p.data.stripe_customer_id||![sched.data.subscription,p.data.stripe_subscription_id].includes(sub)||inv.data.amount_due!==i.data.expected_cents||inv.data.currency!=="cad")throw Error("Invoice identity mismatch");
   if(inv.data.status!=="open"||inv.data.collection_method!=="charge_automatically"||inv.data.next_payment_attempt&&inv.data.next_payment_attempt*1000<deadline){
    await row;results.push({kind:j.kind,outcome:"deferred_to_stripe_or_not_open"});continue;
   }
   const attempt=await stripe("/invoices/"+inv.data.id+"/pay",true,"neo-inst-retry:"+j.plan_id+":"+j.installment_number);
   if(!attempt.ok&&attempt.data.error?.type!=="card_error")throw Error("Retry request failed");
   await row;results.push({kind:j.kind,outcome:attempt.ok?"attempted":"declined"});continue;
 }
 if(!resend)throw Error("Resend unavailable");
 const messages:Record<string,[string,string]>={
 failed:["Payment unsuccessful","Your "+packageName+" installment "+j.installment_number+" of 3 ("+money(i.data.expected_cents)+") could not be collected. Update your payment method before "+date(deadline)+" to avoid interruption."],
 warning:["Final payment reminder","Your "+packageName+" access will pause at "+date(deadline)+" unless your overdue payment of "+money(i.data.expected_cents)+" is recovered."],
 suspended:["Learning access paused","Your "+packageName+" access is paused because an installment remains unpaid. Access will restore after payment recovery if the original course term has not ended."],
 recovered:["Payment recovered","Your "+packageName+" payment was verified. Access is restored if your original course term has not ended."],
 completed:["All three installments paid","Your "+packageName+" balance is paid in full. No further installment charges are scheduled. Your original access period remains unchanged."]
 };
 const m=messages[j.kind];if(!m)throw Error("Unexpected action");
 const sent=await fetch("https://api.resend.com/emails",{method:"POST",headers:{Authorization:"Bearer "+resend,"Content-Type":"application/json","Idempotency-Key":"neo-installment:"+j.plan_id+":"+j.installment_number+":"+j.kind},body:JSON.stringify({from:sender,to:[TEST_MODE?"delivered@resend.dev":user.data.user.email],subject:(TEST_MODE?"[SANDBOX] ":"")+"NeoClinIQ | "+m[0],text:m[1]+"\nOpen your learning dashboard: https://neocliniq.maplecanadaramadan.ca/learning.html"})});
 const mail=await sent.json();if(!sent.ok||!mail.id)throw Error("Resend rejected "+sent.status);
 const done=await db.from("website_installment_notification_outbox").update({sent_at:new Date().toISOString(),provider_message_id:mail.id,claimed_at:null,last_error:null}).eq("plan_id",j.plan_id).eq("installment_number",j.installment_number).eq("kind",j.kind).eq("attempts",j.attempts);
 if(done.error)throw Error("Completion failed");
 results.push({kind:j.kind,outcome:"accepted",message_id:mail.id});
 }catch(e){await db.from("website_installment_notification_outbox").update({claimed_at:null,last_error:String(e).slice(0,200)}).eq("plan_id",j.plan_id).eq("installment_number",j.installment_number).eq("kind",j.kind).eq("attempts",j.attempts);results.push({kind:j.kind,outcome:"failed",reason:String(e).slice(0,100)})}
 }
 return Response.json({results});
});
