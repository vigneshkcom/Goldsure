-- Record the installation scheduling notice shown when the customer accepts.
alter table public.quote_emails
  add column if not exists booking_notice_month date;

notify pgrst, 'reload schema';
