-- Extends the fixed-term website MCQ registry. Existing service-role settlement
-- verifies the registry, binds an extension to its initial payment, and applies
-- the same four-calendar-month dates and 42-day purchase window to every tier.
-- No Stripe prices are registered or enabled by this migration.

alter table public.program_entitlements
  drop constraint program_entitlements_mcq_tier_ck,
  add constraint program_entitlements_mcq_tier_ck CHECK ((((mcq_tier IS NULL) AND (mcq_tier_payment_id IS NULL) AND (mcq_tier_extension_payment_id IS NULL)) OR ((program = 'mcq'::text) AND (mcq_tier IS NOT NULL) AND (mcq_tier_payment_id IS NOT NULL) AND (mcq_tier = ANY (ARRAY['simulator'::text, 'ultra'::text, 'ultimate'::text, 'executive'::text])) AND ((mcq_tier_extension_payment_id IS NULL) OR ((extension_used IS TRUE) AND (mcq_tier_extension_payment_id <> mcq_tier_payment_id))))));

alter table private.website_mcq_terms
  drop constraint website_mcq_terms_mcq_tier_check,
  add constraint website_mcq_terms_mcq_tier_check CHECK ((mcq_tier = ANY (ARRAY['simulator'::text, 'ultra'::text, 'ultimate'::text, 'executive'::text])));

alter table public.website_payments
  drop constraint website_payments_tier_cycle_ck,
  add constraint website_payments_tier_cycle_ck CHECK ((((mcq_tier IS NULL) AND (mcq_tier_initial_payment_id IS NULL)) OR ((program = 'mcq'::text) AND (mcq_tier = ANY (ARRAY['simulator'::text, 'ultra'::text, 'ultimate'::text, 'executive'::text])) AND (mcq_tier IS NOT NULL) AND (((purchase_type = 'initial'::text) AND (mcq_tier_initial_payment_id IS NULL)) OR ((purchase_type = 'extension'::text) AND (mcq_tier_initial_payment_id IS NOT NULL) AND (mcq_tier_initial_payment_id <> id))))));

