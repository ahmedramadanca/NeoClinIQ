import {STAGING_URL,STAGING_PUBLISHABLE_KEY} from '../lulu-public.mjs';
import {cad,validateLedger,scenario,financialFields} from './finance.mjs?v=20261217-29';
const $=id=>document.getElementById(id);
let ledger=null,autoLock=null,activeController=null,requestVersion=0;
function status(message,kind='note'){$('status').textContent=message;$('status').className=kind}
function cell(tr,value,heading=false){const el=document.createElement(heading?'th':'td');el.textContent=value;if(heading)el.scope='row';tr.append(el)}
function lock(message='Dashboard locked. Sign in to view the private ledger.'){
 requestVersion++;activeController?.abort();activeController=null;clearTimeout(autoLock);ledger=null;$('rows').replaceChildren();$('totals').replaceChildren();$('product').replaceChildren();
 for(const id of ['verified','retail','print','creator','bundle','scenario-price','scenario-print','scenario-fee','scenario-profit','scenario-margin','scenario-month','scenario-year'])$(id).textContent='';
 $('password').value='';$('dashboard').hidden=true;$('login-panel').hidden=false;$('signin').disabled=false;status(message);
}
function number(id,min,max){const n=Number($(id).value);return Number.isFinite(n)?Math.max(min,Math.min(max,n)):min}
function update(){
 if(!ledger)return;
 const product=$('product').value==='bundle'?ledger.totals:ledger.items.find(r=>r.sku===$('product').value);
 if(!product)return;
 const p=scenario(product,{quantity:Math.trunc(number('quantity',0,10000)),discount:number('discount',0,100),shippingCost:Math.round(number('shipping-cost',0,1000)*100),shippingCharge:Math.round(number('shipping-charge',0,1000)*100),rate:number('fee-rate',0,20),fixed:Math.round(number('fee-fixed',0,10)*100),fulfilment:Math.round(number('fulfilment',0,100)*100)});
 for(const [id,value] of Object.entries({'scenario-price':cad(p.price),'scenario-print':cad(p.printing),'scenario-fee':cad(p.payment),'scenario-profit':cad(p.profit),'scenario-margin':p.margin===null?'N/A':p.margin.toFixed(1)+'%','scenario-month':cad(p.month),'scenario-year':cad(p.year)}))$(id).textContent=value;
}
function display(data){
 ledger=validateLedger(data);
 if(ledger.items.length!==29)throw Error('Incomplete combined MCQ and OSCE catalogue.');
 for(const r of ledger.items){const tr=document.createElement('tr');cell(tr,r.sku.split('-')[0].toUpperCase()+' '+r.volume+' · '+r.title,true);for(const k of financialFields)cell(tr,cad(r[k]));$('rows').append(tr)}
 const tr=document.createElement('tr');cell(tr,'All 29 volumes',true);for(const k of financialFields)cell(tr,cad(ledger.totals[k]));$('totals').append(tr);
 for(const [id,key] of [['retail','list_price_cents'],['print','print_cost_cents'],['creator','creator_revenue_cents']])$(id).textContent=cad(ledger.totals[key]);
 $('bundle').textContent=cad(ledger.bundle);$('verified').textContent='Verified Lulu project snapshot: '+ledger.items[0].verified_on+' · CAD · Session auto-locks after 10 minutes';
 $('product').append(new Option('Complete 29-volume set','bundle'));for(const r of ledger.items)$('product').append(new Option(r.sku.split('-')[0].toUpperCase()+' '+r.volume+' · '+r.title,r.sku));
 $('login-panel').hidden=true;$('dashboard').hidden=false;update();autoLock=setTimeout(()=>lock('Session expired. Sign in again.'),600000);
}
$('login').addEventListener('submit',async e=>{
 e.preventDefault();if($('signin').disabled)return;const version=++requestVersion;
 const email=$('email').value.trim(),password=$('password').value;$('password').value='';$('signin').disabled=true;status('Verifying administrator account…');
 activeController=new AbortController();const signal=activeController.signal;const timer=setTimeout(()=>activeController?.abort(),30000);
 try{
  const ar=await fetch(STAGING_URL+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:STAGING_PUBLISHABLE_KEY,'Content-Type':'application/json'},body:JSON.stringify({email,password}),cache:'no-store',signal});
  if(!ar.ok){const failure=await ar.json().catch(()=>({}));throw Error(ar.status===429?'Too many sign-in attempts. Wait before trying again.':failure.error_code==='invalid_credentials'?'Staging email or password is incorrect. Use the staging account, not the production or Supabase dashboard password. Use the email sign-in link if you have forgotten your staging password.':'Unable to sign in to staging. Please try again.');}
  const session=await ar.json();if(!session.access_token)throw Error('Sign-in failed.');
  await unlock(session.access_token,version,signal);
 }catch(err){if(version!==requestVersion)return;lock();status(err.name==='AbortError'?'Request timed out. Please try again.':err.message||'Unable to unlock dashboard.','error')}finally{clearTimeout(timer);if(version===requestVersion){activeController=null;$('signin').disabled=false;}}
});
async function unlock(token,version,signal){
 try{
 const rr=await fetch(STAGING_URL+'/functions/v1/website-bookstore-sandbox',{method:'POST',headers:{apikey:STAGING_PUBLISHABLE_KEY,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({action:'catalog_costs_v3'}),cache:'no-store',signal});
  if(!rr.ok)throw Error(rr.status===403?'This account is not authorized to view the financial ledger.':'Verified ledger unavailable. Please try again.');
  const data=await rr.json();if(version!==requestVersion)return;
  display(data);
 }finally{
  // Revoke the session after any authorization attempt; never persist tokens.
  fetch(STAGING_URL+'/auth/v1/logout?scope=local',{method:'POST',headers:{apikey:STAGING_PUBLISHABLE_KEY,Authorization:'Bearer '+token},cache:'no-store'}).catch(()=>{});
 }
}
let nextLinkAt=0;
$('email-link').addEventListener('click',async()=>{
 const email=$('email');if(!email.reportValidity()||Date.now()<nextLinkAt||$('signin').disabled)return;
 $('email-link').disabled=true;nextLinkAt=Date.now()+60000;
 try{
  const redirect=location.origin+'/bookstore/admin/';
  const r=await fetch(STAGING_URL+'/auth/v1/otp?redirect_to='+encodeURIComponent(redirect),{method:'POST',headers:{apikey:STAGING_PUBLISHABLE_KEY,'Content-Type':'application/json'},body:JSON.stringify({email:email.value.trim(),create_user:false}),cache:'no-store',signal:AbortSignal.timeout(30000)});
  if(r.status===429)status('Too many email-link requests. Wait before retrying.','error');
  else if(r.status>=500)status('Email delivery is unavailable. Try again later or use your staging password.','error');
  else status('If this email is eligible, check your inbox for a one-time NeoClinIQ staging sign-in link. Open it to unlock the financial dashboard.');
 }catch{status('Unable to request a sign-in link. Try again later.','error')}
 finally{setTimeout(()=>$('email-link').disabled=false,Math.max(0,nextLinkAt-Date.now()));}
});
async function handleCallback(){
 const hash=new URLSearchParams(location.hash.slice(1));
 const token=hash.get('access_token'),type=hash.get('type'),hasAuth=hash.has('access_token')||hash.has('refresh_token')||hash.has('error');
 if(!hasAuth)return;
 history.replaceState(null,'',location.pathname+location.search);
 if(!token||type!=='magiclink'){status('Sign-in link was invalid or expired. Request a new link.','error');return;}
 const version=++requestVersion;activeController=new AbortController();const signal=activeController.signal;
 $('signin').disabled=true;status('Verifying administrator account…');
 const timer=setTimeout(()=>activeController?.abort(),30000);
 try{await unlock(token,version,signal);}
 catch(err){if(version!==requestVersion)return;lock();status(err.name==='AbortError'?'Request timed out. Please request a new link.':err.message||'Unable to unlock dashboard.','error')}
 finally{clearTimeout(timer);if(version===requestVersion){activeController=null;$('signin').disabled=false;}}
}
$('lock').addEventListener('click',()=>lock());for(const id of ['product','quantity','discount','shipping-cost','shipping-charge','fee-rate','fee-fixed','fulfilment'])$(id).addEventListener('input',update);
window.addEventListener('pagehide',()=>lock());window.addEventListener('pageshow',e=>{if(e.persisted)lock()});

handleCallback();
