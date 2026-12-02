-- Closes two ways to learn about someone else's records by pointing at them.
-- Tag numbers are readable by every account, so a link proves nothing.

-- 1. Linking your own specimen to a stranger's private lot and making it
--    public showed roughly where that lot was collected.
create or replace function public.public_tag_info(p_tag text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_e record; v_s record; v_b record; v_first record; v_ev record; v_root text; v_round boolean;
begin
  select * into v_e from public.material_entities where tag_id = p_tag;
  -- FOUND, not "v_e is not null": a row with any null column isn't "not null".
  if found then
    if v_e.visibility <> 'public' then return null; end if;
    select a.tag into v_root from public.tag_ancestry(p_tag) as a(tag)
     where not exists (select 1 from public.material_entities e where e.tag_id = a.tag and e.parent_tag_id is not null)
     limit 1;
    v_round := v_e.generalize_public
      or coalesce((select e.generalize_public from public.material_entities e where e.tag_id = v_root), true);
    -- Anyone can name any tag as their specimen's lot, so the lot's place is
    -- shown only if the same person recorded it, or it is public itself.
    if v_root <> p_tag and not exists (
      select 1 from public.material_entities r
       where r.tag_id = v_root and (r.visibility = 'public' or r.created_by = v_e.created_by)
    ) then
      v_root := null;
    end if;
    select * into v_first from public.specimens where tag_id = v_root order by captured_at limit 1;
    select * into v_ev from public.events
     where id = (select c.event_id from public.specimens c
                  where c.tag_id = v_root and c.event_id is not null order by c.captured_at limit 1);
    return jsonb_build_object(
      'rank', v_e.kind,
      'species', (select c.species from public.specimens c where c.tag_id = p_tag and c.species is not null
                   order by coalesce(c.identified_at, c.captured_at) desc limit 1),
      'composition', v_e.composition,
      'individualCount', v_e.individual_count,
      'catalogNumber', v_e.catalog_number,
      'custodian', public.party_label(v_e.custodian_user, v_e.custodian_org),
      'year', extract(year from v_first.captured_at),
      'lat', case when v_round then round(v_first.lat::numeric, 1) else v_first.lat end,
      'lng', case when v_round then round(v_first.lng::numeric, 1) else v_first.lng end,
      'generalized', v_round,
      'county', v_ev.county, 'stateProvince', v_ev.state_province, 'countryCode', v_ev.country_code,
      'waterBody', v_ev.water_body);
  end if;
  select * into v_s from public.material_samples where tag_id = p_tag;
  if found then
    if v_s.visibility <> 'public' then return null; end if;
    return jsonb_build_object(
      'rank', 'subsample',
      'sampleType', v_s.sample_type, 'preservation', v_s.preservation,
      'catalogNumber', v_s.catalog_number,
      'custodian', public.party_label(v_s.custodian_user, v_s.custodian_org),
      'year', extract(year from v_s.collected_at),
      'parent', v_s.parent_tag_id);
  end if;
  select * into v_b from public.containers where tag_id = p_tag;
  if not found or v_b.visibility <> 'public' then return null; end if;
  return jsonb_build_object(
    'rank', 'container', 'size', v_b.size, 'label', v_b.label,
    'custodian', public.party_label(v_b.custodian_user, v_b.custodian_org),
    'itemCount', (select count(*) from public.container_items i where i.box_tag = p_tag),
    'capacity', v_b.capacity);
end;
$$;

-- 2. Recording a capture "during" a stranger's event let you read the event.
--    An event now comes with its own collector's captures and subsamples.
drop policy "events: select readable" on public.events;
create policy "events: select readable" on public.events
  for select to authenticated using (
    created_by = auth.uid()
    or exists (select 1 from public.specimens s where s.event_id = events.id and s.collector_id = events.created_by)
    or exists (select 1 from public.material_samples m where m.event_id = events.id and m.created_by = events.created_by)
  );
