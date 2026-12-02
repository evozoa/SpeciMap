-- Events planned in advance: an area (lines or polygons), dates, and a team.
-- The first teammate to scan a tag there starts a visit: a shared event owned
-- by the plan's owner. A plan is reused, with each visit its own event.

-- A footprint is a JSON array of GeoJSON LineStrings and Polygons (outer ring
-- only), in WGS 84 longitude, latitude.
create or replace function public.valid_footprint(p jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare g jsonb; pts jsonb; c jsonb; n int := 0;
begin
  if jsonb_typeof(p) <> 'array' or jsonb_array_length(p) not between 1 and 100 then return false; end if;
  for g in select * from jsonb_array_elements(p) loop
    if g->>'type' = 'LineString' then
      pts := g->'coordinates';
      if jsonb_array_length(pts) < 2 then return false; end if;
    elsif g->>'type' = 'Polygon' then
      if jsonb_array_length(g->'coordinates') <> 1 then return false; end if;
      pts := g->'coordinates'->0;
      if jsonb_array_length(pts) < 4 or pts->0 <> pts->-1 then return false; end if;
    else
      return false;
    end if;
    n := n + jsonb_array_length(pts);
    if n > 5000 then return false; end if;
    for c in select * from jsonb_array_elements(pts) loop
      if jsonb_array_length(c) <> 2 or (c->>0)::float8 not between -180 and 180 or (c->>1)::float8 not between -85 and 85 then
        return false;
      end if;
    end loop;
  end loop;
  return true;
exception when others then
  return false;
end;
$$;

/**
 * Metres from a point to a footprint; 0 inside a polygon. Measured on the
 * Mercator map the shape was drawn on, at the point's scale, so it is exact
 * where it matters: close by. The same sums as src/plans/geo.ts.
 */
create or replace function public.footprint_distance_m(p jsonb, p_lat float8, p_lng float8)
returns float8 language plpgsql immutable set search_path = '' as $$
declare
  r constant float8 := 6378137;
  k float8 := cos(radians(p_lat));
  px float8 := r * radians(p_lng);
  py float8 := r * ln(tan(pi() / 4 + radians(p_lat) / 2));
  best float8 := 'infinity';
  g jsonb; pts jsonb; c jsonb;
  ax float8; ay float8; bx float8; by_ float8; t float8; len2 float8;
  inside boolean; is_poly boolean;
begin
  for g in select * from jsonb_array_elements(p) loop
    is_poly := g->>'type' = 'Polygon';
    pts := case when is_poly then g->'coordinates'->0 else g->'coordinates' end;
    inside := false;
    ax := null;
    for c in select * from jsonb_array_elements(pts) loop
      bx := r * radians((c->>0)::float8) - px;
      by_ := r * ln(tan(pi() / 4 + radians((c->>1)::float8) / 2)) - py;
      if ax is not null then
        len2 := (bx - ax) ^ 2 + (by_ - ay) ^ 2;
        t := case when len2 = 0 then 0 else greatest(0, least(1, -(ax * (bx - ax) + ay * (by_ - ay)) / len2)) end;
        best := least(best, sqrt((ax + t * (bx - ax)) ^ 2 + (ay + t * (by_ - ay)) ^ 2));
        if (ay > 0) <> (by_ > 0) and 0 < ax + (bx - ax) * (0 - ay) / (by_ - ay) then inside := not inside; end if;
      end if;
      ax := bx; ay := by_;
    end loop;
    if is_poly and inside then return 0; end if;
  end loop;
  return best * k;
end;
$$;

create table public.event_plans (
  id                text primary key check (id ~ '^[0-9a-f-]{36}$'),
  created_by        uuid not null references public.profiles (id) on delete cascade,
  title             text not null check (length(trim(title)) between 1 and 200),
  starts_on         date not null,
  ends_on           date not null,
  -- A new event each day (a repeated survey), or one for all the dates (a bioblitz).
  per_day           boolean not null default true,
  footprint         jsonb not null check (public.valid_footprint(footprint)),
  decimal_latitude  double precision not null check (decimal_latitude between -90 and 90),
  decimal_longitude double precision not null check (decimal_longitude between -180 and 180),
  coordinate_uncertainty_in_meters real,
  -- The width actually surveyed (e.g. a 4 m road), and how far outside the
  -- shape people are still prompted: phone GPS is often off by 5 m or more.
  survey_width_m    real check (survey_width_m > 0),
  prompt_m          int not null default 50 check (prompt_m between 50 and 200000),
  -- Once a visit has started, also suggest it to people not invited.
  nearby            boolean not null default false,
  code              text not null check (length(code) >= 16),
  locality          text,
  water_body        text,
  county            text,
  state_province    text,
  country_code      text,
  habitat           text,
  sampling_protocol text,
  event_remarks     text,
  updated_at        timestamptz not null default now(),
  check (ends_on >= starts_on)
);
create index event_plans_owner_idx on public.event_plans (created_by);

create table public.plan_members (
  plan_id   text not null references public.event_plans (id) on delete cascade,
  user_id   uuid not null references public.profiles (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (plan_id, user_id)
);
create index plan_members_user_idx on public.plan_members (user_id);

-- What a visit takes from its plan. Copied, so changing the plan later does
-- not change where an earlier survey was.
alter table public.events
  add column plan_id        text references public.event_plans (id) on delete set null,
  add column title          text,
  add column footprint      jsonb check (footprint is null or public.valid_footprint(footprint)),  -- dwc:footprintWKT
  add column survey_width_m real;
create index events_plan_idx on public.events (plan_id);

create or replace function public.on_plan(p_plan text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.event_plans p where p.id = p_plan and p.created_by = auth.uid())
      or exists (select 1 from public.plan_members m where m.plan_id = p_plan and m.user_id = auth.uid())
$$;
revoke execute on function public.on_plan(text) from public, anon;
grant execute on function public.on_plan(text) to authenticated;

alter table public.event_plans enable row level security;
alter table public.plan_members enable row level security;
create policy "plans: select" on public.event_plans for select to authenticated using (created_by = auth.uid() or public.on_plan(id));
create policy "plans: insert own" on public.event_plans for insert to authenticated with check (created_by = auth.uid());
create policy "plans: update own" on public.event_plans for update to authenticated using (created_by = auth.uid());
create policy "plans: delete own" on public.event_plans for delete to authenticated using (created_by = auth.uid());
revoke all on public.event_plans, public.plan_members from anon;
revoke update on public.event_plans from authenticated;
grant update (title, starts_on, ends_on, per_day, footprint, decimal_latitude, decimal_longitude,
  coordinate_uncertainty_in_meters, survey_width_m, prompt_m, nearby, locality, water_body, county,
  state_province, country_code, habitat, sampling_protocol, event_remarks, updated_at)
  on public.event_plans to authenticated;
revoke insert, update, delete on public.plan_members from authenticated;
create policy "plan members: select" on public.plan_members for select to authenticated using (public.on_plan(plan_id));

create or replace function public.join_plan(p_plan text, p_code text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_code text;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if public.on_plan(p_plan) then return 'member'; end if;
  select code into v_code from public.event_plans where id = p_plan;
  if not found then return 'not_found'; end if;
  if v_code is distinct from p_code then return 'bad_code'; end if;
  insert into public.plan_members (plan_id, user_id) values (p_plan, auth.uid());
  return 'member';
end;
$$;

create or replace function public.plan_people(p_plan text)
returns table (user_id uuid, name text, owner boolean)
language sql stable security definer set search_path = '' as $$
  select p.created_by, public.party_label(p.created_by, null), true
    from public.event_plans p where p.id = p_plan and public.on_plan(p_plan)
  union all
  select m.user_id, public.party_label(m.user_id, null), false
    from public.plan_members m where m.plan_id = p_plan and public.on_plan(p_plan)
$$;

/** Leave a plan, or (its owner) remove someone, which retires the invitation link. */
create or replace function public.remove_plan_member(p_plan text, p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_owner boolean := exists (select 1 from public.event_plans where id = p_plan and created_by = auth.uid());
begin
  if not v_owner and p_user is distinct from auth.uid() then
    raise exception 'Only the owner can do this' using errcode = '42501';
  end if;
  delete from public.plan_members where plan_id = p_plan and user_id = p_user;
  if v_owner and found then
    update public.event_plans set code = replace(gen_random_uuid()::text, '-', '') where id = p_plan;
  end if;
end;
$$;

/**
 * Start a visit to a plan, or join it if a teammate already has. The visit's
 * id comes from the plan and the day, so teammates who start it offline get
 * one event, not several. The plan's owner owns it. Never refused for its
 * dates: the specimens are already collected by the time this is sent.
 */
create or replace function public.start_visit(p_plan text, p_visit date, p_started timestamptz, p_until timestamptz)
returns text language plpgsql security definer set search_path = '' as $$
declare
  p public.event_plans;
  e public.events;
  v_id text := p_plan || '_' || to_char(p_visit, 'YYYY-MM-DD');
  v_started timestamptz := greatest(p_visit - interval '1 day', least(p_started, now()));
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if public.in_outing(v_id, auth.uid()) then return 'member'; end if;
  if not public.on_plan(p_plan) then return 'not_found'; end if;
  select * into p from public.event_plans where id = p_plan;
  insert into public.events (id, tag_id, created_by, is_outing, plan_id, title, event_date, footprint, survey_width_m,
      decimal_latitude, decimal_longitude, coordinate_uncertainty_in_meters, locality, water_body, county,
      state_province, country_code, habitat, sampling_protocol, event_remarks)
    values (v_id, null, p.created_by, true, p.id, p.title, v_started, p.footprint, p.survey_width_m,
      p.decimal_latitude, p.decimal_longitude, p.coordinate_uncertainty_in_meters, p.locality, p.water_body, p.county,
      p.state_province, p.country_code, p.habitat, p.sampling_protocol, p.event_remarks)
    on conflict (id) do nothing;
  select * into e from public.events where id = v_id;
  -- Someone else's event under this id is not a visit.
  if e.plan_id is distinct from p.id or e.created_by <> p.created_by or not e.is_outing then return 'not_found'; end if;
  insert into public.outing_settings (event_id, code, nearby, radius_m, join_until)
    values (v_id, replace(gen_random_uuid()::text, '-', ''), p.nearby, p.prompt_m,
            greatest(v_started, least(p_until, greatest(p_visit, p.ends_on) + interval '3 days')))
    on conflict (event_id) do nothing;
  if p.created_by <> auth.uid() then
    insert into public.event_members (event_id, user_id, status) values (v_id, auth.uid(), 'member')
      on conflict (event_id, user_id) do update set status = 'member', joined_at = now()
      where event_members.status = 'requested';
    if not public.in_outing(v_id, auth.uid()) then return 'removed'; end if;
  end if;
  return 'member';
end;
$$;

-- As before, but measured from the planned shape where there is one.
drop function public.nearby_outings(double precision, double precision);
create function public.nearby_outings(p_lat double precision, p_lng double precision)
returns table (event_id text, title text, owner text, started timestamptz, within_m int, people int, joined boolean)
language sql stable security definer set search_path = '' as $$
  select e.id, coalesce(e.title, e.locality, e.water_body, ''), public.party_label(e.created_by, null), e.event_date,
         case when d.m <= 500 then 500 when d.m <= 2000 then 2000 when d.m <= 10000 then 10000
              when d.m <= 50000 then 50000 else 200000 end,
         1 + (select count(*)::int from public.event_members m where m.event_id = e.id and m.status = 'member'),
         public.in_outing(e.id, auth.uid())
    from public.events e
    join public.outing_settings c on c.event_id = e.id and c.nearby
    cross join lateral (
      select case when e.footprint is not null
        then public.footprint_distance_m(e.footprint, p_lat, p_lng) - coalesce(e.survey_width_m, 0) / 2
        else 2 * 6371000 * asin(least(1, sqrt(
          power(sin(radians(e.decimal_latitude - p_lat) / 2), 2)
          + cos(radians(p_lat)) * cos(radians(e.decimal_latitude)) * power(sin(radians(e.decimal_longitude - p_lng) / 2), 2))))
        end as m
    ) d
   where auth.uid() is not null and p_lat between -85 and 85 and e.is_outing and e.event_end is null
     and e.event_date <= now() + interval '1 hour' and c.join_until > now()
     and d.m <= c.radius_m
   order by d.m limit 5
$$;

revoke execute on function public.join_plan(text, text), public.plan_people(text), public.remove_plan_member(text, uuid),
  public.start_visit(text, date, timestamptz, timestamptz), public.nearby_outings(double precision, double precision) from public, anon;
grant execute on function public.join_plan(text, text), public.plan_people(text), public.remove_plan_member(text, uuid),
  public.start_visit(text, date, timestamptz, timestamptz), public.nearby_outings(double precision, double precision) to authenticated;
