create table public.smoke_dataforce_job_references (
  quote_token text primary key,
  job_id bigint not null check (job_id > 0),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lock_token uuid,
  locked_until timestamptz,
  last_error text,
  completed_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.smoke_dataforce_job_references enable row level security;
revoke all on public.smoke_dataforce_job_references from anon, authenticated;
grant all on public.smoke_dataforce_job_references to service_role;
create index smoke_dataforce_job_references_pending_idx
  on public.smoke_dataforce_job_references(next_attempt_at) where completed_at is null;

create function public.latest_smoke_job_reference_quote(p_quote_token text)
returns text language sql stable security invoker set search_path = public as $$
  select q.quote_token
  from public.smoke_ghl_quote_links current_link
  join public.smoke_ghl_quote_links related
    on related.location_id = current_link.location_id
    and related.pipeline_id = current_link.pipeline_id
    and related.contact_id = current_link.contact_id
  join public.quote_emails q on q.quote_token = related.quote_token
  where current_link.quote_token = p_quote_token and q.accepted_at is not null
  order by q.accepted_at desc, q.id desc limit 1;
$$;
revoke all on function public.latest_smoke_job_reference_quote(text) from public, anon, authenticated;
grant execute on function public.latest_smoke_job_reference_quote(text) to service_role;

-- These job IDs were already confirmed by the integration. Recovery verifies
-- the tracking code again and only writes CRM references, never payments.
insert into public.smoke_dataforce_job_references (quote_token, job_id)
select quote_token, job_id from public.smoke_booking_payments where job_id is not null
union
select quote_token, dataforce_job_id from public.smoke_calculator_bookings where dataforce_job_id is not null
on conflict do nothing;
