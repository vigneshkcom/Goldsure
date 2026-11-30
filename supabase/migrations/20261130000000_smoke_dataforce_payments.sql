create table if not exists public.smoke_booking_payments (
  quote_token text primary key,
  checkout_session_id text not null unique,
  payment_intent_id text unique,
  amount numeric(10,2) not null check (amount = 33),
  paid_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','preparing','posting','verifying','synced','review')),
  job_id bigint,
  transaction_id bigint unique,
  receipt_number text,
  lock_token uuid,
  locked_until timestamptz,
  last_error text,
  synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.smoke_booking_payments enable row level security;
revoke all on public.smoke_booking_payments from anon, authenticated;
grant all on public.smoke_booking_payments to service_role;
create index if not exists smoke_booking_payments_pending_idx
  on public.smoke_booking_payments(updated_at) where status <> 'synced';
