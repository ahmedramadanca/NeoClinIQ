import {publishedMCQ} from "./lulu-public.mjs";
const mcq = ["Infectious Diseases","Cardiovascular Disorders","Gastrointestinal Disorders","Genitourinary and Reproductive Health","Neurology","Psychiatry","Musculoskeletal Disorders","Endocrinology and Metabolic Disorders","Oncology and Supportive Care","Dermatology","Respiratory Disorders","Eye Disorders","Ultimate MCQ"];
const osce = {1:"Central Nervous System",2:"Communications",4:"Skin"};
const mcqListTotal=publishedMCQ.reduce((a,b)=>a+b.price,0);
export const catalog = [...mcq.map((title,i)=>({id:`mcq-${i+1}`,series:"MCQ",volume:i+1,title,verified:true,price:publishedMCQ[i].price,print:null,books:1,priceSource:"Lulu list price",url:publishedMCQ[i].url,projectId:publishedMCQ[i].projectId})),
...Array.from({length:16},(_,i)=>({id:`osce-${i+1}`,series:"OSCE",volume:i+1,title:osce[i+1]||`Volume ${i+1} · Title pending confirmation`,verified:!!osce[i+1],price:7999,print:1950,books:1,priceSource:"Demo estimate"})),
{id:"mcq-set",series:"Bundle",title:"Complete MCQ Collection",price:mcqListTotal,print:null,books:13,verified:true,priceSource:"Combined Lulu list prices"},
{id:"osce-set",series:"Bundle",title:"Complete OSCE Collection",price:99999,print:31200,books:16,verified:true,priceSource:"Demo estimate"},
{id:"master-set",series:"Bundle",title:"Executive Master Library",price:mcqListTotal+99999,print:null,books:29,verified:true,priceSource:"MCQ list prices + estimated OSCE"}];
export const countries={CA:["Canada",1000],US:["United States",1200],GB:["United Kingdom",1500],EG:["Egypt",3200],AE:["United Arab Emirates",2800],AU:["Australia",2900],DE:["Germany",1600]};
export const cad = n=>new Intl.NumberFormat("en-CA",{style:"currency",currency:"CAD"}).format(n/100);
const validCost=n=>Number.isInteger(n)&&n>=0;
function getCost(b,privateCosts){
 if(b.series==="MCQ")return validCost(privateCosts[b.id])?privateCosts[b.id]:null;
 if(b.id==="mcq-set"||b.id==="master-set"){
  const c=publishedMCQ.map((_,i)=>privateCosts[`mcq-${i+1}`]);if(!c.every(validCost))return null;
  return c.reduce((x,y)=>x+y,0)+(b.id==="master-set"?31200:0);
 }
 return b.print;
}
export function calculate(cart,country="CA",level="standard",discount=0,free=false,provider="Stripe",privateCosts={}){
 if(!countries[country]||!["standard","express"].includes(level)||![0,15].includes(discount)||!["Stripe","PayPal"].includes(provider))throw Error("Invalid option");
 let subtotal=0,printing=0,physical=0,count=0,missingCost=false,estimatedPrint=false;
 for(const [id,q] of Object.entries(cart)){const b=catalog.find(p=>p.id===id);if(!b||!Number.isInteger(q)||q<0||q>20)throw Error("Invalid cart");if(!q)continue;subtotal+=q*b.price;const p=getCost(b,privateCosts);if(p===null)missingCost=true;else printing+=q*p;if(b.series==="OSCE"||b.id==="osce-set"||b.id==="master-set")estimatedPrint=true;physical+=q*b.books;count+=q}
 const shipping=count?Math.round((countries[country][1]+physical*250)*(level==="express"?1.8:1)):0;
 const promo=Math.round(subtotal*discount/100),shippingCharged=free?0:shipping,orderFee=count?105:0;
 const total=subtotal-promo+shippingCharged,payment=count?Math.round(total*(provider==="Stripe"?.029:.034))+30:0;
 return {subtotal,printing:missingCost?null:printing,physical,count,shipping,shippingCharged,promo,orderFee,total,payment,estimatedPrint,contribution:missingCost?null:total-printing-shipping-orderFee-payment};
}
