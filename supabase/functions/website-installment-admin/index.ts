// Staging-only admin endpoint. Admit only an explicitly provisioned QA administrator.
import {createClient} from "npm:@supabase/supabase-js@2.89.0";
const URL=Deno.env.get("SUPABASE_URL")||"",anon=Deno.env.get("SUPABASE_ANON_KEY")||"",service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
const site="https://neocliniq.maplecanadaramadan.ca",headers={"Access-Control-Allow-Origin":site,"Access-Control-Allow-Headers":"authorization,apikey,content-type,x-client-info","Access-Control-Allow-Methods":"GET,POST,OPTIONS","Cache-Control":"no-store","Vary":"Origin"};
const json=(b:unknown,status=200)=>Response.json(b,{status,headers});
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(!["GET","POST"].includes(req.method))return json({error:"Method not allowed"},405);
 if(URL!=="https://aflbijopgdiewczhtvzf.supabase.co"||!anon||!service)return json({error:"Unavailable"},503);
 if(req.headers.get("origin")&&req.headers.get("origin")!==site)return json({error:"Forbidden"},403);
 const token=req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];if(!token)return json({error:"Sign in required"},401);
 const auth=createClient(URL,anon,{auth:{persistSession:false,autoRefreshToken:false}});const u=await auth.auth.getUser(token);
 if(u.error||!u.data.user||u.data.user.is_anonymous)return json({error:"Sign in required"},401);
 if(u.data.user.app_metadata?.installment_admin_qa!==true||!u.data.user.email_confirmed_at)return json({error:"Forbidden"},403);
 const db=createClient(URL,service,{auth:{persistSession:false,autoRefreshToken:false}});
 try{
 if(req.method==="POST"){
  const b=await req.json();if(!Number.isInteger(b.grace_hours)||b.grace_hours<24||b.grace_hours>336)return json({error:"Invalid grace period"},400);
  const change=await db.rpc("website_installment_set_grace",{p_hours:b.grace_hours});if(change.error)throw Error("Grace update failed");
 }
 const [settings,plans,queue]=await Promise.all([db.from("website_installment_settings").select("grace_hours,checkout_enabled").eq("singleton",true).single(),db.from("website_installment_plans").select("id,user_id,package_key,total_cents,plan_status,risk_hold,access_expires_at,created_at,website_installment_invoices(installment_number,expected_cents,due_at,paid_at)").order("created_at",{ascending:false}).limit(100),db.from("website_installment_notification_outbox").select("kind,sent_at,attempts,last_error").is("sent_at",null).limit(100)]);
 if(settings.error||plans.error||queue.error)throw Error("Admin report unavailable");
 return json({environment:"staging",settings:settings.data,plans:plans.data,queue:queue.data});
 }catch{return json({error:"Admin report unavailable"},503)}
});
