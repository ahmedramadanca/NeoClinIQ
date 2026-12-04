-- Recognize the two Executive CAD amounts in the fixed-term price registry.
alter table private.website_mcq_tier_prices
  drop constraint website_mcq_tier_prices_check,
  add constraint website_mcq_tier_prices_check CHECK ((amount_cents =
CASE purchase_type
    WHEN 'initial'::text THEN
    CASE tier
        WHEN 'simulator'::text THEN 70000
        WHEN 'executive'::text THEN 100000
        WHEN 'ultra'::text THEN 130000
        WHEN 'ultimate'::text THEN 180000
        ELSE NULL::integer
    END
    WHEN 'extension'::text THEN
    CASE tier
        WHEN 'simulator'::text THEN 35000
        WHEN 'executive'::text THEN 50000
        WHEN 'ultra'::text THEN 65000
        WHEN 'ultimate'::text THEN 90000
        ELSE NULL::integer
    END
    ELSE NULL::integer
END) IS TRUE);

alter table private.website_mcq_tier_prices
  drop constraint website_mcq_tier_prices_tier_check,
  add constraint website_mcq_tier_prices_tier_check CHECK ((tier = ANY (ARRAY['simulator'::text, 'ultra'::text, 'ultimate'::text, 'executive'::text])));
