-- Isolated, rollback-only integration test for an existing Supabase/Postgres database.
begin;
create temp table quote_rejection_guard_test (id int primary key, status text);
grant select, insert, update on pg_temp.quote_rejection_guard_test to anon, authenticated, service_role;
insert into pg_temp.quote_rejection_guard_test values (1, 'sent'), (2, 'rejected');
create or replace function pg_temp.guard_smoke_quote_rejection()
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

revoke all on function pg_temp.guard_smoke_quote_rejection() from public, anon, authenticated;


create trigger guard_smoke_quote_rejection before insert or update on pg_temp.quote_rejection_guard_test
for each row execute function pg_temp.guard_smoke_quote_rejection();

set local role anon;
do $test$
declare message text;
begin
  begin
    update pg_temp.quote_rejection_guard_test set status = 'rejected' where id = 1;
    raise exception 'FAIL: anon rejection was allowed';
  exception when insufficient_privilege then
    get stacked diagnostics message = message_text;
    if message <> 'Quote declines must use the confirmation service.' then raise exception '%', message; end if;
  end;
  begin
    insert into pg_temp.quote_rejection_guard_test values (3, 'rejected');
    raise exception 'FAIL: anon insert was allowed';
  exception when insufficient_privilege then
    get stacked diagnostics message = message_text;
    if message <> 'Quote declines must use the confirmation service.' then raise exception '%', message; end if;
  end;
  update pg_temp.quote_rejection_guard_test set status = 'sent' where id = 2;
  if not exists (select 1 from pg_temp.quote_rejection_guard_test where id=2 and status='sent') then
    raise exception 'FAIL: non-rejection update was blocked';
  end if;
end;
$test$;
reset role;

set local role authenticated;
do $test$
declare message text;
begin
  begin
    update pg_temp.quote_rejection_guard_test set status = 'rejected' where id = 1;
    raise exception 'FAIL: authenticated rejection was allowed';
  exception when insufficient_privilege then
    get stacked diagnostics message = message_text;
    if message <> 'Quote declines must use the confirmation service.' then raise exception '%', message; end if;
  end;
end;
$test$;
reset role;

set local role service_role;
update pg_temp.quote_rejection_guard_test set status = 'rejected' where id = 1;
do $test$
begin
  if not exists (select 1 from pg_temp.quote_rejection_guard_test where id=1 and status='rejected') then
    raise exception 'FAIL: server rejection was blocked';
  end if;
end;
$test$;
reset role;
select 'PASS: public updates blocked, server declines allowed, other status updates preserved' as guard_test;
rollback;