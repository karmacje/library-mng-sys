-- As before, and it also gives `copies`: all copies of the Books that were found, not only of this page.
-- Keeps its grants.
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
    select count(*) as total, coalesce(sum((b).copies), 0) as copies,
      greatest(ceil(count(*) / 24.0), 1)::integer as pages from found
  ), shown as (
    select total, copies, pages, least(greatest(p_page, 1), pages) as page from size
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
    'total', s.total, 'copies', s.copies, 'page', s.page, 'pages', s.pages)
  from shown s
$$;
