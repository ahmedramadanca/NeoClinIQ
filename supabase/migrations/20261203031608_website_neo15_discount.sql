-- The Stripe coupon enforces the campaign cap. This ledger enforces one
-- discounted Checkout Session per website customer, across MCQ and OSCE.
-- Populate only in a Stripe sandbox when its OSCE Price differs from live.
create table private.website_neo15_sandbox_osce_price (
  price_id text primary key
);
alter table private.website_neo15_sandbox_osce_price enable row level security;

create table private.website_neo15_redemptions (
  user_id uuid primary key,
  reservation_id uuid not null unique default gen_random_uuid(),
  price_id text not null,
  expires_at timestamptz not null,
  session_id text unique,
  paid_at timestamptz,
  amount_cents integer,
  constraint website_neo15_paid_amount check (
    (paid_at is null and amount_cents is null) or
    (paid_at is not null and session_id is not null and amount_cents in (59500,110500,153000) and amount_cents is not null)
  )
);
alter table private.website_neo15_redemptions enable row level security;

create function public.reserve_website_neo15(p_user_id uuid, p_price_id text, p_expires_at timestamptz)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  reservation private.website_neo15_redemptions%rowtype;
begin
  insert into private.website_neo15_redemptions as current (user_id, price_id, expires_at)
    values (p_user_id, p_price_id, p_expires_at)
    on conflict (user_id) do update set reservation_id = gen_random_uuid(),
      price_id = excluded.price_id, expires_at = excluded.expires_at
    where current.paid_at is null and current.session_id is null and current.expires_at <= now()
    returning * into reservation;
  if found then
    return jsonb_build_object('status','reserved','reservation_id',reservation.reservation_id);
  end if;

  select * into reservation from private.website_neo15_redemptions where user_id = p_user_id;
  return jsonb_build_object('status',case when reservation.paid_at is null then 'pending' else 'redeemed' end,
    'reservation_id',reservation.reservation_id,'session_id',reservation.session_id);
end;
$$;

create function public.bind_website_neo15(p_user_id uuid, p_reservation_id uuid, p_session_id text)
returns boolean language sql security definer set search_path = '' as $$
  with bound as (
    update private.website_neo15_redemptions set session_id = p_session_id
    where user_id = p_user_id and reservation_id = p_reservation_id and paid_at is null
      and session_id is null and expires_at > now()
    returning 1
  ) select exists (select 1 from bound);
$$;

create function public.release_website_neo15(p_user_id uuid, p_reservation_id uuid, p_session_id text)
returns void language sql security definer set search_path = '' as $$
  delete from private.website_neo15_redemptions
  where user_id = p_user_id and reservation_id = p_reservation_id
    and session_id is not distinct from p_session_id and paid_at is null;
$$;

create function public.capture_website_neo15(
  p_user_id uuid, p_reservation_id uuid, p_session_id text, p_price_id text, p_amount_cents integer
)
returns boolean language sql security definer set search_path = '' as $$
  with captured as (
    update private.website_neo15_redemptions set paid_at = coalesce(paid_at, now()), amount_cents = p_amount_cents
    where user_id = p_user_id and reservation_id = p_reservation_id and session_id = p_session_id
      and price_id = p_price_id and (paid_at is null or amount_cents = p_amount_cents)
    returning 1
  ) select exists (select 1 from captured);
$$;

revoke all on function public.reserve_website_neo15(uuid,text,timestamptz),
  public.bind_website_neo15(uuid,uuid,text), public.release_website_neo15(uuid,uuid,text),
  public.capture_website_neo15(uuid,uuid,text,text,integer) from public,anon,authenticated;
grant execute on function public.reserve_website_neo15(uuid,text,timestamptz),
  public.bind_website_neo15(uuid,uuid,text), public.release_website_neo15(uuid,uuid,text),
  public.capture_website_neo15(uuid,uuid,text,text,integer) to service_role;

