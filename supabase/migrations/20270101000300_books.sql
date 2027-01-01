-- The Catalog: list, edit and delete.

-- p_page null returns every row, for the export.
create function public.list_books(p_q text, p_genre uuid, p_sub uuid, p_sort text, p_page integer)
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
    'items', (select coalesce(jsonb_agg(public.book_json(f.b) order by f.n), '[]'::jsonb)
              from found f where p_page is null or (f.n - 1) / 24 = s.page - 1),
    'total', s.total, 'page', s.page, 'pages', s.pages)
  from shown s
$$;

-- p_changes holds any of title, author, publisher, copies and subgenre_id.
create function public.edit_book(p_id uuid, p_changes jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  lib uuid;
  old_book public.books;
  new_book public.books;
  twin public.books;
begin
  select library_id into lib from public.library_members where user_id = (select auth.uid());
  if lib is null then raise exception 'not the owner' using errcode = '42501'; end if;
  perform 1 from public.libraries where id = lib for update;

  select * into old_book from public.books where id = p_id and library_id = lib;
  if not found then raise exception 'book missing' using errcode = 'LK002'; end if;

  new_book := old_book;
  new_book.title := coalesce(p_changes ->> 'title', old_book.title);
  new_book.author := coalesce(p_changes ->> 'author', old_book.author);
  new_book.publisher := coalesce(p_changes ->> 'publisher', old_book.publisher);
  new_book.copies := coalesce((p_changes ->> 'copies')::integer, old_book.copies);
  new_book.subgenre_id := coalesce((p_changes ->> 'subgenre_id')::uuid, old_book.subgenre_id);
  -- Copies may pass 1,000,000 through saves, so only a new value is checked.
  if public.book_match(new_book.title) = ''
    or (p_changes ? 'copies' and new_book.copies not between 1 and 1000000) then
    raise exception 'invalid change' using errcode = 'LK004';
  end if;

  select * into twin from public.books b
  where b.library_id = lib and b.id <> p_id
    and md5(public.book_match(b.title)) = md5(public.book_match(new_book.title))
    and md5(public.book_match(b.author)) = md5(public.book_match(new_book.author))
    and md5(public.book_match(b.publisher)) = md5(public.book_match(new_book.publisher));
  if found then
    raise exception 'duplicate' using errcode = 'LK001',
      detail = jsonb_build_array(jsonb_build_object('book', public.book_json(twin)))::text;
  end if;

  select genre_id into new_book.genre_id from public.subgenres
  where id = new_book.subgenre_id and library_id = lib;
  if not found then raise exception 'sub-genre missing' using errcode = 'LK002'; end if;

  update public.books set
    title = new_book.title, author = new_book.author, publisher = new_book.publisher,
    copies = new_book.copies, genre_id = new_book.genre_id, subgenre_id = new_book.subgenre_id,
    updated_at = now()
  where id = p_id;
  insert into public.history(library_id, actor, action, before_record, after_record)
  values (lib, (select auth.uid()), 'edited', public.book_json(old_book), public.book_json(new_book));
  return public.book_json(new_book);
end
$$;

-- Receipts stay, with book_id null, so that a repeated save does not bring the Book back.
create function public.delete_book(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  lib uuid;
  old_book public.books;
begin
  select library_id into lib from public.library_members where user_id = (select auth.uid());
  if lib is null then raise exception 'not the owner' using errcode = '42501'; end if;
  perform 1 from public.libraries where id = lib for update;

  delete from public.books where id = p_id and library_id = lib returning * into old_book;
  if not found then raise exception 'book missing' using errcode = 'LK002'; end if;
  insert into public.history(library_id, actor, action, before_record)
  values (lib, (select auth.uid()), 'deleted', public.book_json(old_book));
end
$$;

revoke all on function public.list_books(text, uuid, uuid, text, integer),
  public.edit_book(uuid, jsonb), public.delete_book(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.list_books(text, uuid, uuid, text, integer),
  public.edit_book(uuid, jsonb), public.delete_book(uuid) to authenticated;
