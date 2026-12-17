const int=x=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0;
const FIELDS=['list_price_cents','print_cost_cents','creator_revenue_cents','direct_contribution_cents'];
export const cad=x=>new Intl.NumberFormat('en-CA',{style:'currency',currency:'CAD'}).format(x/100);
export function validateLedger(data){
 if(data?.currency!=='CAD'||!Array.isArray(data.items)||![13,27,29].includes(data.items.length)||!data.totals)throw Error('Incomplete verified ledger.');
 const totals=Object.fromEntries(FIELDS.map(k=>[k,0]));
 for(const [i,r] of data.items.entries()){
  const volume=i<13?i+1:i-12,series=i<13?'mcq':'osce';
  if(r.volume!==volume||r.sku!==series+'-'+volume||typeof r.title!=='string'||!r.title||!FIELDS.every(k=>int(r[k]))||r.print_cost_cents>r.list_price_cents||r.creator_revenue_cents!==Math.round((r.list_price_cents-r.print_cost_cents)*.8)||r.direct_contribution_cents!==r.list_price_cents-r.print_cost_cents-Math.round(r.list_price_cents*.029)-135||!/^\d{4}-\d{2}-\d{2}$/.test(r.verified_on))throw Error('Invalid verified ledger.');
  for(const k of FIELDS)totals[k]+=r[k];
 }
 if(!FIELDS.every(k=>totals[k]===data.totals[k]))throw Error('Verified ledger totals do not match.');
 const bundle=totals.list_price_cents-totals.print_cost_cents-Math.round(totals.list_price_cents*.029)-135;
 if(bundle!==data.direct_bundle_contribution_cents)throw Error('Bundle contribution does not match.');
 return {items:data.items,totals,bundle};
}
export function scenario(product,{quantity,discount,shippingCost,shippingCharge,rate,fixed,fulfilment}){
 for(const [v,min,max] of [[quantity,0,10000],[discount,0,100],[shippingCost,0,100000],[shippingCharge,0,100000],[rate,0,20],[fixed,0,1000],[fulfilment,0,10000]])if(!Number.isFinite(v)||v<min||v>max)throw Error('Invalid scenario values.');
 if(!Number.isInteger(quantity)||![shippingCost,shippingCharge,fixed,fulfilment].every(Number.isInteger))throw Error('Invalid scenario precision.');
 const price=Math.round(product.list_price_cents*(1-discount/100)),total=price+shippingCharge,printing=product.print_cost_cents,payment=Math.round(total*rate/100)+fixed,profit=total-printing-shippingCost-payment-fulfilment;
 return {price,printing,payment,profit,margin:total?100*profit/total:null,month:profit*quantity,year:profit*quantity*12};
}
export const financialFields=FIELDS;
