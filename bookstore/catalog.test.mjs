import {test} from 'node:test';import assert from 'node:assert/strict';import {catalog,calculate} from './catalog.mjs';
test('catalogue covers all volumes and bundles',()=>{assert.equal(catalog.filter(x=>x.series==='MCQ').length,13);assert.equal(catalog.filter(x=>x.series==='OSCE').length,16);assert.equal(new Set(catalog.map(x=>x.id)).size,32)});
test('empty basket is zero',()=>assert.equal(calculate({}).contribution,0));
test('Canadian MCQ contribution reconciles',()=>{const t=calculate({'mcq-1':1});assert.equal(t.total,8249);assert.equal(t.printing,1450);assert.equal(t.orderFee,105);assert.equal(t.shipping,1250);assert.equal(t.contribution,t.total-t.printing-t.shipping-t.orderFee-t.payment)});
test('bundle counts physical books',()=>{const t=calculate({'master-set':2});assert.equal(t.physical,58);assert.equal(t.shipping,15500)});
test('discount, free shipping, express, PayPal',()=>{const t=calculate({'osce-1':1},'EG','express',15,true,'PayPal');assert.equal(t.promo,1200);assert.equal(t.shippingCharged,0);assert.equal(t.total,6799);assert.equal(t.shipping,6210);assert.equal(t.payment,261)});
test('reject malformed quantity and unknown countries',()=>{for(const x of [-1,1.2,21,NaN])assert.throws(()=>calculate({'mcq-1':x}));assert.throws(()=>calculate({'unknown':1}));assert.throws(()=>calculate({},'ZZ'))});
