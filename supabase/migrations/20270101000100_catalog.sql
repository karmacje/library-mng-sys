-- One library with one owner. Books, receipts, history and the genre tables
-- accept no direct writes: only the functions change them.
create table public.libraries (
  id uuid primary key default gen_random_uuid(),
  singleton boolean not null default true unique check (singleton),
  name text not null check (length(btrim(name)) between 1 and 120)
);
-- unique (library_id): one owner.
create table public.library_members (
  library_id uuid not null unique references public.libraries(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (library_id, user_id)
);
create index library_members_user_idx on public.library_members(user_id, library_id);

-- Whitespace is written out because \s differs between locales. Keep in step
-- with the Python copy in app/routers/classify.py.
create function public.book_match(text) returns text
language sql immutable strict set search_path = '' as $$
  select lower(btrim(regexp_replace($1,
    '[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+', ' ', 'g')))
$$;

create table public.genres (
  id uuid primary key default gen_random_uuid(),
  library_id uuid not null references public.libraries(id) on delete cascade,
  name text not null check (length(name) <= 120 and public.book_match(name) <> ''),
  position integer not null check (position >= 0),
  unique (library_id, id)
);
create unique index genres_name_idx on public.genres(library_id, lower(btrim(name)));
create table public.subgenres (
  id uuid primary key default gen_random_uuid(),
  library_id uuid not null,
  genre_id uuid not null,
  name text not null check (length(name) <= 120 and public.book_match(name) <> ''),
  position integer not null check (position >= 0),
  foreign key (library_id, genre_id) references public.genres(library_id, id),
  unique (library_id, genre_id, id)
);
create unique index subgenres_name_idx on public.subgenres(library_id, genre_id, lower(btrim(name)));

create table public.books (
  id uuid primary key default gen_random_uuid(),
  library_id uuid not null references public.libraries(id),
  title text not null check (length(btrim(title)) between 1 and 1000),
  author text not null default '' check (length(author) <= 1000),
  publisher text not null default '' check (length(publisher) <= 1000),
  copies integer not null check (copies > 0),
  genre_id uuid not null,
  subgenre_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (library_id, genre_id, subgenre_id)
    references public.subgenres(library_id, genre_id, id)
);
create index books_category_idx on public.books(library_id, genre_id, subgenre_id);
-- Hashes, because long texts do not fit in an index row.
create unique index books_match_idx on public.books(
  library_id, md5(public.book_match(title)), md5(public.book_match(author)), md5(public.book_match(publisher)));

create table public.receipts (
  library_id uuid not null references public.libraries(id),
  receipt uuid not null,
  actor uuid not null references auth.users(id),
  book_id uuid references public.books(id) on delete set null,
  primary key (library_id, receipt)
);
create index receipts_book_idx on public.receipts(book_id);
create table public.history (
  id uuid primary key default gen_random_uuid(),
  library_id uuid not null references public.libraries(id),
  actor uuid not null references auth.users(id),
  action text not null,
  before_record jsonb,
  after_record jsonb,
  created_at timestamptz not null default now()
);
create index history_library_idx on public.history(library_id, created_at desc);

-- visitor '' is the total of the day.
create table public.demo_usage (
  day date not null,
  endpoint text not null check (endpoint in ('extract', 'classify')),
  visitor text not null,
  count integer not null default 0 check (count >= 0),
  primary key (day, endpoint, visitor)
);
-- reply is null while the request is in flight.
create table public.ai_requests (
  caller text not null,
  endpoint text not null,
  request_id uuid not null,
  payload_hash text not null,
  reply jsonb,
  token uuid not null default gen_random_uuid(),
  claimed_at timestamptz not null default now(),
  primary key (caller, endpoint, request_id)
);
create index ai_requests_claimed_idx on public.ai_requests(claimed_at);

create function public.my_library() returns uuid
language sql stable security invoker set search_path = '' as $$
  select library_id from public.library_members where user_id = (select auth.uid())
$$;

create table public.ai_result_cache (
  library_id uuid not null default public.my_library() references public.libraries(id) on delete cascade,
  key text not null,
  result jsonb not null,
  expires_at timestamptz not null default now() + interval '30 days',
  primary key (library_id, key)
);
create index ai_result_cache_expires_idx on public.ai_result_cache(expires_at);

alter table public.libraries enable row level security;
alter table public.library_members enable row level security;
alter table public.genres enable row level security;
alter table public.subgenres enable row level security;
alter table public.books enable row level security;
alter table public.receipts enable row level security;
alter table public.history enable row level security;
alter table public.demo_usage enable row level security;
alter table public.ai_requests enable row level security;
alter table public.ai_result_cache enable row level security;

create policy member_self on public.library_members for select to authenticated
  using (user_id = (select auth.uid()));
create policy library_owner on public.libraries for select to authenticated
  using (id = (select public.my_library()));
create policy genre_read on public.genres for select to anon, authenticated using (true);
create policy subgenre_read on public.subgenres for select to anon, authenticated using (true);
create policy book_owner on public.books for select to authenticated
  using (library_id = (select public.my_library()));
create policy history_owner on public.history for select to authenticated
  using (library_id = (select public.my_library()));
create policy cache_owner on public.ai_result_cache for all to authenticated
  using (library_id = (select public.my_library()))
  with check (library_id = (select public.my_library()));

-- A Book as the API returns it.
create function public.book_json(b public.books) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', b.id, 'title', b.title, 'author', b.author, 'publisher', b.publisher, 'copies', b.copies,
    'genre_id', g.id, 'genre', g.name, 'subgenre_id', s.id, 'subgenre', s.name)
  from public.subgenres s join public.genres g on g.id = s.genre_id
  where s.id = b.subgenre_id
