import { createClient } from "npm:@supabase/supabase-js@2.89.0";
const SITE="https://neocliniq.maplecanadaramadan.ca";
const projectUrl=Deno.env.get("SUPABASE_URL")||"";
const anon=Deno.env.get("SUPABASE_ANON_KEY")||"";
const service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
const stripe=Deno.env.get("STRIPE_SECRET_KEY")||"";
const cors={"Access-Control-Allow-Origin":SITE,"Access-Control-Allow-Headers":"authorization,apikey,content-type,x-client-info","Access-Control-Allow-Methods":"GET,OPTIONS","Cache-Control":"no-store","Vary":"Origin"};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:cors});
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
 if(req.method!=="GET")return json({error:"Method not allowed"},405);
 if(req.headers.get("origin")&&req.headers.get("origin")!==SITE)return json({error:"Forbidden"},403);
 const TEST_MODE=projectUrl==="https://aflbijopgdiewczhtvzf.supabase.co"&&/^(sk|rk)_test_/.test(stripe),LIVE_MODE=projectUrl==="https://uxnqoglkqptnslsdowxn.supabase.co"&&/^(sk|rk)_live_/.test(stripe);
 if((!TEST_MODE&&!LIVE_MODE)||!anon||!service)return json({error:"Unavailable"},503);
 const token=req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
 if(!token)return json({error:"Sign in required"},401);
 try{
  const auth=createClient(projectUrl,anon,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data,error}=await auth.auth.getUser(token);
  if(error||!data.user||data.user.is_anonymous)return json({error:"Sign in required"},401);
  const db=createClient(projectUrl,service,{auth:{persistSession:false,autoRefreshToken:false}});
  const [catalog,settings,status]=await Promise.all([
   db.from("website_installment_price_registry").select("package_key,total_cents,access_calendar_months,access_weeks").order("total_cents"),
   db.from("website_installment_settings").select("grace_hours,checkout_enabled").eq("singleton",true).single(),
   db.rpc("website_installment_status_for_user",{p_user_id:data.user.id})
  ]);
  if(catalog.error||settings.error||status.error)return json({error:"Status unavailable"},503);
  const plans=await Promise.all(status.data.map(async(p:any)=>{
   if(!["grace_period","suspended"].includes(p.access_state))return p;
   const plan=await db.from("website_installment_plans").select("stripe_customer_id").eq("id",p.plan_id).eq("user_id",data.user.id).single();
   const getDue=()=>db.from("website_installment_invoices").select("stripe_invoice_id,expected_cents,installment_number").eq("plan_id",p.plan_id).is("paid_at",null).order("due_at").limit(1).maybeSingle();
   let next=await getDue();
   if(!plan.error && !next.error && next.data?.installment_number===3 && !next.data.stripe_invoice_id && (TEST_MODE?data.user.app_metadata?.installment_qa===true:true)){
    try{
     const prepared=await fetch(projectUrl+"/functions/v1/website-installment-reconcile",{method:"POST",headers:{Authorization:"Bearer "+service,"Content-Type":"application/json"},body:JSON.stringify({plan:p.plan_id}),signal:AbortSignal.timeout(15000)});
     if(prepared.ok)next=await getDue();
    }catch{ /* keep support fallback */ }
   }
   if(plan.error||next.error||!next.data?.stripe_invoice_id||!/^in_[A-Za-z0-9]+$/.test(next.data.stripe_invoice_id))return p;
   try{
    const r=await fetch("https://api.stripe.com/v1/invoices/"+next.data.stripe_invoice_id,{headers:{Authorization:"Bearer "+stripe,"Stripe-Version":"2026-11-18.endive"}});
    if(!r.ok)return p;const inv=await r.json(),link=new URL(inv.hosted_invoice_url);
    if(inv.id===next.data.stripe_invoice_id&&inv.livemode===LIVE_MODE&&inv.customer===plan.data.stripe_customer_id&&inv.status==="open"&&inv.amount_due===next.data.expected_cents&&inv.currency==="cad"&&!link.username&&!link.password&&!link.port&&link.protocol==="https:"&&link.hostname==="invoice.stripe.com")return {...p,recovery_url:link.href};
   }catch{}
   return p;
  }));
  return json({environment:LIVE_MODE?"production":"staging",checkout_enabled:settings.data.checkout_enabled===true&&(LIVE_MODE||data.user.app_metadata?.installment_qa===true),grace_hours:settings.data.grace_hours,packages:catalog.data.map(p=>({...p,installment_cents:[Math.floor(p.total_cents/3),Math.floor(p.total_cents/3),p.total_cents-2*Math.floor(p.total_cents/3)]})),plans});
 }catch{return json({error:"Status unavailable"},503)}
});
