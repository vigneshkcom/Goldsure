-- Persist follow-up work before acknowledging a signed Stripe delivery.
create table public.smoke_payment_followups (
  quote_token text primary key,
  checkout_session_id text not null unique,
  correction_queued boolean not null default false,
  note_synced boolean not null default false,
  stage_synced boolean not null default false,
  dataforce_handled boolean not null default false,
  calculator_synced boolean not null default false,
  dataforce_status text,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lock_token uuid,
  locked_until timestamptz,
  last_error text,
  completed_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.smoke_payment_followups enable row level security;
revoke all on public.smoke_payment_followups from anon, authenticated;
grant all on public.smoke_payment_followups to service_role;
create index smoke_payment_followups_pending_idx
  on public.smoke_payment_followups(next_attempt_at) where completed_at is null;

-- Recover only payments already verified by the previous signed webhook.
-- Existing ledger sync retains its duplicate-credit and manual-review guards.
insert into public.smoke_payment_followups (quote_token, checkout_session_id)
select q.quote_token, q.stripe_checkout_session_id
from public.quote_emails q
join public.smoke_booking_payments p on p.quote_token = q.quote_token
  and p.checkout_session_id = q.stripe_checkout_session_id
where q.booking_fee_paid_at >= '2026-12-03T02:17:01Z'
  and q.booking_fee_amount = 33 and q.accepted_at is not null
on conflict do nothing;
