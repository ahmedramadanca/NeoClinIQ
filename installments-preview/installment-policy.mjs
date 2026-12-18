// Shared contract for installment quotes and status display. Currency represented in cents.
// Authoritative price and entitlement verification must occur on the server.
export const PACKAGES = Object.freeze({
 simulator: Object.freeze({label:"MCQ Simulator", cents:70000, access:"4 calendar months"}),
 executive: Object.freeze({label:"MCQ SI Executive", cents:100000, access:"4 calendar months"}),
 ultra: Object.freeze({label:"MCQ SI Super Intelligence Ultra", cents:130000, access:"4 calendar months"}),
 ultimate: Object.freeze({label:"MCQ SI Super Intelligence Ultimate", cents:180000, access:"4 calendar months"}),
 osce: Object.freeze({label:"SI OSCE Tutor", cents:180000, access:"16 weeks"})
});
export const DEFAULT_GRACE_HOURS=72;
export const HOUR_MS=3600000;
export function splitCents(total){
 if(!Number.isSafeInteger(total)||total<3) throw new RangeError("Invalid total");
 const base=Math.floor(total/3);
 return Object.freeze([base,base,total-2*base]);
}
export function quote(id){
 if(!Object.hasOwn(PACKAGES,id))throw new RangeError("Unknown package");
 const p=PACKAGES[id];
 return Object.freeze({...p,id,installments:splitCents(p.cents)});
}
// Evaluate access against original expiration, not payment schedule duration.
// This is a display/test mirror only; enforce the policy in server-side access checks.
export function planState({payments,expiresAt,now=Date.now(),graceHours=DEFAULT_GRACE_HOURS,riskHold=false}){
 if(!Array.isArray(payments)||payments.length!==3||!Number.isFinite(now)||!Number.isFinite(expiresAt)||!Number.isInteger(graceHours)||graceHours<24||graceHours>336)throw new RangeError("Invalid plan");
 for(const p of payments)if(!Number.isFinite(p.dueAt)||typeof p.paid!=="boolean")throw new RangeError("Invalid payment");
 const paidCount=payments.filter(p=>p.paid).length;
 const overdue=payments.filter(p=>!p.paid&&p.dueAt<=now).sort((a,b)=>a.dueAt-b.dueAt)[0];
 const deadline=overdue?overdue.dueAt+graceHours*HOUR_MS:null;
 const status=riskHold?"review":!payments[0].paid?"awaiting_first_payment":now>=expiresAt?"expired":paidCount===3?"fully_paid":deadline!==null&&now>=deadline?"suspended":overdue?"grace_period":"active";
 return Object.freeze({status,paidCount,deadline,access:["fully_paid","grace_period","active"].includes(status)});
}
