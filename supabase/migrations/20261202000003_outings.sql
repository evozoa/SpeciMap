-- Shared outings: a parent event (dwc:parentEventID) for people collecting
-- together. One person owns it; each participant keeps their own field notes
-- as a child event that only they can edit. Participants see each other's
-- notes, specimens and subsamples, and can subsample each other's specimens.

alter table public.events add column is_outing boolean not null default false;
create index events_parent_idx on public.events (parent_event_id);

-- The owner has no row: they are events.created_by.
create table public.event_members (
  event_id  text not null references public.events (id) on delete cascade,
  user_id   uuid not null references public.profiles (id) on delete cascade,
  status    text not null check (status in ('member', 'requested', 'removed')),
  joined_at timestamptz not null default now(),
  primary key (event_id, user_id)
);
create index event_members_user_idx on public.event_members (user_id);

-- The secret in the outing's QR code, and who is prompted to join rather
-- than start another: people within radius_m of it, until join_until. The
-- owner sets both, since a bioblitz covers far more than a fungal survey.
create table public.outing_settings (
  event_id text primary key references public.events (id) on delete cascade,
  code     text not null check (length(code) >= 16),
  nearby   boolean not null default true,
  radius_m int not null default 2000 check (radius_m between 50 and 200000),
  join_until timestamptz not null default now() + interval '16 hours'
);

