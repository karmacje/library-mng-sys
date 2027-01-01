-- Counts one demo batch. The visitor row is always taken before the day's
-- total, so simultaneous claims cannot deadlock or pass a cap.
create function public.claim_demo_usage(p_endpoint text, p_visitor text, p_visitor_cap int, p_total_cap int)
returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  today date := (now() at time zone 'UTC')::date;
  midnight timestamptz := (today + 1)::timestamp at time zone 'UTC';
  outcome text := 'ok';
begin
  -- visitor '' is the total of the day.
  if p_visitor = '' then raise exception 'visitor is empty' using errcode = '22023'; end if;

  -- skip locked: another claim is already deleting those.
  delete from public.demo_usage where (day, endpoint, visitor) in (
    select day, endpoint, visitor from public.demo_usage where day < today - 7 for update skip locked);

  insert into public.demo_usage(day, endpoint, visitor) values (today, p_endpoint, p_visitor)
    on conflict do nothing;
  update public.demo_usage set count = count + 1
    where day = today and endpoint = p_endpoint and visitor = p_visitor and count < p_visitor_cap;
  if not found then
    outcome := 'visitor';
  else
    insert into public.demo_usage(day, endpoint, visitor) values (today, p_endpoint, '')
      on conflict do nothing;
    update public.demo_usage set count = count + 1
      where day = today and endpoint = p_endpoint and visitor = '' and count < p_total_cap;
    if not found then
      update public.demo_usage set count = count - 1
        where day = today and endpoint = p_endpoint and visitor = p_visitor;
      outcome := 'total';
    end if;
  end if;

  return jsonb_build_object('result', outcome,
    'retry_after', ceil(extract(epoch from midnight - now()))::int);
end
$$;
revoke all on function public.claim_demo_usage(text, text, int, int)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_demo_usage(text, text, int, int) to service_role;
