// Finite future schedule: initial Checkout payment is separate; phases bill installments 2 and 3.
// Caller must verify paid Checkout owner/customer, saved payment method and authoritative prices.
// Do not expose this helper as a public endpoint.
export function nextCalendarMonth(epochSeconds){
 if(!Number.isSafeInteger(epochSeconds)||epochSeconds<=0)throw new RangeError('Invalid epoch');
 const d=new Date(epochSeconds*1000),day=d.getUTCDate();
 d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth()+1);
 const last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
 d.setUTCDate(Math.min(day,last)); return Math.floor(d.getTime()/1000);
}
export function futureSchedule({customer,planId,paidAt,basePrice,finalPrice}){
 if(!/^cus_[A-Za-z0-9]+$/.test(customer)||!/^price_[A-Za-z0-9]+$/.test(basePrice)||!/^price_[A-Za-z0-9]+$/.test(finalPrice)||!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(planId))throw new Error('Invalid verified inputs');
 const first=nextCalendarMonth(paidAt),second=nextCalendarMonth(first),end=nextCalendarMonth(second);
 return Object.freeze({customer,start_date:String(first),end_behavior:'cancel','default_settings[collection_method]':'charge_automatically','phases[0][items][0][price]':basePrice,'phases[0][items][0][quantity]':'1','phases[0][end_date]':String(second),'phases[0][proration_behavior]':'none','phases[1][items][0][price]':finalPrice,'phases[1][items][0][quantity]':'1','phases[1][end_date]':String(end),'phases[1][proration_behavior]':'none','metadata[website_installment_plan_id]':planId});
}
