import {createClient} from "npm:@supabase/supabase-js@2.89.0";
const url=Deno.env.get("SUPABASE_URL")||"",key=Deno.env.get("STRIPE_SECRET_KEY")||"",service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
const sha=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),v=>v.toString(16).padStart(2,"0")).join("");
Deno.serve(async req=>{
if(url!=="https://aflbijopgdiewczhtvzf.supabase.co"||!/^(sk|rk)_test_/.test(key)||req.method!=="POST"||await sha(req.headers.get("x-test-token")||"")!=="__STAGING_VAULT_TOKEN_SHA256__")return new Response("Forbidden",{status:403});
const db=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
try{
const r=await fetch(url+"/functions/v1/website-installment-dispatch",{method:"POST",headers:{Authorization:"Bearer "+service,"Content-Type":"application/json"},body:"{}"});return Response.json({status:r.status,result:await r.json()});}catch{return Response.json({error:"Dispatch failed"},{status:503})}});