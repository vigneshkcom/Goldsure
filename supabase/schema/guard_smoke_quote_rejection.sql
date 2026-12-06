-- Apply only after deploying the confirmation page and server handler.
-- Public keys must not be able to bypass confirmation with a direct PATCH.
-- Staff status changes use the existing server API and its service-role key.
begin;

create or replace function public.guard_smoke_quote_rejection()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated')
     and lower(coalesce(new.status, '')) = 'rejected' then
    if tg_op = 'INSERT' then
      raise exception 'Quote declines must use the confirmation service.' using errcode = '42501';
    elsif lower(coalesce(old.status, '')) is distinct from 'rejected' then
      raise exception 'Quote declines must use the confirmation service.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.guard_smoke_quote_rejection() from public, anon, authenticated;

drop trigger if exists guard_smoke_quote_rejection on public.quote_emails;
create trigger guard_smoke_quote_rejection
before insert or update on public.quote_emails
for each row execute function public.guard_smoke_quote_rejection();

commit;
