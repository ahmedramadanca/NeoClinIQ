# NeoClinIQ installment verification · December 18, 2026

Production release remains on hold. Only the feature branch and staging changed.

## Authenticated staging checks

Two rounds with separate synthetic students created ten Stripe sandbox sessions. All ten were expired without charging and all ten corresponding plans closed. Each quote specified 72 hours, CAD, no discount and no promotion field enabled. The first round rejected NEO15 and missing consent with HTTP 400 and altered price and grace quotes with HTTP 409. Its follow-up after expiry did not return a usable result. The second round checked duplicates while the original session was still open. All five returned HTTP 409.

| Package | First CAD | Second CAD | Final CAD | Total CAD |
|---|---:|---:|---:|---:|
| Simulator | 233.33 | 233.33 | 233.34 | 700 |
| Executive | 333.33 | 333.33 | 333.34 | 1000 |
| Ultra | 433.33 | 433.33 | 433.34 | 1300 |
| Ultimate | 600 | 600 | 600 | 1800 |
| OSCE | 600 | 600 | 600 | 1800 |

The second and third amounts here were checked on the authenticated quote. See [earlier sandbox recovery work](2026-12-18-recovery-verification.md) for separate payment tests.

## Checkout conflicts and regression coverage

The staging database rejected both directions of competing initial checkouts in a rollback transaction across all five packages. Separate programs and expired holds were allowed. No test holds remain. A regular full checkout can delay switching to installments for 24 hours and five minutes, or 40 minutes for a promotional checkout. This includes abandoned checkouts and uncertain Stripe responses.

The deployed full checkout handler was identical in staging and production before this change. The repository copy was older. Staging version 13 preserves Executive, analytics and NEO15 handling and adds a shared reservation check. Installment version 6 checks quotes and Stripe totals. Source readback matched. The temporary QA handler was replaced with a JWT-protected 410 response. Staging installment checkout is off.

Node 24 ran 53 tests successfully with `node --test installments-preview/*.test.mjs`. These include 25 simulated full checkout tests and five simulated portal tests. No full browser purchase or live charge was performed.

## Release blockers

Staging full checkout lacks the enabled test-mode flag and configured NEO15 IDs. Only Executive has MCQ test price rows. Simulator, Executive and Ultimate fail existing catalogue readiness checks. Staging has no released generated exams and only two published learning assets. Do not disable these checks. Restore representative non-customer course fixtures, price mappings and promotion configuration before testing paid access, recovery, full purchases and extensions in the browser. Verify production-specific registration, notification routing, scheduler, webhook and migration readiness separately. The installment handler is intentionally restricted to staging and QA users. Do not publish this branch directly.