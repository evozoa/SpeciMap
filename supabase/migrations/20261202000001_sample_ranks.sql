-- Sample ranks: mixed lot > sorted lot > individual > subsample. Every level
-- is optional and each item has one parent (parent_tag_id).
--
-- 'specimen' used to cover both a lot of one species and a single fish. App
-- versions from before this change still send it, so it is translated here
-- rather than refused: an upload must never fail because a phone is old.

alter table public.material_entities drop constraint material_entities_kind_check;
alter table public.material_entities alter column kind set default 'individual';

create or replace function public.material_entity_rank()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.kind = 'specimen' then
    -- A sorted lot can be down to one fish; an old app can't say so.
    new.kind := case
      when new.individual_count > 1 then 'sorted_lot'
      when tg_op = 'UPDATE' and old.kind = 'sorted_lot' then 'sorted_lot'
      else 'individual' end;
  elsif new.kind = 'individual' and new.individual_count > 1 then
    new.kind := 'sorted_lot';
  end if;
  return new;
end;
$$;
create trigger material_entities_rank
  before insert or update on public.material_entities
  for each row execute function public.material_entity_rank();

update public.material_entities set kind = kind where kind = 'specimen';
alter table public.material_entities add constraint material_entities_kind_check
  check (kind in ('individual', 'sorted_lot', 'mixed_lot'));

-- ---------------------------------------------------------- parent links
/** A tag and everything above it (its lots, or the specimen it came from). */
create or replace function public.tag_ancestry(p_tag text)
returns setof text language sql stable security definer set search_path = '' as $$
  with recursive links as (
    select e.tag_id, e.parent_tag_id from public.material_entities e where e.parent_tag_id is not null
    union all
    select s.tag_id, s.parent_tag_id from public.material_samples s
  ), up (tag) as (
    select p_tag
    union  -- not "union all": stops even if links form a loop
    select l.parent_tag_id from links l join up on l.tag_id = up.tag
  )
  select tag from up
$$;
revoke execute on function public.tag_ancestry(text) from public, anon, authenticated;

-- No loops (A from B, B from A). The app checks first; this catches two
-- phones linking in opposite directions while offline.
create or replace function public.material_entity_no_loop()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.parent_tag_id is not null
     and (tg_op = 'INSERT' or new.parent_tag_id is distinct from old.parent_tag_id)
     and new.tag_id in (select public.tag_ancestry(new.parent_tag_id)) then
    -- Keep the earlier link: an error would block the phone's other edits.
    new.parent_tag_id := case when tg_op = 'UPDATE' then old.parent_tag_id end;
  end if;
  return new;
end;
$$;
create trigger material_entities_no_loop
  before insert or update on public.material_entities
  for each row execute function public.material_entity_no_loop();

create or replace function public.material_sample_no_loop()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (tg_op = 'INSERT' or new.parent_tag_id is distinct from old.parent_tag_id)
     and new.tag_id in (select public.tag_ancestry(new.parent_tag_id)) then
    raise exception 'Subsample % and its source point at each other', new.tag_id using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger material_samples_no_loop
  before insert or update on public.material_samples
  for each row execute function public.material_sample_no_loop();

-- ------------------------------------------------------------ public view
-- A fish sorted out of a lot was collected where and when the lot was, not
-- where it was sorted. Exact coordinates need both to allow them.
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
