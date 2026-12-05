-- Executive uses the same ten existing syllabus topics as Ultra and Ultimate.
-- No separate drug–drug interaction chapter is required or granted.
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
          join storage.objects o on o.bucket_id='executive-learning' and o.name=a.id::text || '.pdf'
          join storage.buckets b on b.id=o.bucket_id and not b.public
          where a.chapter_number=162 and a.published
            and a.structured_content->>'provider'='executive_storage')
        and not exists (
          select 1 from generate_series(152,161) n(chapter_number)
          where not exists (select 1 from public.learning_assets a
            where a.chapter_number=n.chapter_number and a.published)
        )
        and not exists (
          select 1 from generate_series(1,10) n(chapter_number)
          where not exists (select 1 from private.mcq_bank_items i
            where i.chapter_code='14.' || n.chapter_number::text and i.released)
        )
      else false end
    from private.website_mcq_store_control c where c.livemode=p_livemode
  ),false)
$function$;
