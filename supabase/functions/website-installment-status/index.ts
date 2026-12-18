import { createClient } from "npm:@supabase/supabase-js@2.89.0";
const SITE="https://neocliniq.maplecanadaramadan.ca";
const URL=Deno.env.get("SUPABASE_URL")||"";
const anon=Deno.env.get("SUPABASE_ANON_KEY")||"";
const service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
const cors={"Access-Control-Allow-Origin":SITE,"Access-Control-Allow-Headers":"authorization,apikey,content-type,x-client-info","Access-Control-Allow-Methods":"GET,OPTIONS","Cache-Control":"no-store","Vary":"Origin"};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:cors});
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
 if(req.method!=="GET")return json({error:"Method not allowed"},405);
 if(req.headers.get("origin")&&req.headers.get("origin")!==SITE)return json({error:"Forbidden"},403);
 if(URL!=="https://aflbijopgdiewczhtvzf.supabase.co"||!anon||!service)return json({error:"Unavailable"},503);
 const token=req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
 if(!token)return json({error:"Sign in required"},401);
 try{
  const auth=createClient(URL,anon,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data,error}=await auth.auth.getUser(token);
  if(error||!data.user||data.user.is_anonymous)return json({error:"Sign in required"},401);
  const db=createClient(URL,service,{auth:{persistSession:false,autoRefreshToken:false}});
  const [catalog,settings,status]=await Promise.all([
   db.from("website_installment_price_registry").select("package_key,total_cents,access_calendar_months,access_weeks").order("total_cents"),
   db.from("website_installment_settings").select("grace_hours,checkout_enabled").eq("singleton",true).single(),
   db.rpc("website_installment_status_for_user",{p_user_id:data.user.id})
  ]);
  if(catalog.error||settings.error||status.error)return json({error:"Status unavailable"},503);
  return json({environment:"staging",checkout_enabled:false,grace_hours:settings.data.grace_hours,packages:catalog.data.map(p=>({...p,installment_cents:[Math.floor(p.total_cents/3),Math.floor(p.total_cents/3),p.total_cents-2*Math.floor(p.total_cents/3)]})),plans:status.data});
 }catch{return json({error:"Status unavailable"},503)}
});
