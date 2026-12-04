import assert from 'node:assert/strict';
import {test} from 'node:test';
import {canUseMcq, MCQ_TIERS, tierCanCheckout, tierCanExtend, tierForQuery} from '../mcq-plans-access.js';
import {canUseWebsitePharmacist} from '../supabase/functions/website-si-pharmacist/plan.ts';

const now = Date.parse('2026-12-04T16:00:00Z');
const executive = {
  tier: 'executive', active: true, expires_at: new Date(now + 60_000).toISOString(),
  extension_used: false,
  capabilities: {executive_library: true, executive_questions: true, si: true},
};
const checkout = {mcq: {
  initial_tiers: {executive: true},
  extension_tiers: {executive: true},
  extension_eligible_tier: 'executive',
}};

test('Executive uses an explicit capability set without opening the full curriculum or simulator', () => {
  for (const capability of ['executive_library', 'executive_questions', 'si']) {
    assert.equal(canUseMcq(executive, capability, now), true);
    assert.equal(canUseMcq(executive, capability, Date.parse(executive.expires_at)), false);
  }
  for (const capability of ['library', 'question_bank', 'mock_exams', 'mastery']) {
    assert.equal(canUseMcq(executive, capability, now), false);
  }
  const legacy = {...executive, tier: 'legacy'};
  delete legacy.capabilities;
  assert.equal(canUseMcq(legacy, 'library', now), true);
  assert.equal(canUseMcq(legacy, 'executive_library', now), false);
  assert.equal(canUseWebsitePharmacist(executive), true);
  assert.equal(canUseWebsitePharmacist({...executive, capabilities: {si: false}}), false);
  assert.equal(canUseWebsitePharmacist({...executive, tier: 'simulator'}), false);
});

test('Executive price, server checkout flag and one-time extension window agree', () => {
  assert.deepEqual(MCQ_TIERS.executive, {label: 'MCQ SI Executive', cad: 1000, extensionCad: 500});
  assert.equal(tierForQuery('?mcq_plan=executive'), 'executive');
  assert.equal(tierCanCheckout({mcq: null, checkout}, 'executive'), true);
  assert.equal(tierCanCheckout({mcq: null}, 'executive'), false);
  const lastDay = Date.parse(executive.expires_at) + 42 * 86_400_000;
  assert.equal(tierCanExtend({mcq: executive, checkout}, 'executive', lastDay), true);
  assert.equal(tierCanExtend({mcq: executive, checkout}, 'executive', lastDay + 1), false);
  assert.equal(tierCanExtend({mcq: executive, checkout}, 'ultra', now), false);
  assert.equal(tierCanExtend({mcq: {...executive, extension_used: true}, checkout}, 'executive', now), false);
});
