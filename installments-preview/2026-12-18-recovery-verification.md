# Recovery verification, December 18

Staging only. No production deployment.

The prior Simulator fixture used a shifted grace-test timestamp. Restored installment 2 to the actual Stripe line period start. Collected the existing open test invoice for 23333 cents with a test method. Stripe delivered the event and staging recorded it. After confirming payment_failed cancellation, both previous payments, absence of another final invoice, and the third due date in the simulated clock, reserved and finalized a single standalone 23334-cent test invoice. A temporary test-only helper paid it. The staging webhook validated it and closed the plan. Duplicate helper invocation returned already_paid. Both temporary payment helpers were retired.

Five QA clocks have 15 distinct payment intents across 15 recorded payments (3 per plan). CAD totals 700, 1000, 1300, 1800, 1800. Four completed schedules and one cancelled schedule with separately recovered final payment. These are synthetic clock tests with a separate hosted first-payment test, not complete authenticated browser journeys.

Fixed a URL constructor collision in the status endpoint. The staged reconciliation endpoint only prepares a hosted invoice for student payment. It does not auto-charge. The hosted link path passed mocked local tests. A fresh authenticated browser journey through cancellation and recovery remains necessary.

23 local tests passed. Staging notification and risk database rollback suites passed. Checkout disabled, grace 72 hours. Resend confirmed 9 delivered messages to its test sink (5 completions plus failed, warning, suspension and recovery). Staging cron scheduled once per minute, verified successful dispatch. Five unsent historical errors belong to closed risk-held QA records and are ineligible. No actionable jobs remained. The scheduler template needs its own Vault secret fingerprint substituted on deployment.

Before release verify full-payment concurrency, NEO15 eligibility, tax, protected resource access, extensions and recurring membership, customer-facing delivery, authenticated mobile and desktop, and live configuration. Staging-only guards must not be removed without correctly scoped deployment configuration.