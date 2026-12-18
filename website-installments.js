// Additive portal component. It stays hidden if the authenticated status service
// is unavailable. Full-price checkout code is not replaced.
export function installmentPortal({config,getSession,getEntitlements,isStripeCheckoutUrl,tierCanCheckout}){
 const $=id=>document.getElementById(id), root=$("installment-payments"), list=$("installment-plans"), summary=$("installment-student-summary"), dialog=$("installment-consent"), consent=$("installment-agree"), submit=$("installment-submit"), message=$("installment-status");
 const names={simulator:"MCQ Simulator",executive:"MCQ SI Executive",ultra:"MCQ SI Ultra",ultimate:"MCQ SI Ultimate",osce:"SI OSCE Tutor"};
 const states={active:"Active",grace_period:"Payment overdue — grace period",suspended:"Access paused",expired:"Access ended",fully_paid:"Fully paid",awaiting_first_payment:"Awaiting payment",review:"Payment under review"};
 const money=c=>new Intl.NumberFormat("en-CA",{style:"currency",currency:"CAD"}).format(c/100);
 const date=v=>v?new Intl.DateTimeFormat("en-CA",{dateStyle:"medium",timeStyle:"short",timeZone:"America/Toronto"}).format(new Date(v))+" ET":"Not scheduled";
 const feedback=nodeFeedback();
 function nodeFeedback(){
 const el=document.createElement("p");el.setAttribute("role","alert");el.hidden=true;submit.parentElement.before(el);return el;
 }
 let seq=0,selected=null,quote=null,busy=false;
 const admin=$("installment-admin"), adminReport=$("installment-admin-report"),adminStatus=$("installment-admin-status");
 async function adminLoad(s,check,update){
 if(!admin)return;
 try{
 const r=await fetch(config.SUPABASE_URL+"/functions/v1/website-installment-admin",{method:update?"POST":"GET",headers:{...headers(s),"Content-Type":"application/json"},body:update?JSON.stringify(update):undefined,cache:"no-store"});
 if(check!==seq||getSession()?.user.id!==s.user.id)return;
 if(!r.ok){if(!update)admin.hidden=true;else adminStatus.textContent="Grace period not changed.";return;}
 const data=await r.json();admin.hidden=false;$("installment-admin-grace").value=data.settings.grace_hours;adminReport.replaceChildren();
 const table=node("table","");const head=node("tr","");for(const label of ["Package","Student ID","Paid","Outstanding","Status"])head.append(node("th",label));table.append(head);
 for(const p of data.plans){const paid=p.website_installment_invoices.filter(i=>i.paid_at).reduce((sum,i)=>sum+i.expected_cents,0);const tr=node("tr","");for(const v of [names[p.package_key],p.user_id,money(paid),money(p.total_cents-paid),p.risk_hold?"Review":p.plan_status])tr.append(node("td",String(v)));table.append(tr);}
 adminReport.append(node("p","Outstanding notification jobs: "+data.queue.length),table);adminStatus.textContent=update?"Grace period saved.":"";
 }catch{if(update)adminStatus.textContent="Could not save grace period.";}
 }
 $("installment-admin-form")?.addEventListener("submit",e=>{e.preventDefault();const s=getSession();if(s)void adminLoad(s,seq,{grace_hours:Number($("installment-admin-grace").value)});});
 const node=(tag,text,cl)=>{const e=document.createElement(tag);e.textContent=text;if(cl)e.className=cl;return e;};
 const headers=s=>({Authorization:"Bearer "+s.access_token,apikey:config.SUPABASE_PUBLISHABLE_KEY});
 function reset(){seq++;selected=null;quote=null;root.hidden=true;if(admin)admin.hidden=true;list.replaceChildren();summary.replaceChildren();message.textContent="";if(dialog.open)dialog.close();}
 async function load(){
 const s=getSession(),check=++seq;if(!s)return reset();
 try{
 const r=await fetch(config.SUPABASE_URL+"/functions/v1/website-installment-status",{headers:headers(s),cache:"no-store"});
 if(!r.ok)throw Error("Unavailable");const data=await r.json();
 if(check!==seq||s.user.id!==getSession()?.user?.id)return;
 if(!Array.isArray(data.packages)||!Array.isArray(data.plans))throw Error("Invalid payment state");
 if(dialog.open)dialog.close();selected=null;quote=data;void adminLoad(s,check);list.replaceChildren();summary.replaceChildren();message.textContent="";
 for(const p of data.plans){const card=node("article","","mcq-plan");card.append(node("h3",names[p.package_key]||"Payment plan"),node("p",states[p.access_state]||"Status unavailable","status"),node("p",p.installments_paid+" of 3 payments completed"),node("p","Paid: "+money(p.paid_cents)+" · Remaining: "+money(p.outstanding_cents)),node("p","Next payment: "+date(p.next_due_at)),node("p","Original access expiry: "+date(p.access_expires_at)));if(p.grace_deadline)card.append(node("p","Grace deadline: "+date(p.grace_deadline)));if(["grace_period","suspended","review"].includes(p.access_state)){const a=node("a",p.recovery_url?"Update payment / Pay overdue installment":"Contact payment support","btn secondary");a.href="/support/";if(p.recovery_url){try{const u=new URL(p.recovery_url);if(u.protocol==="https:"&&u.hostname==="invoice.stripe.com")a.href=u.href;}catch{}}card.append(a);}summary.append(card);}
 if(data.checkout_enabled===true)for(const p of data.packages){
 if(!Object.hasOwn(names,p.package_key)||!Array.isArray(p.installment_cents)||p.installment_cents.length!==3)continue;
 const mcq=p.package_key!=="osce";
 const available=mcq?tierCanCheckout(getEntitlements(),p.package_key):!$("osce-initial").hidden;
 if(!available)continue;
 const card=node("article","","mcq-plan");card.append(node("h3",names[p.package_key]),node("p",money(p.installment_cents[0])+" today","price"),node("p","Month 2: "+money(p.installment_cents[1])+" · Month 3: "+money(p.installment_cents[2])),node("p","Total "+money(p.total_cents)+" · No interest"),node("p","NEO15 applies only to eligible full payments."));
 const b=node("button","Pay in 3 installments","btn secondary");b.type="button";b.addEventListener("click",()=>{selected=p;feedback.hidden=true;consent.checked=false;submit.disabled=true;$("installment-quote").textContent=names[p.package_key]+": "+p.installment_cents.map(money).join(" then ")+". Regular price. No promo codes. Access pauses after "+quote.grace_hours+" hours overdue. No further installments after the third payment. Existing course duration is unchanged.";dialog.showModal();});card.append(b);list.append(card);
 }
 root.hidden=!list.children.length&&!summary.children.length;
 }catch{if(check===seq)reset();}
 }
 consent.addEventListener("change",()=>{submit.disabled=!consent.checked||busy;});
 submit.addEventListener("click",async()=>{if(!selected||!consent.checked||busy||!quote?.checkout_enabled)return;const s=getSession();if(!s){feedback.hidden=false;feedback.textContent="Please sign in again to continue.";return;}const check=seq;busy=true;submit.disabled=true;feedback.hidden=false;feedback.textContent="Opening secure Stripe checkout…";
 try{
 const r=await fetch(config.SUPABASE_URL+"/functions/v1/website-installment-checkout",{method:"POST",headers:{...headers(s),"Content-Type":"application/json"},body:JSON.stringify({package_key:selected.package_key,accept_three_payments:true,quoted_total_cents:selected.total_cents,quoted_grace_hours:quote.grace_hours})});const result=await r.json();if(!r.ok)throw Error(result.error||"Checkout unavailable");if(check!==seq)return;if(getSession()?.user.id!==s.user.id||!isStripeCheckoutUrl(result.checkout_url))throw Error("Checkout verification failed");location.assign(result.checkout_url);
 }catch(e){if(check!==seq)return;feedback.hidden=false;feedback.textContent=String(e.message||"Checkout unavailable");message.textContent=feedback.textContent;}finally{busy=false;submit.disabled=!consent.checked;}
 });
 return {reset,load};
}
