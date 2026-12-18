// Staging candidate. Intentionally not exposed by the production website.
import { createClient } from "npm:@supabase/supabase-js@2.89.0";
const URL=Deno.env.get("SUPABASE_URL")||"", anon=Deno.env.get("SUPABASE_ANON_KEY")||"", service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"", key=Deno.env.get("STRIPE_SECRET_KEY")||"";
const SITE="https://neocliniq.maplecanadaramadan.ca";
const cors={"Access-Control-Allow-Origin":SITE,"Access-Control-Allow-Headers":"authorization,apikey,content-type,x-client-info","Access-Control-Allow-Methods":"POST,OPTIONS","Cache-Control":"no-store","Vary":"Origin"};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:cors});
const stage=URL==="https://aflbijopgdiewczhtvzf.supabase.co"&&/^(sk|rk)_test_/.test(key);
async function stripe(path:string,fields?:Record<string,string>,ik?:string){
 const resp=await fetch("https://api.stripe.com/v1"+path,{method:fields?"POST":"GET",headers:{Authorization:"Bearer "+key,"Stripe-Version":"2026-11-18.endive",...(fields?{"Content-Type":"application/x-www-form-urlencoded"}:{}),...(ik?{"Idempotency-Key":ik}:{})},body:fields?new URLSearchParams(fields):undefined,signal:AbortSignal.timeout(15000)});
 const result=await resp.json();if(!resp.ok||result.livemode===true)throw Error("Stripe request rejected");return result;
}
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
 if(req.method!=="POST")return json({error:"Method not allowed"},405);
 if(!stage||!anon||!service)return json({error:"Unavailable"},503);
 if(req.headers.get("origin")&&req.headers.get("origin")!==SITE)return json({error:"Forbidden"},403);
 const token=req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];if(!token)return json({error:"Sign in required"},401);
 const auth=createClient(URL,anon,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await auth.auth.getUser(token);
 if(error||!data.user||data.user.is_anonymous)return json({error:"Sign in required"},401);
 if(data.user.app_metadata?.installment_qa!==true)return json({error:"Not available"},403);
 const db=createClient(URL,service,{auth:{persistSession:false,autoRefreshToken:false}});
 try{
 const args=await req.json();
 if(!["simulator","executive","ultra","ultimate","osce"].includes(args.package_key)||args.accept_three_payments!==true)return json({error:"Select a package and agree to the installment terms"},400);
 const [settings,registry]=await Promise.all([
 db.from("website_installment_settings").select("checkout_enabled,grace_hours").eq("singleton",true).single(),
 db.from("website_installment_price_registry").select("*").eq("package_key",args.package_key).single()]);
 if(settings.error||registry.error||!settings.data.checkout_enabled||registry.data.livemode!==false)return json({error:"Installment checkout is disabled"},503);
 const r=registry.data,amount=Math.floor(r.total_cents/3);
 if(args.quoted_total_cents!==r.total_cents||args.quoted_grace_hours!==settings.data.grace_hours)return json({error:"Payment terms changed; review the offer again"},409);
 const account=await stripe("/account");if(account.id!=="acct_1UIbocJcwpCPYZ6l")throw Error("Wrong Stripe account");
 const reserve=await db.rpc("website_installment_reserve",{p_user:data.user.id,p_package:args.package_key});
 if(reserve.error||!reserve.data)return json({error:"Existing enrollment or checkout; contact support if already charged"},409);
 const plan=reserve.data;
 try{
 const metadata={neo_installment_plan_id:plan,neo_installment_package:args.package_key,neo_installment_owner:data.user.id};
 const fields:Record<string,string>={mode:"payment",customer_creation:"always",client_reference_id:data.user.id,"payment_method_types[0]":"card","payment_intent_data[setup_future_usage]":"off_session","line_items[0][price_data][currency]":"cad","line_items[0][price_data][product]":r.stripe_product_id,"line_items[0][price_data][unit_amount]":String(amount),"line_items[0][quantity]":"1",success_url:SITE+"/learning.html?installment_session={CHECKOUT_SESSION_ID}",cancel_url:SITE+"/learning.html?installment_cancelled=1","consent_collection[terms_of_service]":"required","custom_text[submit][message]":"Three monthly payments, no interest. After the first payment, two automatic monthly payments follow. Access is suspended after the disclosed grace period for unpaid installments."};
 for(const [k,v] of Object.entries(metadata)){fields["metadata["+k+"]"]=v;fields["payment_intent_data[metadata]["+k+"]"]=v;}
 const s=await stripe("/checkout/sessions",fields,"neo-installment-checkout:"+plan);
 if(s.mode!=="payment"||s.livemode!==false||s.amount_total!==amount||!/^cs_test_[A-Za-z0-9]+$/.test(s.id)||!s.url?.startsWith("https://checkout.stripe.com/"))throw Error("Unexpected session");
 const bind=await db.from("website_installment_plans").update({stripe_checkout_session_id:s.id}).eq("id",plan).eq("plan_status","pending").is("stripe_checkout_session_id",null).select("id").single();
 if(bind.error)throw Error("Session bind failed");
 return json({checkout_url:s.url,plan_id:plan,environment:"staging"});
 }catch{
 // A network timeout may hide an already-created Checkout session. Preserve the
 // reservation for manual reconciliation; never attempt another charge blindly.
 await db.from("website_installment_plans").update({plan_status:"needs_review"}).eq("id",plan).eq("plan_status","pending");
 return json({error:"Checkout could not be established; contact support before trying again"},503);
 }
 }catch{return json({error:"Checkout unavailable"},503)}
});
