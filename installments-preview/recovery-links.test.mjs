import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
const source=readFileSync(new URL('../supabase/functions/website-installment-status/index.ts',import.meta.url),'utf8').replace(/^import .*\n/,'');
async function check(state,changes={},missing=false){
 let handler, calls=0;
 const Deno={env:{get:k=>k==='SUPABASE_URL'?'https://aflbijopgdiewczhtvzf.supabase.co':k==='STRIPE_SECRET_KEY'?'rk_test_fixture':'fixture'},serve:h=>handler=h};
 const db={auth:{getUser:async()=>({data:{user:{id:'owner',app_metadata:{installment_qa:true}}}})},rpc:async()=>({data:[{plan_id:'plan',access_state:state}]}),from:table=>{
 const q={select:()=>q,eq:()=>q,is:()=>q,order:()=>table.endsWith('registry')?{data:[]}:q,limit:()=>q,single:async()=>({data:{stripe_customer_id:'cus_fixture',grace_hours:72}}),maybeSingle:async()=>({data:{installment_number:3,stripe_invoice_id:missing&&!calls?null:'in_fixture',expected_cents:23334}})};return q}};
 const fetch=async url=>{if(url.endsWith('/website-installment-reconcile')){calls++;return Response.json({})}
 return Response.json({id:'in_fixture',customer:'cus_fixture',livemode:false,status:'open',currency:'cad',amount_due:23334,hosted_invoice_url:'https://invoice.stripe.com/example',...changes})};
 Function('Deno','createClient','fetch',stripTypeScriptTypes(source))(Deno,()=>db,fetch);
 const response=await handler(new Request('https://example.invalid',{headers:{authorization:'Bearer fixture'}}));
 assert.equal(response.status,200);return [(await response.json()).plans[0].recovery_url,calls]
}
test('overdue owner gets hosted invoice',async()=>assert.deepEqual(await check('grace_period'),['https://invoice.stripe.com/example',0]));
test('missing final invoice prepares once and reloads',async()=>assert.deepEqual(await check('suspended',{},true),['https://invoice.stripe.com/example',1]));
test('paid owner does not trigger recovery',async()=>assert.deepEqual(await check('fully_paid',{},true),[undefined,0]));
for(const change of [{customer:'other'},{livemode:true},{id:'in_wrong'},{status:'paid'},{currency:'usd'},{amount_due:23335},{hosted_invoice_url:'https://invoice.stripe.com.example.invalid/'},{hosted_invoice_url:'http://invoice.stripe.com/example'}])
 test('reject '+JSON.stringify(change),async()=>assert.equal((await check('suspended',change))[0],undefined));
