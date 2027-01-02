-- An import can be seen and removed again.

-- {"items": [{id,created_at,books,copies,edited,scanned}]}, newest first. The numbers are what is there
-- now. An import that is removed or has no Books left is not listed.
create function public.list_imports() returns jsonb
language sql stable security invoker set search_path = '' as $$
  -- Each list once, and not again for each of 10,000 Books.
  with changed as materialized (
    select distinct before_record ->> 'id' as id from public.history where action = 'edited'
  ), scanned as materialized (
    select distinct book_id from public.receipts where book_id is not null
  ), removed as materialized (
    select after_record ->> 'import_id' as id from public.history where action = 'import_removed'
  ), import as materialized (
    select id, created_at, after_record -> 'book_ids' as book_ids from public.history
    where action = 'imported' and id::text not in (select id from removed)
  ), found as (
    select h.id, h.created_at, count(*) as books, sum(b.copies) as copies,
      count(*) filter (where b.id::text in (select id from changed)) as edited,
      count(*) filter (where b.id in (select book_id from scanned)) as scanned
    from import h
    cross join lateral jsonb_array_elements_text(h.book_ids) as i(id)
    join public.books b on b.id = i.id::uuid
    group by h.id, h.created_at
  )
  select jsonb_build_object('items',
    coalesce(jsonb_agg(to_jsonb(f) order by f.created_at desc, f.id), '[]'::jsonb)) from found f
$$;

-- Deletes the Books that an import added. One that was scanned since (it has a receipt) stays, without
-- the copies of the file. Output {books,copies,kept}: what is gone, and how many Books stay.
-- A second call changes nothing and gives the first reply.
-- To undo it by hand: insert into public.books select b.* from public.history h, jsonb_populate_recordset(
-- null::public.books, h.before_record -> 'books') b where h.id = ...; `kept` has the old copies.
create function public.remove_import(p_import uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  lib uuid;
  ids jsonb;
  old jsonb;
  result jsonb;
begin
  select library_id into lib from public.library_members where user_id = (select auth.uid());
  if lib is null then raise exception 'not the owner' using errcode = '42501'; end if;
  perform 1 from public.libraries where id = lib for update;

  select after_record into result from public.history
  where library_id = lib and action = 'import_removed' and after_record ->> 'import_id' = p_import::text;
  if found then return result - 'import_id'; end if;
  select after_record -> 'book_ids' into ids from public.history
  where id = p_import and library_id = lib and action = 'imported';
  if not found then raise exception 'import missing' using errcode = 'LK002'; end if;

  with mine as materialized (
    select b.id, b.copies, exists (select 1 from public.receipts r where r.book_id = b.id) as scanned
    from jsonb_array_elements_text(ids) as i(id)
    join public.books b on b.id = i.id::uuid and b.library_id = lib
  ), gone as (
    delete from public.books b using mine m where b.id = m.id and not m.scanned returning b.*
  ), stays as materialized (
    -- The import gave the copies from before the first change, or the ones of now without a change.
    -- Two copies that were added in one save have the same time, and the lower number was first.
    -- Grouped and not joined: without statistics, a join compares every Book with every change.
    select id, (array_agg(copies order by at, copies))[1] as from_file,
      max(copies) filter (where at = 'infinity') as old_copies
    from (
      select m.id, m.copies, 'infinity'::timestamptz as at from mine m where m.scanned
      union all
      select (h.before_record ->> 'id')::uuid, (h.before_record ->> 'copies')::integer, h.created_at
      from public.history h
      where h.library_id = lib and h.action in ('copies_added', 'edited')
        and h.before_record ->> 'id' in (select m.id::text from mine m where m.scanned)
    ) as c
    group by id
  ), kept as (
    update public.books b set copies = greatest(1, s.old_copies - s.from_file), updated_at = now()
    from stays s where b.id = s.id
    returning b.id, s.old_copies, b.copies
  )
  -- The whole rows. book_json for each of 10,000 Books takes longer than a second.
  select jsonb_build_object(
      'books', (select coalesce(jsonb_agg(to_jsonb(g)), '[]'::jsonb) from gone g),
      'kept', (select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'copies', k.old_copies)),
                               '[]'::jsonb) from kept k)),
    jsonb_build_object(
      'import_id', p_import,
      'books', (select count(*) from gone),
      'copies', (select coalesce(sum(g.copies), 0) from gone g)
              + (select coalesce(sum(k.old_copies - k.copies), 0) from kept k),
      'kept', (select count(*) from kept))
  into old, result;

  insert into public.history (library_id, actor, action, before_record, after_record)
  values (lib, (select auth.uid()), 'import_removed', old, result);
  return result - 'import_id';
