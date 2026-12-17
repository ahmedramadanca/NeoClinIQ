# NeoClinIQ Press — bookstore development rehearsal

## Scope and safeguards
- Standalone route `/bookstore/`; existing subscription checkout, Stripe webhook, website files, SEO metadata and mobile entitlements are unchanged. The new route is deliberately noindex and has no real payment UI.
- Catalogue: 13 MCQ titles confirmed from existing website, OSCE titles 1 and 2 from the website and 4 from the owner's saved Skin interior; remaining 13 OSCE titles are placeholders. All 29 individual slots and 3 bundles are present. Cover mockups and OSCE pricing are estimates; MCQ list prices are verified from the Lulu marketplace project dashboard on December 16, 2026 (ET); the reported collection page count is not a per-edition print specification.
- Browser rehearsal models Stripe and PayPal, discounts, shipping, Lulu fee, tracking and contribution. No customer data, payment, API request or print job is submitted by the rehearsal. NEO15 is a demo promotion, not the existing digital checkout promotion.
- Backend pilot: separate function `website-bookstore-sandbox`, hard-coded to the existing staging project and Lulu sandbox; it rejects production projects, live Stripe keys/events and non-admin users. A verified Stripe test payment queues an order for explicit administrator submission, not automatic production. Sandbox orders only accept Canadian delivery addresses initially. PayPal, Resend, customer sign-in/checkout wiring, customer shipping notifications, refunds, chargebacks, production tax and automatic fulfilment remain release work.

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
3. Review/apply staging-schema.sql, staging-lulu-tracking.sql and staging-private-catalog-costs.sql in **staging only**. It defines a namespaced, RLS enabled order table inaccessible to anon/authenticated clients and a private bucket. Upload only authorized test interior and cover PDFs to `bookstore-sandbox-private` as a server admin. No PDFs in public GitHub. Verify the bucket is private before use. Use immutable versioned object paths; never replace the bytes of a validated file.
4. For each SKU, confirm content rights, exact title, version, print specifications, number of interior pages, matching full-wrap cover and retail price. Lulu is retiring undotted legacy POD package IDs on February 1, 2027; use six dot-separated components now. Obtain the product ID from the official calculator. Validate both PDFs with Lulu using the new admin actions below; request a proof prior to production. Example manifest structure (not an approved print edition):
```json
[{"sku":"mcq-1","title":"Infectious Diseases","page_count":0,"pod_package_id":"","retail_cents":6999,"interior_path":"mcq-1/interior.pdf","cover_path":"mcq-1/cover.pdf","validated":false}]
```
**File validation actions (authenticated sandbox administrator only):**
- `{"action":"cover_dimensions","sku":"mcq-1"}` returns Lulu's exact required cover dimensions in inches, based on the configured interior page count and dotted product ID.
- `{"action":"validate_interior","sku":"mcq-1"}` starts extended asynchronous validation. Poll `{"action":"validation_status","kind":"interior","validation_id":123}`. Require NORMALIZED with matching page count and no errors for extended validation.
- `{"action":"validate_cover","sku":"mcq-1"}` starts cover normalization. Poll the same status action with kind=cover; require NORMALIZED and no errors.
- After comparing both validation results to the exact configured files and product, manually approve the version in the manifest with validated=true. Do not mark a file validated until the provider confirms success.
- Lulu limits interior validation to three and cover validation to six submissions per minute; queue the 29 editions rather than submitting them all at once. Poll results without restarting validation.

5. Deploy the staging function with gateway verify_jwt=false because the Stripe webhook cannot present a Supabase JWT; ordinary actions independently verify the authenticated user and an explicit UUID allowlist. Webhook signature verification is mandatory. Never point production webhooks at this function. Configure the Stripe **sandbox** webhook URL:
   `https://aflbijopgdiewczhtvzf.supabase.co/functions/v1/website-bookstore-sandbox/webhook`
   Events: checkout.session.completed, checkout.session.async_payment_succeeded, checkout.session.async_payment_failed.
