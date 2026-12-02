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

do $property$
declare
 email text:='multi-property-'||gen_random_uuid()::text||'@example.invalid';
 phone text:='97'||floor(random()*1000000000000)::bigint::text;
 token text:='multi-property-'||gen_random_uuid()::text;
 q jsonb;
 result jsonb;
 first_snapshot jsonb;
begin
 q:=jsonb_build_object('quote_token',token,'customer_name','Multi Property Verification','customer_email',email,
   'customer_phone',phone,'customer_address','1 Example Street, Brisbane QLD 4000','customer_type','digital',
   'service_type','Installation Quote','alarm_qty',4,'alarm_unit_price',98,'alarm_total',392,
   'ctrl_qty',0,'ctrl_total',0,'fee_label','Booking Fee','fee_amount',33,'grand_total','425.00','grand_total_numeric',425);
 result:=public.reserve_smoke_staff_quote(q);
 if not(result->>'ok')::boolean then raise exception 'First property failed: %',result;end if;
 update public.quote_emails set accepted=true,accepted_at=now(),booking_fee_paid_at=now(),booking_fee_amount=33,status='accepted' where quote_token=token;
 select to_jsonb(t) into first_snapshot from public.quote_emails t where quote_token=token;
 result:=public.reserve_smoke_staff_quote(q||jsonb_build_object('quote_token',token||'-2','source_quote_token',token,'customer_address','2 Example Street, Brisbane QLD 4000'));
 if not(result->>'ok')::boolean or result->'quote'->>'source_quote_token'<>token or result->'quote'->>'quote_token'<>token||'-2'
   or (result->'quote'->>'accepted')::boolean or result->'quote'->>'booking_fee_paid_at' is not null
 then raise exception 'Separate second property failed: %',result;end if;
 if (select to_jsonb(t) from public.quote_emails t where quote_token=token)<>first_snapshot then raise exception 'Original accepted property changed';end if;
 result:=public.reserve_smoke_staff_quote(q||jsonb_build_object('quote_token',token||'-duplicate','source_quote_token',token,'customer_address','2 EXAMPLE ST, Brisbane Queensland 4000, Australia'));
 if result->>'code'<>'CUSTOMER_ALREADY_HAS_QUOTE' or result->'duplicate'->>'quote_token'<>token||'-2' then raise exception 'Second property duplicate not blocked: %',result;end if;
 result:=public.reserve_smoke_staff_quote(q||jsonb_build_object('quote_token',token||'-first-again','source_quote_token',token));
 if result->>'code'<>'CUSTOMER_ALREADY_HAS_QUOTE' then raise exception 'Original property duplicate not blocked';end if;
 result:=public.reserve_smoke_staff_quote(q||jsonb_build_object('quote_token',token||'-bad-contact','source_quote_token',token,'customer_email','wrong-'||email,'customer_address','9 Example Street, Brisbane QLD 4000'));
 if result->>'code'<>'CUSTOMER_MISMATCH' then raise exception 'Different customer bypassed protection';end if;
 result:=public.reserve_smoke_staff_quote(q||jsonb_build_object('quote_token',token||'-unknown','source_quote_token','unknown-property-source','customer_address','9 Example Street, Brisbane QLD 4000'));
 if result->>'code'<>'SOURCE_QUOTE_NOT_FOUND' then raise exception 'Missing source not blocked';end if;
 result:=public.reserve_smoke_staff_quote(q||jsonb_build_object('quote_token',token||'-blank','source_quote_token',token,'customer_address',''));
 if result->>'code'<>'PROPERTY_ADDRESS_REQUIRED' then raise exception 'Missing property not blocked';end if;
 result:=public.reserve_smoke_staff_quote(q||jsonb_build_object('quote_token',token||'-unit1','source_quote_token',token,'customer_address','1/14 Example Street, Brisbane QLD 4000'));
 if not(result->>'ok')::boolean then raise exception 'First unit failed: %',result;end if;
 result:=public.reserve_smoke_staff_quote(q||jsonb_build_object('quote_token',token||'-unit2','source_quote_token',token,'customer_address','Unit 2/14 Example Street, Brisbane QLD 4000'));
 if not(result->>'ok')::boolean then raise exception 'Different unit was blocked: %',result;end if;
 result:=public.reserve_smoke_staff_quote(q||jsonb_build_object('quote_token',token||'-unit1-duplicate','source_quote_token',token,'customer_address','Unit 1/14 Example St, Brisbane QLD 4000'));
 if result->>'code'<>'CUSTOMER_ALREADY_HAS_QUOTE' then raise exception 'Same unit duplicate not blocked';end if;
 -- Editing a second property back onto an existing property must also be blocked.
 result:=public.reserve_smoke_staff_quote(q||jsonb_build_object('quote_token',token||'-2'),token||'-2',1);
 if result->>'code'<>'CUSTOMER_ALREADY_HAS_QUOTE' then raise exception 'Editing into existing property bypassed protection';end if;
 if has_function_privilege('anon','public.reserve_smoke_staff_quote(jsonb,text,integer)','execute')
    or has_function_privilege('authenticated','public.reserve_smoke_staff_quote(jsonb,text,integer)','execute')
 then raise exception 'Staff quote RPC became public';end if;
end;
$property$;

rollback;