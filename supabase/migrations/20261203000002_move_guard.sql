-- Moving one's own capture onto someone else's tag made one a collector of
-- that tag, and so able to read its private record. A capture can now move
-- only to a tag it could have been recorded on (as "specimens: insert own").
create function public.specimen_move_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and new.tag_id is distinct from old.tag_id
     and not (public.tag_unclaimed(new.tag_id) or public.can_edit_tag(new.tag_id) or public.collected_tag(new.tag_id)) then
    raise exception 'Tag % is already used by someone else', new.tag_id using errcode = '42501';
  end if;
  -- Nor can it be handed to someone else as if they had recorded it.
  if auth.uid() is not null then new.collector_id := old.collector_id; end if;
  return new;
end;
$$;
create trigger specimens_a_move_guard before update on public.specimens
  for each row execute function public.specimen_move_guard();