-- ------------------------------------------------------- access functions
create or replace function public.in_outing(p_event text, p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_user is not null and (
    exists (select 1 from public.events e where e.id = p_event and e.is_outing and e.created_by = p_user)
    or exists (select 1 from public.event_members m
                where m.event_id = p_event and m.user_id = p_user and m.status = 'member'))
$$;
revoke execute on function public.in_outing(text, uuid) from public, anon, authenticated;

create or replace function public.is_outing_member(p_event text)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.in_outing(p_event, auth.uid())
$$;

/** Outings a tag belongs to: those its material was collected on. */
create or replace function public.tag_outings(p_tag text)
returns setof text language sql stable security definer set search_path = '' as $$
  select e.parent_event_id
    from public.tag_ancestry(p_tag) as a(tag)
    join public.specimens c on c.tag_id = a.tag
    join public.events e on e.id = c.event_id and e.created_by = c.collector_id
   where e.parent_event_id is not null
$$;
revoke execute on function public.tag_outings(text) from public, anon, authenticated;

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
$$;

/**
 * May this user subsample a teammate's specimen? Yes, without asking, while
 * someone on the outing still holds it (not once a museum does).
 */
create or replace function public.can_subsample_tag(p_tag text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.tag_outings(p_tag) o(id), public.tag_custody(p_tag) c
     where public.in_outing(o.id, auth.uid()) and public.in_outing(o.id, c.custodian_user))
$$;

revoke execute on function public.is_outing_member(text), public.can_subsample_tag(text) from public, anon;
grant execute on function public.is_outing_member(text), public.can_subsample_tag(text) to authenticated;

-- --------------------------------------------------------------- policies
drop policy "events: select readable" on public.events;
create policy "events: select readable" on public.events
  for select to authenticated using (
    created_by = auth.uid()
    or public.is_outing_member(id)
    or (parent_event_id is not null and public.is_outing_member(parent_event_id))
    or exists (select 1 from public.specimens s where s.event_id = events.id and s.collector_id = events.created_by)
    or exists (select 1 from public.material_samples m where m.event_id = events.id and m.created_by = events.created_by)
  );

drop policy "samples: insert" on public.material_samples;
create policy "samples: insert" on public.material_samples
  for insert to authenticated with check (
    created_by = auth.uid()
    and (public.tag_unclaimed(parent_tag_id) or public.can_edit_tag(parent_tag_id) or public.collected_tag(parent_tag_id)
         or public.can_subsample_tag(parent_tag_id)
         -- Re-sending one's own subsample after its source changed hands.
         or public.collected_tag(tag_id))
  );

alter table public.event_members enable row level security;
alter table public.outing_settings enable row level security;
revoke insert, update, delete on public.event_members from authenticated, anon;
create policy "event members: select" on public.event_members
  for select to authenticated using (user_id = auth.uid() or public.is_outing_member(event_id));

revoke update, delete on public.outing_settings from authenticated, anon;
grant update (nearby, radius_m, join_until) on public.outing_settings to authenticated;
create policy "outing settings: select" on public.outing_settings
  for select to authenticated using (public.is_outing_member(event_id));
create policy "outing settings: insert own" on public.outing_settings
  for insert to authenticated with check (
    exists (select 1 from public.events e where e.id = event_id and e.is_outing and e.created_by = auth.uid()));
create policy "outing settings: update own" on public.outing_settings
  for update to authenticated using (
    exists (select 1 from public.events e where e.id = event_id and e.created_by = auth.uid()));

-- An event can be put under an outing only by someone on it. Otherwise the
-- link is dropped, not refused: an error would hold up the specimens too.
create or replace function public.event_outing_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_old public.events;
begin
  -- An upsert of an existing event arrives here as an INSERT first.
  select * into v_old from public.events where id = new.id;
  if found then new.is_outing := v_old.is_outing; end if;
  if new.is_outing then
    new.parent_event_id := null;
  elsif new.parent_event_id is not null and auth.uid() is not null
        and new.parent_event_id is distinct from v_old.parent_event_id
        and not public.in_outing(new.parent_event_id, auth.uid()) then
    new.parent_event_id := v_old.parent_event_id;
  end if;
  return new;
end;
$$;
create trigger events_outing_guard before insert or update on public.events
  for each row execute function public.event_outing_guard();

-- -------------------------------------------------------------- functions
/** Join with the code from the QR. 'not_found' until the owner has uploaded. */
create or replace function public.join_outing(p_event text, p_code text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_code text;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if public.in_outing(p_event, auth.uid()) then return 'member'; end if;
  select code into v_code from public.outing_settings where event_id = p_event;
  if not found then return 'not_found'; end if;
  if v_code is distinct from p_code then return 'bad_code'; end if;
  insert into public.event_members (event_id, user_id, status) values (p_event, auth.uid(), 'member')
  on conflict (event_id, user_id) do update set status = 'member', joined_at = now();
  return 'member';
end;
$$;

/** Ask to join an outing found nearby; the owner answers. */
create or replace function public.request_outing(p_event text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_status text;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if public.in_outing(p_event, auth.uid()) then return 'member'; end if;
  if not exists (select 1 from public.outing_settings c join public.events e on e.id = c.event_id
                  where c.event_id = p_event and c.nearby and e.event_end is null and c.join_until > now()) then
    return 'not_found';
  end if;
  insert into public.event_members (event_id, user_id, status) values (p_event, auth.uid(), 'requested')
  on conflict (event_id, user_id) do nothing;
  select status into v_status from public.event_members where event_id = p_event and user_id = auth.uid();
  return v_status;
end;
$$;

create or replace function public.answer_outing_request(p_event text, p_user uuid, p_accept boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.events e where e.id = p_event and e.is_outing and e.created_by = auth.uid()) then
    raise exception 'Only the owner can do this' using errcode = '42501';
  end if;
  update public.event_members set status = case when p_accept then 'member' else 'removed' end, joined_at = now()
   where event_id = p_event and user_id = p_user and status = 'requested';
end;
$$;

/** Remove someone (owner only): their notes leave the outing, and the old QR code stops working. */
create or replace function public.remove_outing_member(p_event text, p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.events e where e.id = p_event and e.is_outing and e.created_by = auth.uid()) then
    raise exception 'Only the owner can do this' using errcode = '42501';
  end if;
  update public.event_members set status = 'removed' where event_id = p_event and user_id = p_user;
  update public.events set parent_event_id = null, updated_at = now() where parent_event_id = p_event and created_by = p_user;
  update public.outing_settings set code = replace(gen_random_uuid()::text, '-', '') where event_id = p_event;
end;
$$;

/** Leave an outing: one's own notes and specimens go back to being one's own. */
create or replace function public.leave_outing(p_event text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.event_members where event_id = p_event and user_id = auth.uid() and status <> 'removed';
  update public.events set parent_event_id = null, updated_at = now()
   where parent_event_id = p_event and created_by = auth.uid() and not public.in_outing(p_event, auth.uid());
end;
$$;

/** Everyone on the user's outings, plus the user's own unanswered requests. */
create or replace function public.my_outing_people()
returns table (event_id text, user_id uuid, name text, status text)
language sql stable security definer set search_path = '' as $$
  with mine as (
    select e.id, e.created_by from public.events e where e.is_outing and public.in_outing(e.id, auth.uid())
  )
  select m.id, m.created_by, public.party_label(m.created_by, null), 'owner' from mine m
  union all
  select m.id, p.user_id, public.party_label(p.user_id, null), p.status
    from mine m join public.event_members p on p.event_id = m.id
   where p.status = 'member' or (p.status = 'requested' and m.created_by = auth.uid())
  union all
  select p.event_id, p.user_id, '', p.status from public.event_members p
   where p.user_id = auth.uid() and p.status <> 'member'
$$;

/**
 * Outings under way whose area includes this point, so people join one
 * rather than start another. Gives a distance band, not a position or code.
 */
create or replace function public.nearby_outings(p_lat double precision, p_lng double precision)
returns table (event_id text, title text, owner text, started timestamptz, within_m int, people int, joined boolean)
language sql stable security definer set search_path = '' as $$
  select e.id, coalesce(e.locality, e.water_body, ''), public.party_label(e.created_by, null), e.event_date,
         case when d.m <= 500 then 500 when d.m <= 2000 then 2000 when d.m <= 10000 then 10000
              when d.m <= 50000 then 50000 else 200000 end,
         1 + (select count(*)::int from public.event_members m where m.event_id = e.id and m.status = 'member'),
         public.in_outing(e.id, auth.uid())
    from public.events e
    join public.outing_settings c on c.event_id = e.id and c.nearby
    cross join lateral (
      select 2 * 6371000 * asin(least(1, sqrt(
        power(sin(radians(e.decimal_latitude - p_lat) / 2), 2)
        + cos(radians(p_lat)) * cos(radians(e.decimal_latitude)) * power(sin(radians(e.decimal_longitude - p_lng) / 2), 2)))) as m
    ) d
   where auth.uid() is not null and e.is_outing and e.event_end is null
     and e.event_date <= now() + interval '1 hour' and c.join_until > now()
     and d.m <= c.radius_m
   order by d.m limit 5
$$;

revoke execute on function public.leave_outing(text), public.join_outing(text, text), public.request_outing(text),
  public.answer_outing_request(text, uuid, boolean), public.remove_outing_member(text, uuid),
  public.my_outing_people(), public.nearby_outings(double precision, double precision) from public, anon;
grant execute on function public.leave_outing(text), public.join_outing(text, text), public.request_outing(text),
  public.answer_outing_request(text, uuid, boolean), public.remove_outing_member(text, uuid),
  public.my_outing_people(), public.nearby_outings(double precision, double precision) to authenticated;
