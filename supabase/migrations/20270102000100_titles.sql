-- A title and its subtitle are now saved as "Title: Subtitle". The colon counts as a space, so
-- that a Book saved without one is still the same Book. Keep in step with the copies in
-- app/routers/classify.py and lib/match.ts.
create or replace function public.book_match(text) returns text
language sql immutable strict set search_path = '' as $$
  select lower(btrim(regexp_replace($1,
    '[\u0009-\u000D\u0020:\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+', ' ', 'g')))
$$;

-- Its entries were made with the old rule.
reindex index public.books_match_idx;
