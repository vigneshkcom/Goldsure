begin;
do $test$
declare
 token text:='guard-test-'||gen_random_uuid()::text;
 email text:='guard-test-'||gen_random_uuid()::text||'@example.invalid';
 phone text:='0499999876';
 q jsonb;
 other_email text:='guard-other-'||gen_random_uuid()::text||'@example.invalid';
 other_phone text:='99'||floor(random()*1000000000000)::bigint::text;
 edited_phone text:='98'||floor(random()*1000000000000)::bigint::text;
 edited jsonb;
 result jsonb;
begin
 -- Avoid accidentally matching a real fixture number.
 if exists(select 1 from public.quote_emails where public.smoke_quote_phone_key(customer_phone)=phone) then
   phone:='test'||gen_random_uuid()::text;
 end if;
 q:=jsonb_build_object('quote_token',token,'customer_name','Verification only','customer_email',email,
 'customer_phone',phone,'customer_type','digital','service_type','Installation Quote','alarm_qty',4,'alarm_unit_price',98,
 'alarm_total',392,'ctrl_qty',0,'ctrl_total',0,'fee_label','Booking fee','fee_amount',33,'grand_total','425.00','grand_total_numeric',425);
 result:=public.reserve_smoke_staff_quote(q);
 if not (result->>'ok')::boolean then raise exception 'First quote failed: %',result; end if;
 result:=public.reserve_smoke_staff_quote(q||jsonb_build_object('quote_token',token||'-2','customer_email',upper(email),'customer_phone','0499999875'));
 if result->>'code'<>'CUSTOMER_ALREADY_HAS_QUOTE' then raise exception 'Email block failed: %',result; end if;
 result:=public.reserve_smoke_staff_quote(q||jsonb_build_object('quote_token',token||'-3','customer_email','other-'||email));
 if result->>'code'<>'CUSTOMER_ALREADY_HAS_QUOTE' then raise exception 'Phone block failed: %',result; end if;
 if public.smoke_quote_phone_key('+61 408 075 104')<>public.smoke_quote_phone_key('0408 075 104')
 or public.smoke_quote_phone_key('0061408075104')<>public.smoke_quote_phone_key('408075104') then raise exception 'AU phone normalisation failed';end if;
 result:=public.reserve_smoke_staff_quote(q||jsonb_build_object('alarm_qty',5,'alarm_total',490,'grand_total','523.00','grand_total_numeric',523),token,1);
 if not(result->>'ok')::boolean or (result->'quote'->>'quote_revision')::integer<>2 then raise exception 'Update failed: %',result;end if;
 if (select count(*) from public.quote_emails where quote_token=token)<>1 then raise exception 'Update inserted a duplicate';end if;
 if not exists(select 1 from public.smoke_quote_revisions where quote_token=token and revision=1 and snapshot->>'alarm_qty'='4') then raise exception 'Revision not preserved';end if;
 result:=public.reserve_smoke_staff_quote(q,token,1);
 if result->>'code'<>'QUOTE_CHANGED' then raise exception 'Stale revision not blocked';end if;
 result:=public.reserve_smoke_staff_quote(q||jsonb_build_object('quote_token',token||'-other','customer_email',other_email,'customer_phone',other_phone));
 if not(result->>'ok')::boolean then raise exception 'Other customer fixture failed';end if;
 result:=public.reserve_smoke_staff_quote(q||jsonb_build_object('customer_email',other_email),token,2);
 if result->>'code'<>'CUSTOMER_ALREADY_HAS_QUOTE' then raise exception 'Changed email collision was not blocked';end if;
 result:=public.reserve_smoke_staff_quote(q||jsonb_build_object('customer_phone',other_phone),token,2);
 if result->>'code'<>'CUSTOMER_ALREADY_HAS_QUOTE' then raise exception 'Changed phone collision was not blocked';end if;
 edited:=q||jsonb_build_object('customer_name','Corrected Name','customer_email','edited-'||email,'customer_phone',edited_phone,'customer_address','16 Moogerah Blvd, Redbank Plains QLD 4301');
 result:=public.reserve_smoke_staff_quote(edited,token,2);
 if not(result->>'ok')::boolean or result->'quote'->>'quote_revision'<>'3'
   or result->'quote'->>'customer_name'<>'Corrected Name'
   or result->'quote'->>'customer_email'<>'edited-'||email
   or result->'quote'->>'customer_phone'<>edited_phone
   or result->'quote'->>'customer_address'<>'16 Moogerah Blvd, Redbank Plains QLD 4301'
 then raise exception 'Contact edits did not persist: %',result;end if;
 if not exists(select 1 from public.smoke_quote_revisions where quote_token=token and revision=2 and snapshot->>'customer_email'=email) then raise exception 'Old contact details not preserved';end if;
 -- Existing legacy duplicates must not prevent a name/address-only correction.
 insert into public.quote_emails(quote_token,customer_name,customer_email,customer_phone)
 values(token||'-legacy','Legacy duplicate','edited-'||email,edited_phone);
 result:=public.reserve_smoke_staff_quote(edited||jsonb_build_object('customer_name','Final Name'),token,3);
 if not(result->>'ok')::boolean then raise exception 'Unchanged legacy identifiers prevented editing';end if;
 if (select count(*) from public.quote_emails where quote_token=token)<>1 then raise exception 'Contact edit created another quote';end if;
 update public.quote_emails set accepted_at=now(),accepted=true where quote_token=token;
 result:=public.reserve_smoke_staff_quote(edited,token,4);
 if result->>'code'<>'QUOTE_LOCKED' then raise exception 'Accepted quote overwritten';end if;
end;
$test$;
rollback;