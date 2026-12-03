create table public.photo_reminder_claims (
  recipient_key text primary key,
  attempted_at timestamptz not null
);
alter table public.photo_reminder_claims enable row level security;
revoke all on public.photo_reminder_claims from public, anon, authenticated;
grant select, insert, update on public.photo_reminder_claims to service_role;

create function public.claim_photo_reminder(p_recipient_key text)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  with claimed as (
    insert into public.photo_reminder_claims as current_claim (recipient_key, attempted_at)
    values (p_recipient_key, statement_timestamp())
    on conflict (recipient_key) do update set attempted_at = excluded.attempted_at
      where current_claim.attempted_at <= excluded.attempted_at - interval '72 hours'
    returning 1
  )
  select exists(select 1 from claimed);
$$;
revoke all on function public.claim_photo_reminder(text) from public, anon, authenticated;
grant execute on function public.claim_photo_reminder(text) to service_role;
