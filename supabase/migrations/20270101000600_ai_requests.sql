-- One AI run per caller, endpoint and request_id. Only the backend's secret key calls these.
create function public.claim_ai_request(
  p_caller text, p_endpoint text, p_request_id uuid, p_hash text
) returns jsonb
language plpgsql volatile security invoker set search_path = '' as $$
declare
  found_row public.ai_requests;
  new_token uuid;
begin
  -- skip locked: cleaning up never waits for, or deadlocks with, another claim.
  delete from public.ai_requests where (caller, endpoint, request_id) in (
    select r.caller, r.endpoint, r.request_id from public.ai_requests r
    where r.claimed_at < now() - interval '24 hours'
    for update skip locked);

  loop
    insert into public.ai_requests(caller, endpoint, request_id, payload_hash)
    values (p_caller, p_endpoint, p_request_id, p_hash)
    on conflict do nothing
    returning token into new_token;
    if found then
      return jsonb_build_object('state', 'claimed', 'token', new_token);
    end if;

    select * into found_row from public.ai_requests
    where caller = p_caller and endpoint = p_endpoint and request_id = p_request_id
    for update;
    -- Not found: it was released between the two statements, so try again.
    exit when found;
  end loop;

  if found_row.payload_hash <> p_hash then
    return jsonb_build_object('state', 'mismatch');
  elsif found_row.reply is not null then
    return jsonb_build_object('state', 'done', 'reply', found_row.reply);
  elsif found_row.claimed_at >= now() - interval '150 seconds' then
    return jsonb_build_object('state', 'in_flight');
  end if;

  update public.ai_requests set token = gen_random_uuid(), claimed_at = now()
  where caller = p_caller and endpoint = p_endpoint and request_id = p_request_id
  returning token into new_token;
  return jsonb_build_object('state', 'claimed', 'token', new_token);
end
$$;

-- The token check keeps a run that was taken over from touching the new claim.
create function public.complete_ai_request(
  p_caller text, p_endpoint text, p_request_id uuid, p_token uuid, p_reply jsonb
) returns void
language sql volatile security invoker set search_path = '' as $$
  update public.ai_requests set reply = p_reply
  where caller = p_caller and endpoint = p_endpoint and request_id = p_request_id
    and token = p_token
$$;

create function public.release_ai_request(
  p_caller text, p_endpoint text, p_request_id uuid, p_token uuid
) returns void
language sql volatile security invoker set search_path = '' as $$
  delete from public.ai_requests
  where caller = p_caller and endpoint = p_endpoint and request_id = p_request_id
    and token = p_token
$$;

revoke all on function public.claim_ai_request(text, text, uuid, text),
  public.complete_ai_request(text, text, uuid, uuid, jsonb),
  public.release_ai_request(text, text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_ai_request(text, text, uuid, text),
  public.complete_ai_request(text, text, uuid, uuid, jsonb),
  public.release_ai_request(text, text, uuid, uuid)
  to service_role;