$$;

create function public.get_taxonomy() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('genres', coalesce(jsonb_agg(jsonb_build_object(
    'id', g.id, 'name', g.name,
    'subgenres', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name)
                                            order by s.position, s.id), '[]'::jsonb)
                  from public.subgenres s where s.genre_id = g.id)
  ) order by g.position, g.id), '[]'::jsonb))
  from public.genres g
$$;

-- Input [{id,title,author,publisher}], output [{id,book}] for matches only.
create function public.find_books(p_items jsonb) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'book', public.book_json(b))), '[]'::jsonb)
  from jsonb_to_recordset(p_items) as i(id text, title text, author text, publisher text)
  join public.books b
    on md5(public.book_match(b.title)) = md5(public.book_match(i.title))
   and md5(public.book_match(b.author)) = md5(public.book_match(i.author))
   and md5(public.book_match(b.publisher)) = md5(public.book_match(i.publisher))
$$;

-- Supabase grants new objects to every role by default, so revoke first.
revoke all on public.libraries, public.library_members, public.genres, public.subgenres, public.books,
  public.receipts, public.history, public.demo_usage, public.ai_requests, public.ai_result_cache
  from public, anon, authenticated, service_role;
revoke all on function public.book_match(text), public.my_library(), public.book_json(public.books),
  public.get_taxonomy(), public.find_books(jsonb) from public, anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
grant select on public.genres, public.subgenres to anon, authenticated;
grant select on public.libraries, public.library_members, public.books, public.history to authenticated;
grant select, insert, update, delete on public.ai_result_cache to authenticated;
grant select, insert, update, delete on public.demo_usage, public.ai_requests to service_role;
grant execute on function public.get_taxonomy() to anon, authenticated;
grant execute on function public.book_match(text), public.my_library(), public.book_json(public.books),
  public.find_books(jsonb) to authenticated;

insert into public.libraries(id, name) values
 ('00000000-0000-4000-8000-000000000001', 'LKKS Library');
insert into public.genres(id,library_id,name,position) values
 ('00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000001','Non-Fiction',0),
 ('00000000-0000-4000-8000-000000000020','00000000-0000-4000-8000-000000000001','Fiction',1),
 ('00000000-0000-4000-8000-000000000030','00000000-0000-4000-8000-000000000001','Children’s Books',2);
insert into public.subgenres(id,library_id,genre_id,name,position) values
 ('00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000010','Biography, History & Society',0),
 ('00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000010','Self-Help, Lifestyle & Practical',1),
 ('00000000-0000-4000-8000-000000000013','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000010','Education, Science, Arts & Literature',2),
 ('00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000020','Speculative Fiction',0),
 ('00000000-0000-4000-8000-000000000022','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000020','Literary & Historical Fiction',1),
 ('00000000-0000-4000-8000-000000000023','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000020','Genre Fiction',2),
 ('00000000-0000-4000-8000-000000000024','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000020','Manga',3),
 ('00000000-0000-4000-8000-000000000025','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000020','Graphics',4),
 ('00000000-0000-4000-8000-000000000031','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000030','Early Children’s Books',0),
 ('00000000-0000-4000-8000-000000000032','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000030','Children’s Fiction',1),
 ('00000000-0000-4000-8000-000000000033','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000030','Children’s Non-Fiction',2);
