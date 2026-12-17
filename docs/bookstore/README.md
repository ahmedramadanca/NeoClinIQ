# NeoClinIQ Press — bookstore development rehearsal

## Scope and safeguards
- Standalone route `/bookstore/`; existing subscription checkout, Stripe webhook, website files, SEO metadata and mobile entitlements are unchanged. The new route is deliberately noindex and has no real payment UI.
- Catalogue: 13 MCQ titles confirmed from existing website, OSCE titles 1 and 2 from the website and 4 from the owner's saved Skin interior; remaining 13 OSCE titles are placeholders. All 29 individual slots and 3 bundles are present. Cover mockups and prices are estimates; the reported collection page count is not a per-edition print specification.
- Browser rehearsal models Stripe and PayPal, discounts, shipping, Lulu fee, tracking and contribution. No customer data, payment, API request or print job is submitted by the rehearsal. NEO15 is a demo promotion, not the existing digital checkout promotion.
- Backend pilot: separate function `website-bookstore-sandbox`, hard-coded to the existing staging project and Lulu sandbox; it rejects production projects, live Stripe keys/events and non-admin users. A verified Stripe test payment queues an order for explicit administrator submission, not automatic production. Sandbox orders only accept Canadian delivery addresses initially. PayPal, Resend, customer sign-in/checkout wiring, Lulu notifications/webhooks, refunds, chargebacks, production tax and automatic fulfilment remain release work.

## Local checks
From repository root: `node --test bookstore/catalog.test.mjs`. To see the rehearsal, run `python -m http.server 8000` and open `http://127.0.0.1:8000/bookstore/`. Backend mock tests use Node 24 type stripping: `node --experimental-strip-types --test docs/bookstore/sandbox.test.mjs`.

## Configure sandbox — no real card or print orders
1. Create a **separate** Lulu sandbox account: https://developers.sandbox.lulu.com/ and generate keys at https://developers.sandbox.lulu.com/user-profile/api-keys. Do not paste keys into chat or GitHub.
2. In the existing NeoClinIQ-Staging project https://supabase.com/dashboard/project/aflbijopgdiewczhtvzf/functions/secrets set these Edge Function secrets:
   - BOOKSTORE_SANDBOX_ENABLED=true (last)
   - BOOKSTORE_SANDBOX_ADMIN_IDS (comma-separated staging user UUIDs; use a dedicated test admin)
   - BOOKSTORE_LULU_SANDBOX_CLIENT_KEY
   - BOOKSTORE_LULU_SANDBOX_CLIENT_SECRET
   - BOOKSTORE_STRIPE_SANDBOX_KEY (isolated test restricted key with Checkout Sessions permissions)
   - BOOKSTORE_STRIPE_SANDBOX_WEBHOOK_SECRET (separate test webhook signing secret)
   - BOOKSTORE_SANDBOX_CONTACT_EMAIL (business test contact)
   - BOOKSTORE_SANDBOX_EDITIONS (private validated edition manifest JSON; start with [] until each edition is approved)
3. Review/apply staging-schema.sql in **staging only**. It defines a namespaced, RLS enabled order table inaccessible to anon/authenticated clients and a private bucket. Upload only authorized test interior and cover PDFs to `bookstore-sandbox-private` as a server admin. No PDFs in public GitHub. Verify the bucket is private before use.
4. For each SKU, confirm content rights, exact title, version, print specifications, number of interior pages, Lulu POD package ID, matching full-wrap cover and retail price. Validate both PDFs with Lulu; request a proof prior to production. Example manifest structure (not an approved print edition):
```json
[{"sku":"mcq-1","title":"Infectious Diseases","page_count":0,"pod_package_id":"","retail_cents":6999,"interior_path":"mcq-1/interior.pdf","cover_path":"mcq-1/cover.pdf","validated":false}]
```
5. Deploy the staging function with gateway verify_jwt=false because the Stripe webhook cannot present a Supabase JWT; ordinary actions independently verify the authenticated user and an explicit UUID allowlist. Webhook signature verification is mandatory. Never point production webhooks at this function. Configure the Stripe **sandbox** webhook URL:
   `https://aflbijopgdiewczhtvzf.supabase.co/functions/v1/website-bookstore-sandbox/webhook`
   Events: checkout.session.completed, checkout.session.async_payment_succeeded, checkout.session.async_payment_failed.
6. Call the function via POST with staging user access token in Authorization: Bearer. Start with {"action":"status"}. Then quote a cart of validated SKUs:
```json
{"action":"quote","items":[{"sku":"mcq-1","quantity":1}],"shipping_level":"MAIL","email":"your-test-email@example.com","address":{"name":"Test Recipient","street1":"A valid Canadian business test address","city":"Ottawa","state_code":"ON","country_code":"CA","postcode":"A1A 1A1","phone_number":"6135550100"}}
```
Use a valid authorized test address (example street and postcode are placeholders), then use the returned order_id for action=checkout. Complete Stripe's sandbox Checkout with a test card. Poll action=order until the signed webhook changes the status to paid. The separate admin-only action=submit needs confirm="SUBMIT SANDBOX ONLY". It verifies an updated Lulu quote, generates temporary signed file URLs, atomically claims the order, and creates a Lulu sandbox job. Do not repeat an uncertain submission: find the same external_id in Lulu and reconcile first. Use action=track for status. Sandbox jobs can only proceed with Lulu sandbox payment configuration.
7. Verify a paid order, delayed payment, failed payment, repeated webhook, duplicate submit, missing credentials, stale quote, cost increase, invalid address and missing file. Verify no live charges and no printed books. Before public launch, design a safe reconciliation job for crashed submissions; currently stuck 'submitting' also needs manual reconciliation.

## Production release gates
Obtain approval for all catalogue content and actual prices; validate print files, terms, refund policy, tax registrations and appropriate tax computation, handling of personally identifying information, payment/fulfilment reconciliation (refunds and disputes), automated customer tracking and notifications, automatic fulfilment guardrails, production credentials and Lulu billing settings. Include frontend authenticated checkout and ownership protections, quote expiry and final quote checks, full international address validation, signed webhooks, rate limits, security monitoring and proof orders; preserve subscription checkout and separate bookstore events from digital entitlements. A public site or paid production order is not authorized by this branch.

## References
- Lulu developer portal: https://developers.lulu.com/
- Lulu API documentation: https://api.lulu.com/docs/
- Lulu sandbox: https://help.api.lulu.com/en/support/solutions/articles/64000306383-do-you-have-a-sandbox-environment-
- Stripe payment fulfilment: https://docs.stripe.com/checkout/fulfillment
- Supabase secure functions: https://supabase.com/docs/guides/functions/auth
- Canada Revenue Agency — GST/HST: https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/gst-hst-businesses.html