end $$;

-- As before, except that an import which was removed is refused (LK005): its first reply would say that
-- its Books are there. Keeps its grants.
create or replace function public.import_books(p_import uuid, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  lib uuid;
  result jsonb;
  wrong boolean;
  homeless boolean;
begin
  select library_id into lib from public.library_members where user_id = (select auth.uid());
  if lib is null then raise exception 'not the owner' using errcode = '42501'; end if;
  perform 1 from public.libraries where id = lib for update;

  select after_record into result from public.history
  where id = p_import and library_id = lib and action = 'imported';
  if found then
    if exists (select 1 from public.history where library_id = lib and action = 'import_removed'
               and after_record ->> 'import_id' = p_import::text) then
      raise exception 'import removed' using errcode = 'LK005';
    end if;
    return result - 'book_ids';
  end if;

  -- The matching rule is slow for so many rows, so nothing computes it twice. The lock above keeps
  -- every other writer away, and books_match_idx still refuses a second copy of a Book.
  with item as materialized (
    select e.n, i.*, md5(public.book_match(i.title)) as t, md5(public.book_match(i.author)) as a,
      md5(public.book_match(i.publisher)) as p
    from jsonb_array_elements(p_items) with ordinality as e(item, n)
    cross join lateral jsonb_to_record(e.item) as i(title text, author text, publisher text,
      subgenre_id uuid, copies integer)
  ), book as materialized (
    -- Cut off above the limit: too many copies are refused below, not by the size of the column.
    select distinct on (t, a, p) *,
      least(coalesce(sum(copies) over (partition by t, a, p), 0), 1000001) as total
    from item order by t, a, p, n
  ), added as (
    insert into public.books (library_id, title, author, publisher, copies, genre_id, subgenre_id)
    select lib, b.title, b.author, b.publisher, b.total, s.genre_id, s.id
    from book b join public.subgenres s on s.library_id = lib and s.id = b.subgenre_id
    where not exists (
      select 1 from public.books old
      where old.library_id = lib and md5(public.book_match(old.title)) = b.t
        and md5(public.book_match(old.author)) = b.a and md5(public.book_match(old.publisher)) = b.p)
    returning id, copies
  )
  select jsonb_build_object(
      'books', count(*), 'copies', coalesce(sum(copies), 0),
      'in_catalog', (select count(*) from book) - count(*),
      'book_ids', coalesce(jsonb_agg(id), '[]'::jsonb)),
    (select bool_or(t is null or t = md5('') or copies is null or copies not between 1 and 1000000)
       from item) or (select bool_or(total > 1000000) from book),
    (select bool_or(not exists (select 1 from public.subgenres s
                                where s.library_id = lib and s.id = i.subgenre_id)) from item i)
  into result, wrong, homeless from added;
  -- The API checks these too, but the owner can call this function without it. An error undoes the insert.
  if wrong then raise exception 'blank title or copies out of range' using errcode = 'LK004'; end if;
  if homeless then raise exception 'sub-genre missing' using errcode = 'LK002'; end if;

  insert into public.history (id, library_id, actor, action, after_record)
  values (p_import, lib, (select auth.uid()), 'imported', result);
  return result - 'book_ids';
end $$;

revoke all on function public.list_imports(), public.remove_import(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.list_imports(), public.remove_import(uuid) to authenticated;
