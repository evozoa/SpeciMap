-- Scanning a teammate's field sheet offers their shared event, with the
-- owner's approval. Having the sheet in hand stands in for being nearby, so
-- this works when suggestions to people nearby are off.

/**
 * Whose a scanned field sheet is:
 *   free      not used yet; printed_by is set if someone else printed it
 *   other     a specimen, subsample or box, not a field sheet
 *   readable  the user's own, or a teammate's already shared with them
 *   requested asked to join; waiting for the owner
 *   join      someone's, on a shared event the user can ask to join
 *   closed    someone's, with nothing to join
 * Otherwise only names and the date: no place, code or notes.
 */
create function public.sheet_info(p_tag text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  s public.events;
  o public.events;
  v_status text;
  v_printer uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into s from public.events where tag_id = p_tag;
  if not found then
    if not public.tag_unclaimed(p_tag) then return jsonb_build_object('state', 'other'); end if;
    select b.created_by into v_printer from public.tags t join public.tag_batches b on b.id = t.batch_id where t.id = p_tag;
    return jsonb_build_object('state', 'free')
      || case when v_printer <> auth.uid() then jsonb_build_object('printed_by', public.party_label(v_printer, null)) else '{}' end;
  end if;
  if s.created_by = auth.uid() or public.in_outing(s.parent_event_id, auth.uid()) then
    return jsonb_build_object('state', 'readable');
  end if;
  select e.* into o from public.events e join public.outing_settings c on c.event_id = e.id
   where e.id = s.parent_event_id and e.is_outing and e.event_end is null and c.join_until > now();
  if not found then return jsonb_build_object('state', 'closed'); end if;
  select status into v_status from public.event_members where event_id = o.id and user_id = auth.uid();
  if v_status = 'removed' then return jsonb_build_object('state', 'closed'); end if;
  return jsonb_build_object(
    'state', case when v_status = 'requested' then 'requested' else 'join' end,
    'event_id', o.id,
    'holder', public.party_label(s.created_by, null),
    'owner', public.party_label(o.created_by, null),
    'started', o.event_date);
end;
$$;

-- As before, plus p_sheet (older apps leave it out). A request already made
-- now keeps its answer after the time to join has passed; it used to fail.
drop function public.request_outing(text);
create function public.request_outing(p_event text, p_sheet text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare v_status text;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if public.in_outing(p_event, auth.uid()) then return 'member'; end if;
  select status into v_status from public.event_members where event_id = p_event and user_id = auth.uid();
  if found then return v_status; end if;
  if not exists (
    select 1 from public.outing_settings c join public.events e on e.id = c.event_id
     where c.event_id = p_event and e.is_outing and e.event_end is null and c.join_until > now()
       and (c.nearby or exists (select 1 from public.events s where s.tag_id = p_sheet and s.parent_event_id = p_event))
  ) then
    return 'not_found';
  end if;
  insert into public.event_members (event_id, user_id, status) values (p_event, auth.uid(), 'requested')
  on conflict (event_id, user_id) do nothing;
  select status into v_status from public.event_members where event_id = p_event and user_id = auth.uid();
  return v_status;
end;
$$;

revoke execute on function public.sheet_info(text), public.request_outing(text, text) from public, anon;
grant execute on function public.sheet_info(text), public.request_outing(text, text) to authenticated;
