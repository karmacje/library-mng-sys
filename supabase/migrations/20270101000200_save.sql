-- Input [{receipt,title,author,publisher,subgenre_id,copies,duplicate_action}],
-- output [{receipt,result,book_id}] in the same order. All rows or none.
create function public.save_books(p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  lib uuid;
  r record;
  old public.books;
  new public.books;
  saved uuid;
  outcome text;
  results jsonb := '[]';
  undecided jsonb := '[]';
begin
  select library_id into lib from public.library_members where user_id = (select auth.uid());
  if lib is null then raise exception 'not the owner' using errcode = '42501'; end if;
  perform 1 from public.libraries where id = lib for update;

  for r in
    select i.* from jsonb_array_elements(p_items) with ordinality as e(item, n)
    cross join lateral jsonb_to_record(e.item) as i(receipt uuid, title text, author text,
      publisher text, subgenre_id uuid, copies integer, duplicate_action text)
    order by e.n
  loop
    select book_id into saved from public.receipts where library_id = lib and receipt = r.receipt;
    if found then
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

    insert into public.receipts (library_id, receipt, actor, book_id)
    values (lib, r.receipt, (select auth.uid()), new.id);
    insert into public.history (library_id, actor, action, before_record, after_record)
    values (lib, (select auth.uid()), outcome,
      case when old.id is not null then public.book_json(old) end, public.book_json(new));
    results := results || jsonb_build_object('receipt', r.receipt, 'result', outcome, 'book_id', new.id);
  end loop;

  if undecided <> '[]' then
    raise exception 'undecided duplicates' using errcode = 'LK001', detail = undecided::text;
  end if;
  return results;
end $$;

revoke all on function public.save_books(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.save_books(jsonb) to authenticated;
