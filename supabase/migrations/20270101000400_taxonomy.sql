-- One change to the genre list: {action, ...}, as in the parent spec.
-- Returns the new list. Every check runs after the library lock, so changes and
-- saves that run at the same time cannot break the rules.
create function public.change_taxonomy(p_input jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  lib uuid;
  action text := p_input ->> 'action';
  new_name text := btrim(p_input ->> 'name');
  target uuid;  -- the genre or sub-genre being changed
  genre uuid;   -- that genre, or the sub-genre's genre
  sub uuid;     -- null when the change is about a whole genre
  dest_genre uuid;
  dest_sub uuid;
  ids uuid[];
  pos integer;
begin
  select library_id into lib from public.library_members where user_id = (select auth.uid());
  if lib is null then raise exception 'not the owner' using errcode = '42501'; end if;
  perform 1 from public.libraries where id = lib for update;

  if action = 'add_genre' then
    insert into public.genres (library_id, name, position)
    select lib, new_name, coalesce(max(position) + 1, 0) from public.genres where library_id = lib
    returning id into genre;
    insert into public.subgenres (library_id, genre_id, name, position)
    values (lib, genre, btrim(p_input ->> 'subgenre_name'), 0);
    return public.get_taxonomy();
  end if;

  target := (p_input ->> case when action = 'add_subgenre' then 'genre_id' else 'id' end)::uuid;
  if action in ('rename_subgenre', 'move_subgenre', 'delete_subgenre') then
    select genre_id, id into genre, sub from public.subgenres where library_id = lib and id = target;
  elsif action in ('add_subgenre', 'rename_genre', 'move_genre', 'delete_genre') then
    select id into genre from public.genres where library_id = lib and id = target;
  else
    raise exception 'unknown action' using errcode = 'LK004';
  end if;
  if genre is null then raise exception 'not found' using errcode = 'LK002'; end if;

  if action = 'add_subgenre' then
    insert into public.subgenres (library_id, genre_id, name, position)
    select lib, genre, new_name, coalesce(max(position) + 1, 0)
    from public.subgenres where genre_id = genre;

  elsif action = 'rename_genre' then
    update public.genres set name = new_name where id = genre;
  elsif action = 'rename_subgenre' then
    update public.subgenres set name = new_name where id = sub;

  elsif action in ('move_genre', 'move_subgenre') then
    if sub is null then
      ids := array(select id from public.genres
                   where library_id = lib and id <> target order by position, id);
    else
      ids := array(select id from public.subgenres
                   where genre_id = genre and id <> target order by position, id);
    end if;
    -- numeric, because any large position means the end.
    pos := least((p_input ->> 'position')::numeric, cardinality(ids));
    ids := ids[:pos] || target || ids[pos + 1:];
    if sub is null then
      update public.genres g set position = o.n - 1
      from unnest(ids) with ordinality o(id, n) where g.id = o.id;
    else
      update public.subgenres s set position = o.n - 1
      from unnest(ids) with ordinality o(id, n) where s.id = o.id;
    end if;

  else
    if sub is null then
      perform 1 from public.genres where library_id = lib and id <> genre;
    else
      perform 1 from public.subgenres where genre_id = genre and id <> sub;
    end if;
    if not found then raise exception 'last one' using errcode = 'LK004'; end if;

    perform 1 from public.books
    where library_id = lib and genre_id = genre and (sub is null or subgenre_id = sub);
    if found then
      if p_input ->> 'move_books_to' is null then
        raise exception 'in use' using errcode = 'LK003';
      end if;
      select genre_id, id into dest_genre, dest_sub from public.subgenres
      where library_id = lib and id = (p_input ->> 'move_books_to')::uuid;
      if dest_sub is null then raise exception 'not found' using errcode = 'LK002'; end if;
      if dest_sub = sub or (sub is null and dest_genre = genre) then
        raise exception 'target is being deleted' using errcode = 'LK004';
      end if;
      update public.books set genre_id = dest_genre, subgenre_id = dest_sub, updated_at = now()
      where library_id = lib and genre_id = genre and (sub is null or subgenre_id = sub);
    end if;
    delete from public.subgenres where genre_id = genre and (sub is null or id = sub);
    if sub is null then delete from public.genres where id = genre; end if;
  end if;

  return public.get_taxonomy();
end
$$;

revoke all on function public.change_taxonomy(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.change_taxonomy(jsonb) to authenticated;
