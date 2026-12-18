import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installmentPortal } from '../website-installments.js';
import { tierCanCheckout,isStripeCheckoutUrl } from '../mcq-plans-access.js';

class Element {
 children=[]; handlers={}; hidden=false;
 append(...nodes){this.children.push(...nodes)}
 replaceChildren(){this.children=[]}
 addEventListener(type,fn){this.handlers[type]=fn}
 close(){this.open=false}
 showModal(){this.open=true}
}
for(const [package_key,total_cents] of Object.entries({simulator:70000,executive:100000,ultra:130000,ultimate:180000,osce:180000})){
 test('Portal consent and reset with simulated DOM and API '+package_key,async t=>{
 const elements=new Map();
 function el(id){if(!elements.has(id))elements.set(id,new Element());return elements.get(id)}
 const amount=Math.floor(total_cents/3);
 const pkg={package_key,total_cents,installment_cents:[amount,amount,total_cents-2*amount]};
 const session={access_token:'test',user:{id:'student'}};
 const assignments=[],requests=[];
 let release;
 const globals={document:{getElementById:el,createElement:()=>new Element()},location:{assign:u=>assignments.push(u)},fetch:async(url,options)=>{
 if(url.endsWith('-admin'))return new Response(null,{status:403});
 if(url.endsWith('-status'))return Response.json({plans:[],packages:[pkg],grace_hours:72,checkout_enabled:true});
 requests.push(JSON.parse(options.body));
 if(requests.length===2)await new Promise(resolve=>{release=resolve});
 return Response.json({checkout_url:'https://checkout.stripe.com/test'})}};
 for(const [key,value] of Object.entries(globals)){
 const old=globalThis[key];globalThis[key]=value;t.after(()=>{if(old===undefined)delete globalThis[key];else globalThis[key]=old});
 }
 const portal=installmentPortal({config:{SUPABASE_URL:'https://example.invalid'},getSession:()=>session,getEntitlements:()=>({checkout:{mcq:{initial_tiers:{[package_key]:true}}}}),tierCanCheckout,isStripeCheckoutUrl});
 await portal.load();
 const card=el('installment-plans').children[0];
 assert.match(card.children.at(-2).textContent,/NEO15/);
 const submit=el('installment-submit'),agree=el('installment-agree');
 card.children.at(-1).handlers.click();
 assert.match(el('installment-quote').textContent,/72 hours/);
 assert.equal(submit.disabled,true);
 await submit.handlers.click();assert.equal(requests.length,0);
 agree.checked=true;agree.handlers.change();await submit.handlers.click();
 assert.deepEqual(requests,[{package_key,quoted_total_cents:total_cents,quoted_grace_hours:72,accept_three_payments:true}]);
 assert.deepEqual(assignments,['https://checkout.stripe.com/test']);
 const pending=submit.handlers.click();portal.reset();release();await pending;
 assert.equal(assignments.length,1);assert.equal(el('installment-consent').open,false);
 assert.equal(el('installment-payments').hidden,true);
 });
}