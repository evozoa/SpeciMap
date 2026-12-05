-- Who can do what with a specimen or subsample, by the tag on it:
--   printed the tag   always reads, whoever uses the tag and holds it now
--   recorded it       reads always; edits while they hold it
--   holds it          edits (custody passes by an accepted transfer)

-- ------------------------------------------------------- printers can read
-- A tag's batch is set when its sheet is printed and can't be changed, so
-- no one can make themselves the printer of a tag already in use.
create function public.printed_tag(p_tag text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.tags t join public.tag_batches b on b.id = t.batch_id
                  where t.id = p_tag and b.created_by = auth.uid())
$$;
revoke execute on function public.printed_tag(text) from public, anon;
grant execute on function public.printed_tag(text) to authenticated;

create or replace function public.can_read_tag(p_tag text)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.collected_tag(p_tag)
      or exists (
        select 1 from public.tag_custody(p_tag) c
         where c.custodian_user = auth.uid()
            or (c.custodian_org is not null and public.is_member(c.custodian_org))
            or c.visibility = 'public'
            or (c.visibility = 'shared' and exists (
                  select 1 from public.object_shares sh
                   where sh.tag_id = p_tag
                     and (sh.user_id = auth.uid() or (sh.org_id is not null and public.is_member(sh.org_id)))))
      )
      or exists (select 1 from public.tag_outings(p_tag) o(id) where public.in_outing(o.id, auth.uid()))
      or public.printed_tag(p_tag)
$$;

-- ----------------------------------------- collectors, after handing it over
-- Their captures stay as they were at the transfer. Edits are ignored, not
-- refused: an error would hold up everything else on an offline phone. New
-- captures are still accepted, since they may have been made before it.
create function public.specimen_custody_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v public.specimens;
begin
  if auth.uid() is null or public.can_edit_tag(old.tag_id) or public.tag_unclaimed(old.tag_id) then return new; end if;
  v := old;
  -- Their own iNaturalist observation, so it isn't posted twice.
  v.inat_observation_id := coalesce(old.inat_observation_id, new.inat_observation_id);
  return v;
end;
$$;
create trigger specimens_b_custody_guard before update on public.specimens
  for each row execute function public.specimen_custody_guard();

drop policy "specimens: delete own" on public.specimens;
create policy "specimens: delete own" on public.specimens
  for delete to authenticated using (collector_id = auth.uid() and public.can_edit_tag(tag_id));
drop policy "photos: delete own" on public.specimen_photos;
create policy "photos: delete own" on public.specimen_photos
  for delete to authenticated using (
    exists (select 1 from public.specimens s
             where s.id = specimen_id and s.collector_id = auth.uid() and public.can_edit_tag(s.tag_id)));

-- --------------------------------------------- identification by the holder
-- Each capture keeps its collector's own identification. Someone who holds
-- a specimen they didn't capture records theirs here; the newest is shown.
-- { species, taxon_id, taxon_name, taxon_rank, identified_by, identified_at }
alter table public.material_entities add column identification jsonb
  check (identification is null or (jsonb_typeof(identification) = 'object' and length(identification::text) < 2000));
grant update (identification) on public.material_entities to authenticated;

create function public.entity_identification_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and new.identification is not null and new.identification is distinct from old.identification then
    new.identification := new.identification || jsonb_build_object(
      'identified_by', auth.uid(),
      'identified_at', least(coalesce((new.identification ->> 'identified_at')::timestamptz, now()), now()));
  end if;
  return new;
end;
$$;
create trigger material_entities_identification_guard before update on public.material_entities
  for each row execute function public.entity_identification_guard();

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
      'species', (select i.species from (
                    select c.species, coalesce(c.identified_at, c.captured_at) as at from public.specimens c
                     where c.tag_id = p_tag and c.species is not null
                    union all
                    select v_e.identification ->> 'species', (v_e.identification ->> 'identified_at')::timestamptz
                     where v_e.identification ->> 'species' <> '') i
                   order by i.at desc limit 1),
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
