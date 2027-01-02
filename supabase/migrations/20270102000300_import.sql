-- The import of an Excel file, and an export that is fast enough for its many books.

-- Input [{title,author,publisher}]. Output, in the same order, [[first, known]]: the place in
-- the input (from 1) where this book comes first, and whether the Catalog has it already.
create function public.match_books(p_items jsonb) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with item as materialized (
    select e.n, md5(public.book_match(i.title)) as t, md5(public.book_match(i.author)) as a,
      md5(public.book_match(i.publisher)) as p
    from jsonb_array_elements(p_items) with ordinality as e(item, n)
    cross join lateral jsonb_to_record(e.item) as i(title text, author text, publisher text)
  ), book as materialized (
    select md5(public.book_match(title)) as t, md5(public.book_match(author)) as a,
      md5(public.book_match(publisher)) as p
    from public.books
  ), matched as (
    select n, min(n) over (partition by t, a, p) as first,
      (t, a, p) in (select t, a, p from book) as known
    from item
  )
  select coalesce(jsonb_agg(jsonb_build_array(first, known) order by n), '[]'::jsonb) from matched
$$;

-- Input [{title,author,publisher,subgenre_id,copies}]. All rows or none. Rows of the same book become
-- one Book with the copies added up, in the sub-genre of the first. A Book of the Catalog is left alone.
-- p_import is the ID of the history row: a second call with it changes nothing and gives the first reply.
create function public.import_books(p_import uuid, p_items jsonb) returns jsonb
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
  if found then return result - 'book_ids'; end if;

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

-- As before, except for the export (p_page null): it gives only what the CSV holds, in one join.
-- book_json for each of 10,000 Books takes longer than a second. Keeps its grants.
create or replace function public.list_books(p_q text, p_genre uuid, p_sub uuid, p_sort text, p_page integer)
returns jsonb
language sql stable security invoker set search_path = '' as $$
  with found as (
    select b, row_number() over (
      order by case when p_sort = 'copies' then b.copies end desc, lower(b.title), b.id) as n
    from public.books b
    where (p_genre is null or b.genre_id = p_genre)
      and (p_sub is null or b.subgenre_id = p_sub)
      and position(lower(coalesce(p_q, '')) in
                   lower(b.title || ' ' || b.author || ' ' || b.publisher)) > 0
  ), size as (
    select count(*) as total, greatest(ceil(count(*) / 24.0), 1)::integer as pages from found
  ), shown as (
    select total, pages, least(greatest(p_page, 1), pages) as page from size
  )
  select jsonb_build_object(
    'items', case when p_page is null then
        (select coalesce(jsonb_agg(jsonb_build_object(
            'title', (f.b).title, 'author', (f.b).author, 'publisher', (f.b).publisher,
            'copies', (f.b).copies, 'genre', g.name, 'subgenre', s.name) order by f.n), '[]'::jsonb)
         from found f join public.subgenres s on s.id = (f.b).subgenre_id
         join public.genres g on g.id = s.genre_id)
      else
        (select coalesce(jsonb_agg(public.book_json(f.b) order by f.n), '[]'::jsonb)
         from found f where (f.n - 1) / 24 = s.page - 1)
      end,
    'total', s.total, 'page', s.page, 'pages', s.pages)
  from shown s
$$;

revoke all on function public.match_books(jsonb), public.import_books(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.match_books(jsonb), public.import_books(uuid, jsonb) to authenticated;
