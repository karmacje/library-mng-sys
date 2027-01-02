-- Cover photos: a private bucket, and which Book each photo belongs to.
-- The browser sends and reads the photos itself, as <user id>/<receipt>.jpg.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('covers', 'covers', false, 614400, '{image/jpeg}')
on conflict (id) do update set public = excluded.public,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Select, insert, update and delete. Row level security is already on for this table.
create policy covers_owner on storage.objects for all to authenticated
  using (bucket_id = 'covers' and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.my_library()) is not null)
  with check (bucket_id = 'covers' and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.my_library()) is not null);

alter table public.receipts
  add column photo boolean not null default false,
  add column created_at timestamptz not null default now();
-- book_json reads them as the owner. Writing stays with save_books.
create policy receipt_owner on public.receipts for select to authenticated
  using (library_id = (select public.my_library()));
grant select on public.receipts to authenticated;

-- The functions below replace the older ones and keep their grants.

-- `photos`: the paths in the bucket, oldest first. Found with receipts_book_idx.
create or replace function public.book_json(b public.books) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', b.id, 'title', b.title, 'author', b.author, 'publisher', b.publisher, 'copies', b.copies,
    'genre_id', g.id, 'genre', g.name, 'subgenre_id', s.id, 'subgenre', s.name,
    'photos', (select coalesce(jsonb_agg(r.actor::text || '/' || r.receipt::text || '.jpg'
                                         order by r.created_at, r.receipt), '[]'::jsonb)
               from public.receipts r where r.book_id = b.id and r.photo))
  from public.subgenres s join public.genres g on g.id = s.genre_id
  where s.id = b.subgenre_id
$$;

-- An item may also hold `photo`: its photo is in the bucket.
create or replace function public.save_books(p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  lib uuid;
  r record;
  old public.books;
  new public.books;
  saved uuid;
  outcome text;
  old_json jsonb;
  results jsonb := '[]';
  undecided jsonb := '[]';
begin
  select library_id into lib from public.library_members where user_id = (select auth.uid());
  if lib is null then raise exception 'not the owner' using errcode = '42501'; end if;
  perform 1 from public.libraries where id = lib for update;

  for r in
    select i.* from jsonb_array_elements(p_items) with ordinality as e(item, n)
    cross join lateral jsonb_to_record(e.item) as i(receipt uuid, title text, author text,
      publisher text, subgenre_id uuid, copies integer, duplicate_action text, photo boolean)
    order by e.n
  loop
    select book_id into saved from public.receipts where library_id = lib and receipt = r.receipt;
    if found then
      -- An earlier try, whose answer was lost, may have saved the row without its photo.
      if r.photo then
        update public.receipts set photo = true
        where library_id = lib and receipt = r.receipt and not photo;
      end if;
      results := results || jsonb_build_object(
        'receipt', r.receipt, 'result', 'already_saved', 'book_id', saved);
      continue;
    end if;
    -- The API checks these too, but the owner can call this function without it.
    if coalesce(public.book_match(r.title), '') = ''
      or r.copies is null or r.copies not between 1 and 1000000 then
      raise exception 'blank title or copies out of range' using errcode = 'LK004';
    end if;

    -- The expressions of books_match_idx. Sees rows inserted earlier in this loop.
    select * into old from public.books
    where library_id = lib
      and md5(public.book_match(title)) = md5(public.book_match(r.title))
      and md5(public.book_match(author)) = md5(public.book_match(r.author))
      and md5(public.book_match(publisher)) = md5(public.book_match(r.publisher));
    if old.id is null then
      insert into public.books (library_id, title, author, publisher, copies, genre_id, subgenre_id)
      select lib, r.title, r.author, r.publisher, r.copies, genre_id, id
      from public.subgenres where library_id = lib and id = r.subgenre_id
      returning * into new;
      if new.id is null then raise exception 'sub-genre missing' using errcode = 'LK002'; end if;
      outcome := 'created';
    elsif r.duplicate_action = 'add_copy' then
      if old.copies > 2147483647 - r.copies then
        raise exception 'too many copies' using errcode = 'LK004';
      end if;
      update public.books set copies = copies + r.copies, updated_at = now()
      where id = old.id returning * into new;
      outcome := 'copies_added';
    else
      undecided := undecided || jsonb_build_object('receipt', r.receipt, 'book', public.book_json(old));
      continue;
    end if;

    -- Before the receipt, which adds a photo to the Book.
    old_json := case when old.id is not null then public.book_json(old) end;
    -- now() would be the same for every row, and the photos are shown oldest first.
    insert into public.receipts (library_id, receipt, actor, book_id, photo, created_at)
    values (lib, r.receipt, (select auth.uid()), new.id, coalesce(r.photo, false), clock_timestamp());
    insert into public.history (library_id, actor, action, before_record, after_record)
    values (lib, (select auth.uid()), outcome, old_json, public.book_json(new));
    results := results || jsonb_build_object('receipt', r.receipt, 'result', outcome, 'book_id', new.id);
  end loop;

  if undecided <> '[]' then
    raise exception 'undecided duplicates' using errcode = 'LK001', detail = undecided::text;
  end if;
  return results;
end $$;

-- Receipts stay, with book_id null, so that a repeated save does not bring the Book back.
create or replace function public.delete_book(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  lib uuid;
  old_book public.books;
begin
  select library_id into lib from public.library_members where user_id = (select auth.uid());
  if lib is null then raise exception 'not the owner' using errcode = '42501'; end if;
  perform 1 from public.libraries where id = lib for update;

  select * into old_book from public.books where id = p_id and library_id = lib;
  if not found then raise exception 'book missing' using errcode = 'LK002'; end if;
  insert into public.history(library_id, actor, action, before_record)
  values (lib, (select auth.uid()), 'deleted', public.book_json(old_book));
  -- Last: it takes the receipts, and so the photos, from the Book.
  delete from public.books where id = p_id;
end
$$;
