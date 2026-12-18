# 2026-12-18 installment staging verification

**Deployment gate: NOT APPROVED.** Production ledger and settings were confirmed absent; staging checkout flag remains false, grace_hours=72, plans=0, synthetic QA users=0 and outbox=0. Temporary test harness retired. No live Stripe writes.

## Actual Stripe test-mode results
Test clocks advanced through the two monthly schedule phases and two days past cancellation. Each first payment used Payment Intents and each renewal was an actual automatically collected test invoice.

| Package | Initial cents | Month 2 | Month 3 | Total cents | End |
|---|---:|---:|---:|---:|---|
| Simulator | 23333 | 23333 | 23334 | 70000 | completed |
| Executive website | 33333 | 33333 | 33334 | 100000 | completed |
| Ultra | 43333 | 43333 | 43334 | 130000 | completed |
| Ultimate | 60000 | 60000 | 60000 | 180000 | completed |
| OSCE Tutor | 60000 | 60000 | 60000 | 180000 | completed |

All five schedules completed with exactly two paid renewal invoices and no fourth charge. A separate Simulator test demonstrated a declined renewal and eventual recovery. These tests directly exercised Stripe, **not** the website's hosted checkout or authenticated webhook route.

## Staging database tests
Rollback-only tests covered all five packages: first payment grant, duplicate reservation and event handling, tier access, expiry cap, exact 72-hour suspension, recovery, final payoff, original duration, and unrelated program entitlements. Notification queue tests also exercised immediate failure notice, 24h retry eligibility, 48h warning, 72h suspended event and no stale failed-payment actions after recovery. No actual messages sent; no real retry worker connected.
 
## Isolated staging candidate endpoints
Authenticated checkout rejects missing authorization (401); signed webhook rejects missing signature (400). Both candidates are staging-only and not wired to existing production routes. Valid hosted checkout, real signed event delivery, invoice reconciliation and expiry/recovery in an authenticated student's session are still unverified.

## Remaining required gates
- Verify end-to-end hosted Checkout with consent and customer/payment method setup; verify invoice line period and payment object on signed webhook deliveries (including SCA and retry).
- Harden settlement inputs and concurrency, avoid cross-path full-payment/installment reservation collisions, handle refunds/disputes and failed initial schedule setup.
- Implement actual day-one retry only where supported and a durable email dispatcher; verify delivery, redelivery, idempotency and admin monitoring.
- Wire public package selector, authenticated student dashboard and admin dashboard securely to real data; verify authorization, existing NEO15 and extension behavior, separate recurring membership, tax handling and protected educational routes.
- Run existing full-price and recurring-subscription regressions plus five full website-to-Stripe-to-Supabase journeys. Only then create verified live price registry and gated production deploy.

Do not merge or enable checkout yet.
