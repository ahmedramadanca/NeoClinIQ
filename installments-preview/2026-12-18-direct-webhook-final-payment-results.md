# Direct webhook final-payment and cancellation verification — Dec 18, 2026

Production release: HOLD. All actions in the existing Stripe test mode account only; no production writes.

Used the Stripe dashboard to advance five existing NeoClinIQ direct-webhook QA clocks from Jan 21 to Feb 21, 2027 UTC. Four successful plans subsequently advanced to the March 21 cancellation boundary. Reconciled Stripe GET responses against the isolated Supabase staging ledger.

| Package | Ledger payments | Ledger paid CAD cents | Stripe renewal invoices | Schedule |
|---|---:|---:|---|---|
| Executive | 3 | 100000 | 33333 + 33334 paid | completed |
| Ultra | 3 | 130000 | 43333 + 43334 paid | completed |
| Ultimate | 3 | 180000 | 60000 + 60000 paid | completed |
| OSCE | 3 | 180000 | 60000 + 60000 paid | completed |
| Simulator | 1 | 23333 | 23333 open/unpaid | subscription canceled for payment_failed |

All four successful schedules show exactly 2 paid renewal invoices after advancing beyond the end of the last phase, and their staging plans show closed, no risk hold. No fourth payment. Initial hosted checkout tests are documented separately; these fixtures are the direct webhook test journeys.

Critical new blocker: for the deliberately failing Simulator test card, Stripe canceled the subscription with cancellation_details.reason=payment_failed; the unpaid renewal remains open and no future invoice is shown. The staging plan remains active with one paid installment (time-based access cap is a separate mechanism). Do not claim recovery is complete or charge a third installment without reconciling that cancellation. Do not globally change Stripe account-level retry behavior, since that can affect existing subscriptions.

Next steps: implement installment-specific cancellation reconciliation and a safe, idempotent recovery flow for missing future invoices after dunning cancellation; verify recovery, grace/expiry and no overcollection with another isolated test fixture. Keep 72h access deadline independent of Stripe cancellation setting. Confirm direct webhook events for cancellation/failure/refund/dispute. Finish notification scheduler/provider verification and all earlier cross-path, promo/tax, existing subscriber, protected resource and UI regression gates before any production deployment.
