// Isolated, temporary, test-only harness. Reject every live key and project.
const key=Deno.env.get("STRIPE_SECRET_KEY")||"";
const stage=Deno.env.get("SUPABASE_URL")==="https://aflbijopgdiewczhtvzf.supabase.co";
const expectedHash="__HASH__";
async function stripe(path:string, data?:Record<string,string>, requestKey?:string){
 const response=await fetch("https://api.stripe.com/v1"+path,{method:data?"POST":"GET",headers:{Authorization:"Bearer "+key,"Stripe-Version":"2026-11-18.endive",...(data?{"Content-Type":"application/x-www-form-urlencoded"}:{}),...(requestKey?{"Idempotency-Key":requestKey}:{})},body:data?new URLSearchParams(data):undefined,signal:AbortSignal.timeout(12000)});
 const result=await response.json();if(!response.ok) throw Error(path.split("?")[0]+": "+(result?.error?.code||result?.error?.type||response.status)+" "+String(result?.error?.message||"").slice(0,240));
 if(result.livemode===true)throw Error("Live result rejected");return result;
}
const now=Math.floor(Date.now()/1000);
function nextMonth(s:number){const x=new Date(s*1000); const day=x.getUTCDate();x.setUTCDate(1);x.setUTCMonth(x.getUTCMonth()+1);const max=new Date(Date.UTC(x.getUTCFullYear(),x.getUTCMonth()+1,0)).getUTCDate();x.setUTCDate(Math.min(day,max));return Math.floor(x.getTime()/1000)}
Deno.serve(async(req)=>{
 if(!stage||!/^(sk|rk)_test_/.test(key)||req.method!=="POST")return new Response("Unavailable",{status:403});
 const auth=req.headers.get("x-test-token")||"";
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(auth))),x=>x.toString(16).padStart(2,"0")).join("");
 if(hash!==expectedHash)return new Response("Forbidden",{status:403});
 try{
  const args=await req.json();
  const offers:Record<string,[number,string,string]>={simulator:[23333,"price_1Unu8VJcwpCPYZ6lJVWxMJP0","price_1Unu8cJcwpCPYZ6lA87hieOc"],executive:[33333,"price_1Unu8fJcwpCPYZ6lPR2DJ0D1","price_1Unu8mJcwpCPYZ6lIzGq5oyz"],ultra:[43333,"price_1Unu8pJcwpCPYZ6lh1WXtLi2","price_1Unu8rJcwpCPYZ6lwHVTq9tP"],ultimate:[60000,"price_1Unu8uJcwpCPYZ6lLXHdPlV7","price_1Unu8uJcwpCPYZ6lLXHdPlV7"],osce:[60000,"price_1Unu8xJcwpCPYZ6lrw38eeBj","price_1Unu8xJcwpCPYZ6lrw38eeBj"]};
  if(!Object.hasOwn(offers,args.package))throw Error("Invalid package");
  const [amount,basePrice,finalPrice]=offers[args.package];
  const tag="neo-inst-qa-20261218-v3-"+args.package;
  const account=await stripe("/account");if(account.id!=="acct_1UIbocJcwpCPYZ6l")throw Error("Wrong Stripe account");
  if(args.action==="create"){
   const clock=await stripe("/test_helpers/test_clocks",{frozen_time:String(now),name:"NeoClinIQ installment QA (test only)"},tag+"-clock");
   const customer=await stripe("/customers",{name:"NeoClinIQ installment QA synthetic customer",test_clock:clock.id,"metadata[purpose]":tag},tag+"-customer");
   const pm=await stripe("/payment_methods/pm_card_visa/attach",{customer:customer.id},tag+"-pm");
   await stripe("/customers/"+customer.id,{"invoice_settings[default_payment_method]":pm.id},tag+"-default");
   const first=await stripe("/payment_intents",{customer:customer.id,payment_method:pm.id,amount:String(amount),currency:"cad",confirm:"true",off_session:"true","metadata[purpose]":tag},tag+"-first");
   if(first.status!=="succeeded"||first.amount_received!==amount)throw Error("First test payment not successful");
   const start=nextMonth(clock.frozen_time), second=nextMonth(start),end=nextMonth(second);
   const sched=await stripe("/subscription_schedules",{customer:customer.id,start_date:String(start),end_behavior:"cancel","default_settings[collection_method]":"charge_automatically","phases[0][items][0][price]":basePrice,"phases[0][items][0][quantity]":"1","phases[0][end_date]":String(second),"phases[0][proration_behavior]":"none","phases[1][items][0][price]":finalPrice,"phases[1][items][0][quantity]":"1","phases[1][end_date]":String(end),"phases[1][proration_behavior]":"none","metadata[purpose]":tag},tag+"-schedule");
   return Response.json({ok:true,clock:clock.id,customer:customer.id,schedule:sched.id,firstPayment:{status:first.status,amount:first.amount_received,currency:first.currency},scheduleStatus:sched.status,behavior:sched.end_behavior,phases:sched.phases.map((p:any)=>({start:p.start_date,end:p.end_date,items:p.items.map((i:any)=>({price:i.price,quantity:i.quantity}))})),start,second,end});
  }
  if(!["inspect","advance"].includes(args.action)||!/^sub_sched_/.test(args.schedule||""))throw Error("Invalid action");
  const sched=await stripe("/subscription_schedules/"+encodeURIComponent(args.schedule));
  if(sched.metadata?.purpose!==tag)throw Error("Not QA");
  const customer=await stripe("/customers/"+encodeURIComponent(sched.customer));
  const clock=await stripe("/test_helpers/test_clocks/"+encodeURIComponent(customer.test_clock));
  if(args.action==="advance"){
   const target=Number(args.target);if(!Number.isSafeInteger(target)||target<=clock.frozen_time||target>sched.phases.at(-1).end_date+86400*2)throw Error("Invalid target");
   const advanced=await stripe("/test_helpers/test_clocks/"+clock.id+"/advance",{frozen_time:String(target)},tag+"-advance-"+target);
   return Response.json({ok:true,status:advanced.status,target});
  }
  const invoices=await stripe("/invoices?customer="+encodeURIComponent(customer.id)+"&limit=10");
  return Response.json({ok:true,scheduleStatus:sched.status,clockStatus:clock.status,frozenTime:clock.frozen_time,invoices:invoices.data.map((i:any)=>({id:i.id,status:i.status,total:i.total,amount_paid:i.amount_paid,period_start:i.period_start,period_end:i.period_end,currency:i.currency})),hasMore:invoices.has_more});
 }catch(e){return Response.json({ok:false,error:String(e instanceof Error?e.message:e).slice(0,350)},{status:500})}
});
