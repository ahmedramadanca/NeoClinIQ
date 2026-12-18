import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
const base=new URL('../supabase/functions/website-create-checkout/',import.meta.url);
const source=stripTypeScriptTypes(readFileSync(new URL('index.ts',base),'utf8')).replace(/^import [\s\S]*?;$/gm,'');
const helpers={...await import(new URL('website-ga4.ts',base)),...await import(new URL('website-neo15.ts',base))};
for(const [tier,amount] of Object.entries({simulator:70000,executive:100000,ultra:130000,ultimate:180000,osce:180000})){
 for(const mode of ['normal','blocked','promo','promoBlocked','extension']){
 test('Full checkout with simulated services '+tier+' '+mode,async()=>{
 const promo=mode.startsWith('promo'),blocked=mode.toLowerCase().includes('blocked'),ext=mode==='extension';
 const program=tier==='osce'?'osce':'mcq';
 const calls=[];let post=0,handler;
 const db={auth:{getUser:()=>({data:{user:{id:'test'}}})},from:()=>db,select:()=>db,eq:()=>db,maybeSingle:()=>({data:ext?{active:true,expires_at:null}:null}),
 rpc:(name,args)=>{calls.push(name);return {data:({
 website_mcq_initial_checkout_blocked:false,website_mcq_tier_extension_cycle:'12345678-1111-2222-3333-123456789abc',
 website_mcq_tier_price:{price_id:'price_test',product_id:'prod_test',amount_cents:amount},
 website_guard_full_checkout:!blocked,reserve_website_neo15:{status:'reserved',reservation_id:'reserve'},
 bind_website_neo15:true,release_website_neo15:true})[name]}}};
 const env={SUPABASE_URL:'https://aflbijopgdiewczhtvzf.supabase.co',WEBSITE_STRIPE_TEST_MODE:'true',STRIPE_TEST_NEO15_PROMOTION_ID:'promo',STRIPE_TEST_NEO15_COUPON_ID:'coupon'};
 const deno={env:{get:k=>env[k]??'price_test'},serve:f=>handler=f};
 const stripe=async(url,opts)=>{
 if(url.includes('/prices/'))return Response.json({id:'price_test',product:'prod_test',active:true,type:'one_time',recurring:null,livemode:false,currency:'cad',unit_amount:amount});
 if(url.includes('/promotion_codes/'))return Response.json({id:'promo',coupon:'coupon',code:'NEO15',active:true,livemode:false,max_redemptions:372,times_redeemed:0,expires_at:Math.floor(Date.now()/1000)+3600});
 if(url.includes('/coupons/'))return Response.json({id:'coupon',valid:true,livemode:false,max_redemptions:372,percent_off:15});
 post++;
 const discount=new URLSearchParams(opts.body).has('discounts[0][promotion_code]')?amount*.15:0;
 return Response.json({id:'cs_test_12345678901234567890',url:'https://checkout.stripe.com/test',currency:'cad',livemode:false,amount_subtotal:amount,amount_total:amount-discount,total_details:{amount_discount:discount}})};
 new Function('Deno','createClient','fetch',...Object.keys(helpers),source)(deno,()=>db,stripe,...Object.values(helpers));
 const response=await handler(new Request('https://example.invalid',{method:'POST',headers:{Authorization:'Bearer test',Origin:'https://neocliniq.maplecanadaramadan.ca'},body:JSON.stringify({program,purchaseType:ext?'extension':'initial',tier:program==='mcq'?tier:undefined,promotionCode:promo?'NEO15':undefined})}));
 const unavailable=promo&&tier==='executive';
 assert.equal(response.status,unavailable?503:blocked?409:200,await response.text());
 assert.equal(post,blocked||unavailable?0:1);
 assert.equal(calls.includes('website_guard_full_checkout'),!ext&&!unavailable);
 assert.equal(calls.includes('release_website_neo15'),blocked&&promo&&!unavailable);
 });
 }
}