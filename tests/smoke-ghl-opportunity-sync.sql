-- Run against the portal database; all fixture writes are rolled back.
begin;
do $$
declare a jsonb; b jsonb; owner_a uuid=gen_random_uuid(); owner_b uuid=gen_random_uuid(); owner_c uuid=gen_random_uuid();
begin
  a=public.claim_smoke_ghl_sync('__sync_test_quote_a','__sync_test_location','smoke','contact',owner_a);
  if not (a->>'claimed')::boolean then raise exception 'First claim failed'; end if;
  b=public.claim_smoke_ghl_sync('__sync_test_quote_b','__sync_test_location','smoke','contact',owner_b);
  if (b->>'claimed')::boolean then raise exception 'Concurrent contact claim was allowed'; end if;
  if public.save_smoke_ghl_sync('__sync_test_location','smoke','contact',owner_b,'{}') then raise exception 'Wrong owner wrote state'; end if;
  if not public.save_smoke_ghl_sync('__sync_test_location','smoke','contact',owner_a,'{"opportunity_id":"opp","highest_level":3,"creation_started_at":"2026-11-30T00:00:00Z"}',true) then raise exception 'Save/release failed'; end if;
  b=public.claim_smoke_ghl_sync('__sync_test_quote_b','__sync_test_location','smoke','contact',owner_b);
  if not (b->>'claimed')::boolean or b->'state'->>'opportunity_id'<>'opp' then raise exception 'Retry lost opportunity binding'; end if;
  perform public.save_smoke_ghl_sync('__sync_test_location','smoke','contact',owner_b,'{"highest_level":1}',true);
  a=public.claim_smoke_ghl_sync('__sync_test_quote_a','__sync_test_location','smoke','new-contact',owner_a);
  if a->'state'->>'contact_id'<>'contact' or (a->'state'->>'highest_level')::integer<>3 then raise exception 'Contact binding/progress changed'; end if;
  update public.smoke_ghl_opportunity_sync set lease_until=clock_timestamp()-interval '1 second' where location_id='__sync_test_location';
  if public.save_smoke_ghl_sync('__sync_test_location','smoke','contact',owner_a,'{}') then raise exception 'Expired owner wrote state'; end if;
  b=public.claim_smoke_ghl_sync('__sync_test_quote_a','__sync_test_location','smoke','contact',owner_c);
  if not (b->>'claimed')::boolean then raise exception 'Expired claim not recovered'; end if;
  if public.save_smoke_ghl_sync('__sync_test_location','smoke','contact',owner_a,'{}',true) then raise exception 'Stale owner released new claim'; end if;
  if has_table_privilege('anon','public.smoke_ghl_quote_links','SELECT') or has_table_privilege('authenticated','public.smoke_ghl_opportunity_sync','SELECT') then raise exception 'Public table access'; end if;
  if has_function_privilege('anon','public.claim_smoke_ghl_sync(text,text,text,text,uuid)','EXECUTE') or has_function_privilege('authenticated','public.save_smoke_ghl_sync(text,text,text,uuid,jsonb,boolean)','EXECUTE') then raise exception 'Public RPC access'; end if;
end $$;
select 'Smoke GHL binding, lease, progress and permissions passed' as result;
rollback;