CREATE OR REPLACE FUNCTION private.website_mcq_has_access(p_user_id uuid, p_capability text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select case when exists(select 1 from private.website_mcq_terms t where t.user_id=p_user_id) then
    exists(select 1 from private.website_mcq_terms t
     where t.user_id=p_user_id and t.active and private.website_mcq_effective_end(t)>now()
      and private.website_mcq_tier_payment_valid(p_user_id,t.mcq_tier_payment_id)
      and ((p_capability in ('question_bank','mock_exams') and t.mcq_tier in ('simulator','ultimate'))
        or (p_capability in ('si','library','mastery') and t.mcq_tier in ('ultra','ultimate'))
        or (p_capability in ('si','executive_library','executive_questions') and t.mcq_tier='executive')))
  else coalesce((
   select case when e.mcq_tier is null then case
       when p_capability in ('question_bank','mock_exams') then private.mcq_bank_legacy_paid_access(p_user_id)
       when p_capability in ('si','library','mastery') then true else false end
      else false end
    from public.program_entitlements e where e.user_id=p_user_id and e.program='mcq' and e.active
      and (e.expires_at is null or e.expires_at>now())),false) end
$function$;

CREATE OR REPLACE FUNCTION public.website_mcq_tier_state(p_user_id uuid, p_livemode boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'tier',coalesce((select mcq_tier from private.website_mcq_terms where user_id=p_user_id),
      (select coalesce(mcq_tier,'legacy') from public.program_entitlements where user_id=p_user_id and program='mcq')),
    'effective_entitlement',(select jsonb_build_object('active',
         e.active and private.website_mcq_tier_payment_valid(p_user_id,e.mcq_tier_payment_id),
         'expires_at',private.website_mcq_effective_end(e),'extension_used',e.extension_used)
       from private.website_mcq_terms e where e.user_id=p_user_id),
    'capabilities',jsonb_build_object(
       'question_bank', private.website_mcq_has_access(p_user_id,'question_bank'),
       'mock_exams', private.website_mcq_has_access(p_user_id,'mock_exams'),
       'si', private.website_mcq_has_access(p_user_id,'si'),
       'library', private.website_mcq_has_access(p_user_id,'library'),
       'mastery', private.website_mcq_has_access(p_user_id,'mastery'),
       'executive_library', private.website_mcq_has_access(p_user_id,'executive_library'),
       'executive_questions', private.website_mcq_has_access(p_user_id,'executive_questions')),
    'checkout',jsonb_build_object(
      'initial_tiers',(select jsonb_object_agg(names.tier,exists(
        select 1 from private.website_mcq_tier_prices p
        where p.tier=names.tier and p.purchase_type='initial'
          and p.livemode=p_livemode and p.checkout_enabled and private.website_mcq_publishable(p.tier,p_livemode)
      )) from (values('simulator'),('executive'),('ultra'),('ultimate')) names(tier)),
      'extension_tiers',(select jsonb_object_agg(names.tier,exists(
        select 1 from private.website_mcq_tier_prices p
        where p.tier=names.tier and p.purchase_type='extension'
          and p.livemode=p_livemode and p.checkout_enabled and private.website_mcq_publishable(p.tier,p_livemode)
      )) from (values('simulator'),('executive'),('ultra'),('ultimate')) names(tier)),
      'extension_eligible_tier',(select e.mcq_tier from private.website_mcq_terms e
        where e.user_id=p_user_id
          and public.website_mcq_tier_extension_cycle(p_user_id,e.mcq_tier) is not null)
    )
  )
$function$;

CREATE OR REPLACE FUNCTION private.website_mcq_project_study_grant(p_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare t private.website_mcq_terms%rowtype;
declare deadline timestamptz;
declare ext_intent text;
begin
 select * into t from private.website_mcq_terms where user_id=p_user;
 if not found then return; end if;
 if t.mcq_tier in ('simulator','executive') then
   -- Restricted tiers must not inherit a generic study grant from a previous full-library term.
   update public.program_entitlements set expires_at=least(coalesce(expires_at,now()),now()),updated_at=now()
     where user_id=p_user and program='mcq' and active and (expires_at is null or expires_at>now());
   return;
 end if;
 deadline:=private.website_mcq_study_projection_end(t);
 select p.stripe_payment_intent_id into ext_intent from public.website_payments p
   where p.id=t.mcq_tier_extension_payment_id and p.user_id=p_user;
 insert into public.program_entitlements(user_id,program,active,expires_at,source,updated_at,extension_used,original_expires_at,
   extension_paid_at,extension_payment_id,mcq_tier,mcq_tier_payment_id,mcq_tier_extension_payment_id)
 values(p_user,'mcq',t.active,deadline,'stripe_website',now(),t.extension_used,t.original_expires_at,
   t.extension_paid_at,ext_intent,t.mcq_tier,t.mcq_tier_payment_id,t.mcq_tier_extension_payment_id)
 on conflict(user_id,program) do update set active=excluded.active,expires_at=excluded.expires_at,
   source=excluded.source,updated_at=excluded.updated_at,extension_used=excluded.extension_used,
   original_expires_at=excluded.original_expires_at,extension_paid_at=excluded.extension_paid_at,
   extension_payment_id=excluded.extension_payment_id,mcq_tier=excluded.mcq_tier,
   mcq_tier_payment_id=excluded.mcq_tier_payment_id,mcq_tier_extension_payment_id=excluded.mcq_tier_extension_payment_id;
end $function$;

CREATE OR REPLACE FUNCTION private.website_mcq_validate_study_grant()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare t private.website_mcq_terms%rowtype;
begin
 if new.program <> 'mcq' then return new; end if;
 perform pg_advisory_xact_lock(hashtextextended(new.user_id::text || ':mcq',0));
 select * into t from private.website_mcq_terms where user_id=new.user_id;
 if not found then return new; end if;
 if t.mcq_tier in ('simulator','executive') then
   if new.active and (new.expires_at is null or new.expires_at>now()) then
     raise exception using errcode='23514',message='A restricted MCQ term cannot have a generic study grant';
   end if;
 elsif new.mcq_tier is distinct from t.mcq_tier or new.mcq_tier_payment_id is distinct from t.mcq_tier_payment_id
    or new.mcq_tier_extension_payment_id is distinct from t.mcq_tier_extension_payment_id
    or new.source is distinct from 'stripe_website' or new.active is distinct from t.active
    or new.expires_at is distinct from private.website_mcq_study_projection_end(t) then
   raise exception using errcode='23514',message='Study entitlement must be projected from the verified website MCQ term';
 end if;
 return new;
end $function$;

CREATE OR REPLACE FUNCTION private.website_mcq_publishable(p_tier text, p_livemode boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select coalesce((
    select c.tiers_ready and case p_tier
      when 'simulator' then
         exists(select 1 from private.mcq_mock_forms where released_at is not null)
         and (select count(*) from private.generated_mcq_forms where released_at is not null)=20
         and (select count(*) from private.mcq_bank_items where released)>=c.minimum_bank_rows
      when 'ultimate' then
         exists(select 1 from private.mcq_mock_forms where released_at is not null)
         and (select count(*) from private.generated_mcq_forms where released_at is not null)=20
         and (select count(*) from private.mcq_bank_items where released)>=c.minimum_bank_rows
      when 'ultra' then true
      when 'executive' then
        exists(select 1 from public.learning_assets a
          where a.chapter_number=162 and a.published and a.title ilike '%syllabus%')
        and exists(select 1 from private.mcq_bank_items i where i.released and i.chapter_code='14.9')
        and exists(select 1 from private.mcq_bank_chapters ch
          join private.mcq_bank_items i on i.chapter_code=ch.code and i.released
          where ch.module_number=14 and ch.chapter_title ~* '^drug[[:space:]–—-]+drug interactions?$')
      else false end
    from private.website_mcq_store_control c where c.livemode=p_livemode
  ),false)
$function$;

CREATE OR REPLACE FUNCTION public.website_mcq_bank_action(p_user_id uuid, p_action text, p_module integer DEFAULT NULL::integer, p_chapter text DEFAULT NULL::text, p_competency text DEFAULT NULL::text, p_planner integer[] DEFAULT '{}'::integer[], p_track text DEFAULT 'single'::text, p_after text DEFAULT NULL::text, p_item text DEFAULT NULL::text, p_selected text[] DEFAULT '{}'::text[], p_review text DEFAULT 'all'::text, p_flagged boolean DEFAULT NULL::boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare body jsonb;
declare item private.mcq_bank_items%rowtype;
declare ref_names jsonb;
declare correct boolean;
declare executive_only boolean;
begin
  if p_user_id is null or p_action is null or p_action not in ('status','catalog','list','answer','flag') then
    return jsonb_build_object('status',400,'body',jsonb_build_object('error','Invalid action.'));
  end if;
  executive_only := private.website_mcq_has_access(p_user_id,'executive_questions');
  if not executive_only and not private.mcq_bank_paid_access(p_user_id) then
    return jsonb_build_object('status',403,'body',jsonb_build_object('error','An active paid website MCQ subscription is required.'));
  end if;
  if p_action in ('status','catalog') and not exists(select 1 from private.mcq_bank_items i
    join private.mcq_bank_chapters c on c.code=i.chapter_code
    where i.released and (not executive_only or c.module_number in (13,14))) then
    return jsonb_build_object('status',503,'body',jsonb_build_object('error','The question bank is not available yet.'));
  end if;
  if p_action='status' then
    return jsonb_build_object('status',200,'body',jsonb_build_object('state','available'));
  end if;
  if p_action='catalog' then
    select jsonb_agg(to_jsonb(q) order by q.module_number,split_part(q.code,'.',2)::int) into body from (
      select c.code,c.module_number,c.module_title,c.chapter_title,c.planner_chapter_numbers,
        count(*) filter(where i.kind='single') as single_count,
        count(*) filter(where i.kind<>'single') as additional_count
      from private.mcq_bank_chapters c join private.mcq_bank_items i on i.chapter_code=c.code and i.released
      where not executive_only or c.module_number in (13,14)
      group by c.code
    ) q;
    return jsonb_build_object('status',200,'body',jsonb_build_object('chapters',coalesce(body,'[]'::jsonb)));
  end if;
  if p_action='list' then
    if not coalesce(p_track in ('single','additional'),false)
      or not coalesce(p_review in ('all','flagged','wrong'),false)
      or (p_module is not null and p_module not between 1 and 14)
      or (p_chapter is not null and p_chapter !~ '^[1-9][0-9]?\.[1-9][0-9]?$')
      or (p_competency is not null and p_competency not in ('1A','1B','2','3','4','5','unclassified')
        and private.mcq_bank_code_domain(p_competency) is null)
      or p_planner is null or cardinality(p_planner)>40 or array_position(p_planner,null) is not null
      or not (0 < all(p_planner) and 161 >= all(p_planner))
      or (p_after is not null and p_after !~ '^NCQ-[1-9][0-9]?\.[1-9][0-9]?-S[0-9]{2}-Q[0-9]{2}$')
    then return jsonb_build_object('status',400,'body',jsonb_build_object('error','Invalid filters.')); end if;
    with matched as materialized (
      select i.id,i.chapter_code,i.kind,i.stem,i.options,i.competency_domain,i.competency_code,i.competency_status,
        coalesce(r.flagged,false) as flagged
      from private.mcq_bank_items i join private.mcq_bank_chapters c on c.code=i.chapter_code
      left join private.mcq_bank_learner_review r on r.user_id=p_user_id and r.item_id=i.id
      where i.released and (not executive_only or c.module_number in (13,14)) and ((p_track='single')=(i.kind='single'))
        and (p_review='all' or (p_review='flagged' and r.flagged) or (p_review='wrong' and r.last_correct=false))
        and (p_module is null or c.module_number=p_module)
        and (p_chapter is null or c.code=p_chapter)
        and (cardinality(p_planner)=0 or c.planner_chapter_numbers && p_planner)
        and (p_competency is null or i.competency_domain=p_competency or i.competency_code=p_competency
          or (p_competency='unclassified' and i.competency_status='unclassified'))
    ), page as (
      select * from matched where p_after is null or id>p_after order by id limit 13
    ), shown as (
      select id,chapter_code,kind,stem,competency_domain,competency_code,competency_status,flagged,
        (select coalesce(jsonb_agg(jsonb_build_object('id',o->>'id','text',o->>'text') order by n),'[]'::jsonb)
         from jsonb_array_elements(options) with ordinality t(o,n)) as options
      from page order by id limit 12
    )
    select jsonb_build_object('items',coalesce((select jsonb_agg(to_jsonb(s) order by s.id) from shown s),'[]'::jsonb),
      'next_after',case when (select count(*) from page)>12 then (select max(id) from shown) end,
      'total',(select count(*) from matched)) into body;
    return jsonb_build_object('status',200,'body',body);
  end if;
  if p_item is null or p_item !~ '^NCQ-[1-9][0-9]?\.[1-9][0-9]?-S[0-9]{2}-Q[0-9]{2}$'
    then return jsonb_build_object('status',400,'body',jsonb_build_object('error','Invalid question.')); end if;
  select i.* into item from private.mcq_bank_items i
    join private.mcq_bank_chapters c on c.code=i.chapter_code
    where i.id=p_item and i.released and (not executive_only or c.module_number in (13,14));
  if not found then return jsonb_build_object('status',404,'body',jsonb_build_object('error','Question not available.')); end if;
  if p_action='flag' then
    if p_flagged is null then
      return jsonb_build_object('status',400,'body',jsonb_build_object('error','Flag state required.'));
    end if;
    insert into private.mcq_bank_learner_review(user_id,item_id,flagged)
      values(p_user_id,item.id,p_flagged)
      on conflict(user_id,item_id) do update set flagged=excluded.flagged;
    return jsonb_build_object('status',200,'body',jsonb_build_object('id',item.id,'flagged',p_flagged));
  end if;
  if p_selected is null or cardinality(p_selected)>5 or array_position(p_selected,null) is not null
    or cardinality(p_selected)<>(select count(distinct k) from unnest(p_selected) k)
    or exists (select 1 from unnest(p_selected) k where not item.option_rationales ? k)
    or (item.kind='single' and cardinality(p_selected)<>1)
    or (item.kind='multi' and cardinality(p_selected)<1)
    or (item.kind in ('fill_in','open_response') and cardinality(p_selected)<>0)
    then return jsonb_build_object('status',400,'body',jsonb_build_object('error','Invalid answer choice.')); end if;
  -- Recheck that these exact quiz-level names remain approved. Return text only.
  if not private.mcq_bank_refs_approved(item.id,item.reference_titles) then
    return jsonb_build_object('status',503,'body',jsonb_build_object('error','This question is temporarily unavailable.'));
  end if;
  ref_names:=to_jsonb(item.reference_titles);
  if item.kind in ('fill_in','open_response') then
    body:=jsonb_build_object('id',item.id,'kind',item.kind,'expected_answer',item.expected_answer,
      'answer_rationale',item.answer_rationale,'reference_titles',ref_names);
  else
    correct:=p_selected @> item.correct_option_ids and item.correct_option_ids @> p_selected;
    -- Store only the outcome, never answer choice text or a learner's written response.
    insert into private.mcq_bank_learner_review(user_id,item_id,last_correct)
      values(p_user_id,item.id,correct)
      on conflict(user_id,item_id) do update set last_correct=excluded.last_correct;
    body:=jsonb_build_object('id',item.id,'kind',item.kind,'correct',correct,'correct_option_ids',item.correct_option_ids,
      'option_rationales',item.option_rationales,'reference_titles',ref_names);
  end if;
  return jsonb_build_object('status',200,'body',body);
end
$function$;

create or replace function private.website_neo15_payment_matches(
  p_user_id uuid, p_session_id text, p_price_id text, p_amount_cents integer, p_base_amount_cents integer
) returns boolean language sql stable set search_path = '' as $$
  select p_base_amount_cents in (70000,100000,130000,180000)
    and p_amount_cents = p_base_amount_cents * 85 / 100
    and exists (
      select 1 from private.website_neo15_redemptions
      where user_id = p_user_id and session_id = p_session_id and price_id = p_price_id
        and amount_cents = p_amount_cents and paid_at is not null
    );
$$;
