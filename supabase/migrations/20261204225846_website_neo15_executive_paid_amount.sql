alter table private.website_neo15_redemptions
  drop constraint website_neo15_paid_amount,
  add constraint website_neo15_paid_amount check (
    (paid_at is null and amount_cents is null)
    or (paid_at is not null and session_id is not null
        and amount_cents is not null and amount_cents in (59500,85000,110500,153000))
  );