create function private.website_neo15_payment_matches(
  p_user_id uuid, p_session_id text, p_price_id text, p_amount_cents integer, p_base_amount_cents integer
) returns boolean language sql stable set search_path = '' as $$
  select p_base_amount_cents in (70000,130000,180000)
    and p_amount_cents = p_base_amount_cents * 85 / 100
    and exists (
      select 1 from private.website_neo15_redemptions
      where user_id = p_user_id and session_id = p_session_id and price_id = p_price_id
        and amount_cents = p_amount_cents and paid_at is not null
    );
$$;
revoke all on function private.website_neo15_payment_matches(uuid,text,text,integer,integer)
  from public,anon,authenticated;

CREATE OR REPLACE FUNCTION public.fulfill_website_payment(p_user_id uuid, p_program text, p_purchase_type text, p_session_id text, p_payment_intent_id text, p_price_id text, p_amount_cents integer, p_currency text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ent public.program_entitlements%ROWTYPE;
  v_existing public.website_payments%ROWTYPE;
  v_payment_id uuid;
  v_expiry timestamptz;
  v_expected_price text;
  v_expected_amount integer;
  v_ent_found boolean;
BEGIN
  IF p_user_id IS NULL
     OR p_program IS NULL
     OR p_program NOT IN ('mcq', 'osce')
     OR p_purchase_type IS NULL
     OR p_purchase_type NOT IN ('initial', 'extension')
     OR p_session_id IS NULL
     OR p_session_id NOT LIKE 'cs_%'
     OR p_payment_intent_id IS NULL
     OR p_payment_intent_id NOT LIKE 'pi_%'
     OR p_price_id IS NULL
     OR p_currency IS DISTINCT FROM 'cad'
  THEN
    RAISE EXCEPTION 'Invalid payment parameters';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      p_user_id::text || ':' || p_program, 0
    )
  );

  -- Duplicate webhook protection.
  SELECT *
  INTO v_existing
  FROM public.website_payments
  WHERE stripe_checkout_session_id = p_session_id;

  IF FOUND THEN
    IF v_existing.user_id IS DISTINCT FROM p_user_id
       OR v_existing.program IS DISTINCT FROM p_program
       OR v_existing.purchase_type IS DISTINCT FROM p_purchase_type
       OR v_existing.stripe_price_id IS DISTINCT FROM p_price_id
       OR v_existing.amount_cents IS DISTINCT FROM p_amount_cents
       OR v_existing.currency IS DISTINCT FROM p_currency
       OR v_existing.stripe_payment_intent_id
          IS DISTINCT FROM p_payment_intent_id
    THEN
      RAISE EXCEPTION 'Payment identity mismatch';
    END IF;

    IF v_existing.status = 'fulfilled' THEN
      RETURN pg_catalog.jsonb_build_object(
        'status', 'already_fulfilled'
      );
    END IF;

    RAISE EXCEPTION 'Payment requires reconciliation';
  END IF;

  -- Verify approved NeoClinIQ Stripe prices.
  v_expected_price :=
    CASE
      WHEN p_program = 'mcq'
       AND p_purchase_type = 'initial'
        THEN 'price_1UbXhAJcwpCPYZ6lurjLxMMo'
      WHEN p_program = 'mcq'
       AND p_purchase_type = 'extension'
        THEN 'price_1UbXipJcwpCPYZ6lYOqJvbe2'
      WHEN p_program = 'osce'
       AND p_purchase_type = 'initial'
        THEN 'price_1UbXlRJcwpCPYZ6lStJdV7hG'
      WHEN p_program = 'osce'
       AND p_purchase_type = 'extension'
        THEN 'price_1UbXmWJcwpCPYZ6lA8OIeyP3'
    END;

  v_expected_amount :=
    CASE
      WHEN p_program = 'mcq'
       AND p_purchase_type = 'initial' THEN 150000
      WHEN p_program = 'mcq'
       AND p_purchase_type = 'extension' THEN 75000
      WHEN p_program = 'osce'
       AND p_purchase_type = 'initial' THEN 180000
      WHEN p_program = 'osce'
       AND p_purchase_type = 'extension' THEN 90000
    END;

  IF p_program = 'osce' AND p_purchase_type = 'initial'
     AND left(p_session_id, 8) = 'cs_test_'
     AND EXISTS (SELECT 1 FROM private.website_neo15_sandbox_osce_price WHERE price_id = p_price_id)
     AND coalesce(private.website_neo15_payment_matches(
       p_user_id, p_session_id, p_price_id, p_amount_cents, v_expected_amount
     ), false)
  THEN
    v_expected_price := p_price_id;
  END IF;

  IF p_price_id IS DISTINCT FROM v_expected_price
     OR (p_amount_cents IS DISTINCT FROM v_expected_amount
         AND NOT (p_program = 'osce' AND p_purchase_type = 'initial'
           AND coalesce(private.website_neo15_payment_matches(
             p_user_id, p_session_id, p_price_id, p_amount_cents, v_expected_amount
           ), false)))
  THEN
    RAISE EXCEPTION 'Unexpected payment price or amount';
  END IF;

  SELECT *
  INTO v_ent
  FROM public.program_entitlements
  WHERE user_id = p_user_id
    AND program = p_program
  FOR UPDATE;

  v_ent_found := FOUND;

  IF p_purchase_type = 'initial' THEN

    -- A new cycle is allowed once previous access expires,
    -- including after a previous one-time extension.
    IF v_ent_found
       AND v_ent.active = true
       AND v_ent.expires_at > pg_catalog.now()
    THEN
      RAISE EXCEPTION 'Existing access has not expired';
    END IF;

    v_expiry := pg_catalog.now() + CASE WHEN p_program = 'osce' THEN INTERVAL '16 weeks' ELSE INTERVAL '4 months' END;

  ELSE

    -- One discounted extension per active purchase cycle.
    IF NOT v_ent_found
       OR v_ent.active IS DISTINCT FROM true
       OR v_ent.expires_at IS NULL
       OR v_ent.expires_at + INTERVAL '42 days' < pg_catalog.now()
       OR v_ent.extension_used IS DISTINCT FROM false
    THEN
      RAISE EXCEPTION 'Extension not eligible';
    END IF;

    v_expiry := greatest(v_ent.expires_at, pg_catalog.now()) + INTERVAL '4 months';

  END IF;

  INSERT INTO public.website_payments (
    user_id,
    program,
    purchase_type,
    stripe_checkout_session_id,
    stripe_payment_intent_id,
    stripe_price_id,
    amount_cents,
    currency,
    status
  )
  VALUES (
    p_user_id,
    p_program,
    p_purchase_type,
    p_session_id,
    p_payment_intent_id,
    p_price_id,
    p_amount_cents,
    p_currency,
    'paid'
  )
  RETURNING id INTO v_payment_id;

  IF p_purchase_type = 'initial' THEN

    INSERT INTO public.program_entitlements (
      user_id,
      program,
      active,
      expires_at,
      source,
      updated_at,
      extension_used,
      original_expires_at,
      extension_paid_at,
      extension_payment_id
    )
    VALUES (
      p_user_id,
      p_program,
      true,
      v_expiry,
      'stripe_website',
      pg_catalog.now(),
      false,
      v_expiry,
      NULL,
      NULL
    )
    ON CONFLICT (user_id, program)
    DO UPDATE SET
      active = true,
      expires_at = EXCLUDED.expires_at,
      source = 'stripe_website',
      updated_at = pg_catalog.now(),
      extension_used = false,
      original_expires_at = EXCLUDED.original_expires_at,
      extension_paid_at = NULL,
      extension_payment_id = NULL;

  ELSE

    UPDATE public.program_entitlements
    SET
      expires_at = v_expiry,
      extension_used = true,
      extension_paid_at = pg_catalog.now(),
      extension_payment_id = p_payment_intent_id,
      updated_at = pg_catalog.now()
    WHERE user_id = p_user_id
      AND program = p_program;

  END IF;

  UPDATE public.website_payments
  SET
    status = 'fulfilled',
    fulfilled_at = pg_catalog.now()
  WHERE id = v_payment_id;

  RETURN pg_catalog.jsonb_build_object(
    'status', 'fulfilled',
    'program', p_program,
    'purchase_type', p_purchase_type,
    'expires_at', v_expiry
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fulfill_website_mcq_tier_payment(p_user_id uuid, p_tier text, p_purchase_type text, p_session_id text, p_payment_intent_id text, p_price_id text, p_amount_cents integer, p_currency text, p_livemode boolean, p_enrollment_payment_id uuid DEFAULT NULL::uuid, p_paid_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_price private.website_mcq_tier_prices%rowtype;
  v_ent private.website_mcq_terms%rowtype;
  v_prev public.website_payments%rowtype;
  v_payment_id uuid;
  v_now timestamptz := now();
  v_expires timestamptz := v_now + interval '4 months';
  v_ent_found boolean;
  v_review_reason text;
begin
  if p_user_id is null or p_currency is distinct from 'cad'
     or p_purchase_type is null or p_purchase_type not in ('initial','extension')
     or (p_purchase_type='initial' and (p_enrollment_payment_id is not null or p_paid_at is not null))
     or (p_purchase_type='extension' and (p_enrollment_payment_id is null or p_paid_at is null
          or not isfinite(p_paid_at) or p_paid_at>v_now+interval '60 seconds'))
     or coalesce(p_session_id,'') !~ '^cs_(test|live)_[A-Za-z0-9]+$'
     or coalesce(p_payment_intent_id,'') !~ '^pi_[A-Za-z0-9]+$'
     or p_livemode is null
     or (p_livemode and left(p_session_id,8)<>'cs_live_')
     or (not p_livemode and left(p_session_id,8)<>'cs_test_') then
    raise exception 'Invalid tier settlement';
  end if;
  select * into v_price from private.website_mcq_tier_prices
    where price_id=p_price_id and tier=p_tier and purchase_type=p_purchase_type and livemode=p_livemode;
  if not found or (p_amount_cents is distinct from v_price.amount_cents
      and not (p_purchase_type = 'initial' and coalesce(private.website_neo15_payment_matches(
        p_user_id, p_session_id, p_price_id, p_amount_cents, v_price.amount_cents
      ), false))) then
    raise exception 'Unrecognized tier price or amount';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':mcq',0));
  select * into v_prev from public.website_payments where stripe_checkout_session_id=p_session_id;
  if found then
    if v_prev.user_id is distinct from p_user_id or v_prev.program<>'mcq'
       or v_prev.purchase_type is distinct from p_purchase_type or v_prev.mcq_tier is distinct from p_tier
       or v_prev.mcq_tier_initial_payment_id is distinct from p_enrollment_payment_id or v_prev.stripe_payment_intent_id is distinct from p_payment_intent_id
       or v_prev.stripe_price_id is distinct from p_price_id or v_prev.amount_cents is distinct from p_amount_cents
       or v_prev.currency is distinct from p_currency or v_prev.fulfilled_at is null then
      raise exception 'Payment identity mismatch';
    end if;
    return jsonb_build_object('status','already_fulfilled');
  end if;
  if exists (select 1 from public.website_payments where stripe_payment_intent_id=p_payment_intent_id) then
    raise exception 'Payment intent is already associated with a different Checkout Session' using errcode='23505';
  end if;
  if exists (select 1 from public.website_payment_intake
     where stripe_checkout_session_id=p_session_id and processing_status='needs_review') then
    return jsonb_build_object('status','needs_review','reason','Existing settlement requires reconciliation');
  end if;
  select * into v_ent from private.website_mcq_terms where user_id=p_user_id for update;
  v_ent_found := found;
  if not private.website_mcq_finance_clear(p_user_id,p_payment_intent_id,p_session_id,p_amount_cents) then
    v_review_reason := 'Verified earlier refund or dispute; do not activate checkout';
  elsif p_purchase_type='initial' then
    if public.website_mcq_initial_checkout_blocked(p_user_id) then
      v_review_reason := 'Existing access has not expired';
    end if;
  elsif not v_ent_found or v_ent.active is distinct from true
    or v_ent.mcq_tier is distinct from p_tier or v_ent.mcq_tier_payment_id is distinct from p_enrollment_payment_id
    or v_ent.extension_used is distinct from false or v_ent.mcq_tier_extension_payment_id is not null
    or v_ent.expires_at is null or v_ent.original_expires_at is null
    or v_ent.expires_at+interval '42 days'<p_paid_at
    or not private.website_mcq_tier_payment_valid(p_user_id,p_enrollment_payment_id)
  then
    v_review_reason := 'Same-tier extension is not eligible for this enrollment';
  elsif not exists (select 1 from public.website_payments initial_payment
       where initial_payment.id=p_enrollment_payment_id
         and date_trunc('second',initial_payment.fulfilled_at)<=p_paid_at)
  then
    v_review_reason := 'Extension payment precedes the enrollment';
  else
    -- Verified payment time determines eligibility so Stripe delivery retries do not shorten grace;
    -- existing start rule: extend from the later of current expiry and verified access activation.
    v_expires := greatest(v_ent.expires_at,v_now) + interval '4 months';
  end if;
  perform public.record_verified_website_payment(p_user_id,'mcq',p_purchase_type,p_session_id,p_payment_intent_id,p_price_id,p_amount_cents,p_currency);
  if v_review_reason is not null then
    update public.website_payment_intake set processing_status='needs_review' where stripe_checkout_session_id=p_session_id;
    return jsonb_build_object('status','needs_review','reason',v_review_reason);
  end if;
  insert into public.website_payments(user_id,program,purchase_type,stripe_checkout_session_id,
      stripe_payment_intent_id,stripe_price_id,amount_cents,currency,status,mcq_tier,mcq_tier_initial_payment_id)
    values(p_user_id,'mcq',p_purchase_type,p_session_id,p_payment_intent_id,p_price_id,p_amount_cents,p_currency,'paid',
        p_tier,p_enrollment_payment_id)
    returning id into v_payment_id;
  if p_purchase_type='initial' then
    insert into private.website_mcq_terms(user_id,mcq_tier,active,expires_at,original_expires_at,mcq_tier_payment_id,updated_at)
      values(p_user_id,p_tier,true,v_expires,v_expires,v_payment_id,v_now)
    on conflict(user_id) do update set mcq_tier=excluded.mcq_tier,active=true,expires_at=excluded.expires_at,
      original_expires_at=excluded.original_expires_at,mcq_tier_payment_id=excluded.mcq_tier_payment_id,
      extension_used=false,extension_paid_at=null,mcq_tier_extension_payment_id=null,updated_at=excluded.updated_at;
  else
    update private.website_mcq_terms
      set expires_at=v_expires,extension_used=true,extension_paid_at=p_paid_at,
        mcq_tier_extension_payment_id=v_payment_id,updated_at=v_now where user_id=p_user_id;
  end if;
  update public.website_payments set status='fulfilled',fulfilled_at=v_now where id=v_payment_id;
  perform private.website_mcq_project_study_grant(p_user_id);
  update public.website_payment_intake set processing_status='fulfilled' where stripe_checkout_session_id=p_session_id;
  return jsonb_build_object('status','fulfilled','tier',p_tier,'purchase_type',p_purchase_type,'expires_at',v_expires);
end
$function$;
