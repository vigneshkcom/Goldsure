-- Service-only coordination for portal and calculator quote/Stripe retries.
create table if not exists public.smoke_ghl_opportunity_sync (
  location_id text not null,
  pipeline_id text not null,
  contact_id text not null,
  opportunity_id text,
  creation_started_at timestamptz,
  highest_level integer not null default 0,
  lease_owner uuid,
  lease_until timestamptz,
  primary key (location_id, pipeline_id, contact_id)
);
create table if not exists public.smoke_ghl_quote_links (
  quote_token text primary key,
  location_id text not null,
  pipeline_id text not null,
  contact_id text not null,
  foreign key (location_id, pipeline_id, contact_id)
    references public.smoke_ghl_opportunity_sync (location_id, pipeline_id, contact_id)
);
alter table public.smoke_ghl_opportunity_sync enable row level security;
alter table public.smoke_ghl_quote_links enable row level security;
revoke all on public.smoke_ghl_opportunity_sync, public.smoke_ghl_quote_links from public, anon, authenticated;
grant select, insert, update, delete on public.smoke_ghl_opportunity_sync, public.smoke_ghl_quote_links to service_role;

create or replace function public.claim_smoke_ghl_sync(
  p_quote_token text, p_location_id text, p_pipeline_id text, p_contact_id text, p_owner uuid
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare v_link public.smoke_ghl_quote_links; v_sync public.smoke_ghl_opportunity_sync;
begin
  if nullif(p_quote_token,'') is null or nullif(p_location_id,'') is null
    or nullif(p_pipeline_id,'') is null or nullif(p_contact_id,'') is null or p_owner is null then
    raise exception 'Missing GHL sync identity';
  end if;
  -- Serialise the quote binding even if a revised customer now matches another contact.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('smoke-ghl:' || p_quote_token, 0));
  select * into v_link from public.smoke_ghl_quote_links where quote_token=p_quote_token;
  if found then
    if v_link.location_id<>p_location_id or v_link.pipeline_id<>p_pipeline_id then
      raise exception 'GHL quote pipeline changed; review required';
    end if;
  else
    insert into public.smoke_ghl_opportunity_sync(location_id,pipeline_id,contact_id)
      values(p_location_id,p_pipeline_id,p_contact_id) on conflict do nothing;
    insert into public.smoke_ghl_quote_links values(p_quote_token,p_location_id,p_pipeline_id,p_contact_id)
      returning * into v_link;
  end if;
  select * into v_sync from public.smoke_ghl_opportunity_sync
    where location_id=v_link.location_id and pipeline_id=v_link.pipeline_id and contact_id=v_link.contact_id for update;
  if v_sync.lease_until>clock_timestamp() and v_sync.lease_owner is distinct from p_owner then
    return jsonb_build_object('claimed',false);
  end if;
  update public.smoke_ghl_opportunity_sync set lease_owner=p_owner,lease_until=clock_timestamp()+interval '90 seconds'
    where location_id=v_link.location_id and pipeline_id=v_link.pipeline_id and contact_id=v_link.contact_id
    returning * into v_sync;
  return jsonb_build_object('claimed',true,'state',to_jsonb(v_sync));
end;
$$;

create or replace function public.save_smoke_ghl_sync(
  p_location_id text,p_pipeline_id text,p_contact_id text,p_owner uuid,p_patch jsonb,p_release boolean default false
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare v_count integer;
begin
  update public.smoke_ghl_opportunity_sync set
    opportunity_id=case when p_patch ? 'opportunity_id' then p_patch->>'opportunity_id' else opportunity_id end,
    creation_started_at=case when p_patch ? 'creation_started_at' then (p_patch->>'creation_started_at')::timestamptz else creation_started_at end,
    highest_level=greatest(highest_level,coalesce((p_patch->>'highest_level')::integer,0)),
    lease_owner=case when p_release then null else lease_owner end,
    lease_until=case when p_release then null else clock_timestamp()+interval '90 seconds' end
    where location_id=p_location_id and pipeline_id=p_pipeline_id and contact_id=p_contact_id
      and lease_owner=p_owner and lease_until>clock_timestamp();
  get diagnostics v_count = row_count;
  return v_count=1;
end;
$$;
revoke all on function public.claim_smoke_ghl_sync(text,text,text,text,uuid) from public,anon,authenticated;
revoke all on function public.save_smoke_ghl_sync(text,text,text,uuid,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.claim_smoke_ghl_sync(text,text,text,text,uuid) to service_role;
grant execute on function public.save_smoke_ghl_sync(text,text,text,uuid,jsonb,boolean) to service_role;
notify pgrst, 'reload schema';