6. Call the function via POST with staging user access token in Authorization: Bearer. Start with {"action":"status"}. Then quote a cart of validated SKUs:
```json
{"action":"quote","items":[{"sku":"mcq-1","quantity":1}],"shipping_level":"MAIL","email":"your-test-email@example.com","address":{"name":"Test Recipient","street1":"A valid Canadian business test address","city":"Ottawa","state_code":"ON","country_code":"CA","postcode":"A1A 1A1","phone_number":"6135550100"}}
```
Use a valid authorized test address (example street and postcode are placeholders), then use the returned order_id for action=checkout. Complete Stripe's sandbox Checkout with a test card. Poll action=order until the signed webhook changes the status to paid. The separate admin-only action=submit needs confirm="SUBMIT SANDBOX ONLY". It verifies an updated Lulu quote, generates temporary signed file URLs, atomically claims the order, and creates a Lulu sandbox job. Do not repeat an uncertain submission: find the same external_id in Lulu and reconcile first. Use action=track for status. Sandbox jobs can only proceed with Lulu sandbox payment configuration.
Use action=shipping_options with the same basket and address to request available Canadian shipping options in CAD. Cost quote fails closed when Lulu returns address warnings/suggestions or non-CAD currency. Confirm the Lulu sandbox account currency is CAD.
Configure Lulu's sandbox webhook at `https://aflbijopgdiewczhtvzf.supabase.co/functions/v1/website-bookstore-sandbox/lulu-webhook` for PRINT_JOB_STATUS_CHANGED. It verifies the raw-payload HMAC with the sandbox API secret, fetches the job's current status, then persists the sanitized tracking summary. Test Lulu's webhook delivery before using it; older/repeated messages cannot be treated as authoritative state. Monitor webhook activation and retries. Not all carriers support a Delivered event.

7. Verify a paid order, delayed payment, failed payment, repeated webhook, duplicate submit, missing credentials, stale quote, cost increase, invalid address and missing file. Verify no live charges and no printed books. Before public launch, design a safe reconciliation job for crashed submissions; currently stuck 'submitting' also needs manual reconciliation.

## Production release gates
Obtain approval for all catalogue content and actual prices; validate print files, terms, refund policy, tax registrations and appropriate tax computation, handling of personally identifying information, payment/fulfilment reconciliation (refunds and disputes), automated customer tracking and notifications, automatic fulfilment guardrails, production credentials and Lulu billing settings. Include frontend authenticated checkout and ownership protections, quote expiry and final quote checks, full international address validation (including recipient tax ID where required, notably Brazil, Chile and Mexico), signed webhooks, rate limits, security monitoring and proof orders; preserve subscription checkout and separate bookstore events from digital entitlements. A public site or paid production order is not authorized by this branch.

## References
- Lulu developer portal: https://developers.lulu.com/
- Lulu API documentation: https://api.lulu.com/docs/
- Lulu sandbox: https://help.api.lulu.com/en/support/solutions/articles/64000306383-do-you-have-a-sandbox-environment-
- Stripe payment fulfilment: https://docs.stripe.com/checkout/fulfillment
- Supabase secure functions: https://supabase.com/docs/guides/functions/auth
- Canada Revenue Agency — GST/HST: https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/gst-hst-businesses.html

## Verified MCQ economics (December 16, 2026 ET)
The 13 actual Lulu marketplace project prices and public product links are now included in the storefront. Their current combined list price is used for MCQ collection rehearsal; any discount is a simulation, not an approved collection offer. The 16 OSCE prices still use illustrative figures.
Actual confidential printing costs and project versions are held in the service-role-only `bookstore_sandbox_catalog_costs` table. RLS is enabled, anon/authenticated have no table privileges, and source control contains no wholesale print costs. Authorized staging administrators can use the private read-only `catalog_costs` function action even while order processing remains disabled, or access the ledger from the bookstore's Order Economics staging sign-in form. Configure a verified staging user UUID in BOOKSTORE_SANDBOX_ADMIN_IDS first. The form does not persist the access token or wholesale costs in browser storage; locking the ledger clears them from the rendered view and from the cart margin model.
Marketplace creator revenue = 80% × (published list price − actual project print cost), per Lulu's creator revenue guide. Direct-store benchmark for individual one-book orders at the same list price uses the project print cost as a reference, domestic Stripe rate (2.9% plus CAD $0.30), and the CAD $1.05 Lulu fulfillment fee. Shipping and taxes, extra payment fees on shipping/tax, refunds, currency conversions, overhead and actual Print API cost differences are excluded. The single-order bundle benchmark charges fixed fees once. It is not a verified net accounting profit or production quote. Fetch live cost calculations after exact API editions are validated, and reconcile order-specific taxes/shipping.
- Source: https://www.lulu.com/account/projects (owner's publishing dashboard, as of Dec 16, 2026)
- Lulu creator revenue: https://help.lulu.com/en/support/solutions/articles/64000262744-creator-revenue-guide
- Stripe Canada prices: https://stripe.com/en-ca/pricing
- Lulu fulfillment fee: https://help.api.lulu.com/en/support/solutions/articles/64000265990-per-order-fulfillment-fee
