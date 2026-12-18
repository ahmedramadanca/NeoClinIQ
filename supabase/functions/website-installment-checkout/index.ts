// Website installments. Mode is bound to the Supabase project + Stripe key type; checkout_enabled flag defaults off.
import { createClient } from "npm:@supabase/supabase-js@2.89.0";
const URL=Deno.env.get("SUPABASE_URL")||"", anon=Deno.env.get("SUPABASE_ANON_KEY")||"", service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"", key=Deno.env.get("STRIPE_SECRET_KEY")||"";
const SITE="https://neocliniq.maplecanadaramadan.ca";
const cors={"Access-Control-Allow-Origin":SITE,"Access-Control-Allow-Headers":"authorization,apikey,content-type,x-client-info","Access-Control-Allow-Methods":"POST,OPTIONS","Cache-Control":"no-store","Vary":"Origin"};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:cors});
const TEST_MODE=URL==="https://aflbijopgdiewczhtvzf.supabase.co"&&/^(sk|rk)_test_/.test(key);
const LIVE_MODE=URL==="https://uxnqoglkqptnslsdowxn.supabase.co"&&/^(sk|rk)_live_/.test(key);
const LIVEMODE=LIVE_MODE;
async function stripe(path:string,fields?:Record<string,string>,ik?:string){
 const resp=await fetch("https://api.stripe.com/v1"+path,{method:fields?"POST":"GET",headers:{Authorization:"Bearer "+key,"Stripe-Version":"2026-11-18.endive",...(fields?{"Content-Type":"application/x-www-form-urlencoded"}:{}),...(ik?{"Idempotency-Key":ik}:{})},body:fields?new URLSearchParams(fields):undefined,signal:AbortSignal.timeout(15000)});
 const result=await resp.json();if(!resp.ok||(result.livemode!==undefined&&result.livemode!==LIVEMODE))throw Error("Stripe request rejected: "+String(result.error?.code||result.error?.type||resp.status)+" "+String(result.error?.param||""));return result;
}
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
 if(req.method!=="POST")return json({error:"Method not allowed"},405);
 if((!TEST_MODE&&!LIVE_MODE)||!anon||!service){console.error("installment checkout 503 unavailable",{TEST_MODE,LIVE_MODE,hasAnon:!!anon,hasService:!!service,hasKey:!!key});return json({error:"Unavailable"},503)}
 if(req.headers.get("origin")&&req.headers.get("origin")!==SITE)return json({error:"Forbidden"},403);
 const token=req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];if(!token)return json({error:"Sign in required"},401);
 const auth=createClient(URL,anon,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await auth.auth.getUser(token);
 if(error||!data.user||data.user.is_anonymous)return json({error:"Sign in required"},401);
 if(TEST_MODE&&data.user.app_metadata?.installment_qa!==true)return json({error:"Not available"},403);
 if(LIVE_MODE&&!data.user.email_confirmed_at)return json({error:"Confirm your email before enrolling"},403);
 const db=createClient(URL,service,{auth:{persistSession:false,autoRefreshToken:false}});
 try{
 const args=await req.json().catch(()=>null);
 const prices=new Map([["simulator",70000],["executive",100000],["ultra",130000],["ultimate",180000],["osce",180000]]);
 if(!args||typeof args!=="object"||Array.isArray(args)||Object.keys(args).some(k=>!["package_key","accept_three_payments","quoted_total_cents","quoted_grace_hours"].includes(k)))return json({error:"Installments use regular prices. Promotional codes apply only to eligible full payments."},400);
 if(!prices.has(args.package_key)||args.accept_three_payments!==true)return json({error:"Select a package and agree to the installment terms"},400);
 const [settings,registry]=await Promise.all([
 db.from("website_installment_settings").select("checkout_enabled,grace_hours").eq("singleton",true).single(),
 db.from("website_installment_price_registry").select("*").eq("package_key",args.package_key).single()]);
 if(settings.error||registry.error||!settings.data.checkout_enabled||registry.data.livemode!==LIVEMODE){console.error("installment checkout 503 disabled",{settingsError:settings.error?.message,registryError:registry.error?.message,checkout_enabled:settings.data?.checkout_enabled,registry_livemode:registry.data?.livemode,LIVEMODE,package_key:args.package_key});return json({error:"Installment checkout is disabled"},503)}
 const r=registry.data,amount=Math.floor(r.total_cents/3);
 if(r.total_cents!==prices.get(args.package_key)||settings.data.grace_hours!==72){console.error("installment checkout 503 terms",{package_key:args.package_key,total_cents:r.total_cents,expected:prices.get(args.package_key),grace_hours:settings.data.grace_hours});return json({error:"Payment terms unavailable"},503)}
 if(args.quoted_total_cents!==r.total_cents||args.quoted_grace_hours!==settings.data.grace_hours)return json({error:"Payment terms changed; review the offer again"},409);
 try{
 const account=await stripe("/account");
 if(account.id!=="acct_1UIbocJcwpCPYZ6l")throw Error("Wrong Stripe account");
 if(LIVE_MODE)await stripe("/subscription_schedules?limit=1");
 }catch{
 console.error("Installment checkout: Stripe account or schedule access unavailable");
 return json({error:"Installments are temporarily unavailable. No payment was started. Please contact support."},503);
 }
 const reserve=await db.rpc("website_installment_reserve",{p_user:data.user.id,p_package:args.package_key});
 if(reserve.error||!reserve.data)return json({error:"Existing enrollment or checkout; contact support if already charged"},409);
 const plan=reserve.data;
 const consent=await db.from("website_installment_plans").update({consent_at:new Date().toISOString(),consent_version:"neo-three-months-v1",...(LIVE_MODE?{consent_terms_version:"neo-three-months-v1"}:{}),quoted_grace_hours:settings.data.grace_hours}).eq("id",plan).eq("plan_status","pending").select("id").single();
 if(consent.error){
 await db.from("website_installment_plans").update({plan_status:"closed"}).eq("id",plan).eq("plan_status","pending").is("stripe_checkout_session_id",null).is("consent_at",null);
 console.error("installment checkout 503 consent",consent.error.message);return json({error:"Could not store payment consent"},503)}
 try{
 const metadata={neo_installment_plan_id:plan,neo_installment_package:args.package_key,neo_installment_owner:data.user.id};
 const fields:Record<string,string>={mode:"payment",customer_creation:"always",customer_email:data.user.email||"",client_reference_id:data.user.id,"allowed_payment_method_types[0]":"card","payment_intent_data[setup_future_usage]":"off_session","line_items[0][price_data][currency]":"cad","line_items[0][price_data][product]":r.stripe_product_id,"line_items[0][price_data][unit_amount]":String(amount),"line_items[0][quantity]":"1",success_url:SITE+"/learning.html?installment_session={CHECKOUT_SESSION_ID}",cancel_url:SITE+"/learning.html?installment_cancelled=1","custom_text[submit][message]":"Three interest-free payments at regular price. No promo codes. Today: CAD "+(amount/100).toFixed(2)+". Next month: CAD "+(amount/100).toFixed(2)+". Final month: CAD "+((r.total_cents-2*amount)/100).toFixed(2)+". Automatic payments stop after the third payment. Access pauses after "+settings.data.grace_hours+" hours overdue."};
 for(const [k,v] of Object.entries(metadata)){fields["metadata["+k+"]"]=v;fields["payment_intent_data[metadata]["+k+"]"]=v;}
 const s=await stripe("/checkout/sessions",fields,"neo-installment-checkout:"+plan);
 if(s.mode!=="payment"||s.livemode!==LIVEMODE||s.currency!=="cad"||s.amount_subtotal!==amount||s.total_details?.amount_discount!==0||s.allow_promotion_codes===true||s.amount_total!==amount||!/^cs_(live|test)_[A-Za-z0-9]+$/.test(s.id)||!s.url?.startsWith("https://checkout.stripe.com/"))throw Error("Unexpected session");
 const bind=await db.from("website_installment_plans").update({stripe_checkout_session_id:s.id}).eq("id",plan).eq("plan_status","pending").is("stripe_checkout_session_id",null).select("id").single();
 if(bind.error)throw Error("Session bind failed");
 return json({checkout_url:s.url,plan_id:plan,environment:LIVE_MODE?"production":"staging"});
 }catch(e){console.error("installment checkout session error",String(e));
 // A network timeout may hide an already-created Checkout session. Preserve the
 // reservation for manual reconciliation; never attempt another charge blindly.
 await db.from("website_installment_plans").update({plan_status:"needs_review"}).eq("id",plan).eq("plan_status","pending");
 return json({error:"Checkout could not be established; contact support before trying again"},503);
 }
 }catch(e){console.error("installment checkout error",String(e));return json({error:"Checkout unavailable"},503)}
});
