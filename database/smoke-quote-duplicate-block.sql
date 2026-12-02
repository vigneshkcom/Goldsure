-- Duplicate protection by customer, with an explicit path for another property.
-- Existing quotes, links, revisions and payment history are retained.
alter table public.quote_emails add column if not exists source_quote_token text;
alter table public.quote_emails add column if not exists quote_revision integer not null default 1;
alter table public.quote_emails add column if not exists quote_delivery_status text;
create table if not exists public.smoke_quote_revisions (
  id bigint generated always as identity primary key,
  quote_token text not null,
  revision integer not null,
  snapshot jsonb not null,
  saved_at timestamptz not null default now(),
  unique (quote_token, revision)
);
alter table public.smoke_quote_revisions enable row level security;
revoke all on public.smoke_quote_revisions from public, anon, authenticated;
grant all on public.smoke_quote_revisions to service_role;
grant usage, select on sequence public.smoke_quote_revisions_id_seq to service_role;

create or replace function public.smoke_quote_email_key(value text)
returns text language sql immutable security invoker set search_path='' as $$
  select lower(btrim(coalesce(value,'')));
$$;
create or replace function public.smoke_quote_phone_key(value text)
returns text language sql immutable security invoker set search_path='' as $$
  with phone as (select regexp_replace(coalesce(value,''),'[^0-9]','','g') as digits)
  select case
    when digits ~ '^0061[0-9]{9}$' then '0'||substr(digits,5)
    when digits ~ '^61[0-9]{9}$' then '0'||substr(digits,3)
    when digits ~ '^4[0-9]{8}$' then '0'||digits
    else digits end from phone;
$$;
create index if not exists smoke_quote_email_lookup on public.quote_emails (public.smoke_quote_email_key(customer_email));
create index if not exists smoke_quote_phone_lookup on public.quote_emails (public.smoke_quote_phone_key(customer_phone));
create or replace function public.find_smoke_customer_quote(p_email text,p_phone text)
returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('id',q.id,'quote_token',q.quote_token,'customer_name',q.customer_name)
 from public.quote_emails q
 where (public.smoke_quote_email_key(p_email)<>'' and public.smoke_quote_email_key(q.customer_email)=public.smoke_quote_email_key(p_email))
    or (public.smoke_quote_phone_key(p_phone)<>'' and public.smoke_quote_phone_key(q.customer_phone)=public.smoke_quote_phone_key(p_phone))
 order by q.booking_fee_paid_at desc nulls last,q.accepted_at desc nulls last,q.sent_at desc nulls last,q.id desc
 limit 1;
$$;
create or replace function public.smoke_quote_address_key(value text)
returns text language plpgsql immutable security invoker set search_path='' as $$
declare
 v text:=lower(btrim(coalesce(value,'')));
 v_long text;
 v_short text;
begin
 v:=regexp_replace(v,',?\s+australia\s*$','','i');
 v:=regexp_replace(v,'\mqueensland\M','qld','g');
 v:=regexp_replace(v,'^\s*(unit|apartment|apt)\s*','','i');
 for v_long,v_short in select * from (values
   ('street','st'),('road','rd'),('avenue','ave'),('drive','dr'),('court','ct'),
   ('crescent','cres'),('place','pl'),('parade','pde'),('circuit','cct'),
   ('highway','hwy'),('terrace','tce'),('boulevard','blvd'),('close','cl')
 ) as types(long_name,short_name) loop
   v:=regexp_replace(v,'\m'||v_long||'\M',v_short,'g');
 end loop;
 return regexp_replace(v,'[^a-z0-9/-]','','g');
end;
$$;
revoke all on function public.smoke_quote_address_key(text) from public,anon,authenticated;
grant execute on function public.smoke_quote_address_key(text) to service_role;

create or replace function public.reserve_smoke_staff_quote(p_quote jsonb,p_update_token text default null,p_expected_revision integer default null)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
 v_email text:=public.smoke_quote_email_key(p_quote->>'customer_email');
 v_phone text:=public.smoke_quote_phone_key(p_quote->>'customer_phone');
 v_source_token text:=nullif(btrim(p_quote->>'source_quote_token'),'');
 v_source public.quote_emails%rowtype;
 v_address text:=public.smoke_quote_address_key(p_quote->>'customer_address');
 v_lock text;
 v_match jsonb;
 v_existing public.quote_emails%rowtype;
 v_saved public.quote_emails%rowtype;
begin
 if v_email='' or length(v_phone)<8 or nullif(p_quote->>'quote_token','') is null then
   return jsonb_build_object('ok',false,'code','INVALID_CUSTOMER');
 end if;
 -- Both identities are locked in a stable order across all staff send requests.
 for v_lock in select x from unnest(array['email:'||v_email,'phone:'||v_phone]) x order by x loop
   perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('smoke-quote:'||v_lock,0));
 end loop;
 if p_update_token is null then
   if v_source_token is null then
     v_match:=public.find_smoke_customer_quote(v_email,v_phone);
   else
     select * into v_source from public.quote_emails where quote_token=v_source_token;
     if not found then return jsonb_build_object('ok',false,'code','SOURCE_QUOTE_NOT_FOUND'); end if;
     if v_email<>public.smoke_quote_email_key(v_source.customer_email)
        or v_phone<>public.smoke_quote_phone_key(v_source.customer_phone) then
       return jsonb_build_object('ok',false,'code','CUSTOMER_MISMATCH');
     end if;
     if v_address='' then
       return jsonb_build_object('ok',false,'code','PROPERTY_ADDRESS_REQUIRED');
     end if;
     -- Customer locks above serialize parallel sends for a second property.
     select jsonb_build_object('id',q.id,'quote_token',q.quote_token,'customer_name',q.customer_name)
       into v_match from public.quote_emails q
       where (public.smoke_quote_email_key(q.customer_email)=v_email
          or public.smoke_quote_phone_key(q.customer_phone)=v_phone)
         and public.smoke_quote_address_key(q.customer_address)=v_address
       order by q.sent_at desc nulls last,q.id desc limit 1;
   end if;
   if v_match is null then
     select jsonb_build_object('id',id,'quote_token',quote_token,'customer_name',customer_name) into v_match
     from public.quote_emails where quote_token=p_quote->>'quote_token' limit 1;
   end if;
   if v_match is not null then return jsonb_build_object('ok',false,'code','CUSTOMER_ALREADY_HAS_QUOTE','duplicate',v_match); end if;
   insert into public.quote_emails (
     quote_token,source_quote_token,customer_name,customer_email,customer_phone,customer_address,customer_type,agent_name,service_type,
     alarm_qty,alarm_total,alarm_unit_price,ctrl_qty,ctrl_total,fee_label,fee_amount,grand_total,grand_total_numeric,
     status,accepted,sent_at,quote_revision,quote_delivery_status
   ) values (
     p_quote->>'quote_token',v_source_token,p_quote->>'customer_name',v_email,p_quote->>'customer_phone',p_quote->>'customer_address',
     p_quote->>'customer_type',p_quote->>'agent_name',p_quote->>'service_type',
     (p_quote->>'alarm_qty')::integer,(p_quote->>'alarm_total')::numeric,(p_quote->>'alarm_unit_price')::numeric,
     (p_quote->>'ctrl_qty')::integer,(p_quote->>'ctrl_total')::numeric,p_quote->>'fee_label',(p_quote->>'fee_amount')::numeric,
     p_quote->>'grand_total',(p_quote->>'grand_total_numeric')::numeric,'sent',false,now(),1,'pending'
   ) returning * into v_saved;
 else
   select * into v_existing from public.quote_emails where quote_token=p_update_token order by id limit 1 for update;
   if not found then return jsonb_build_object('ok',false,'code','QUOTE_NOT_FOUND'); end if;
   if v_existing.accepted_at is not null or v_existing.booking_fee_paid_at is not null or v_existing.status='installed' then
     return jsonb_build_object('ok',false,'code','QUOTE_LOCKED');
   end if;
   if p_expected_revision is null or p_expected_revision<>v_existing.quote_revision then
     return jsonb_build_object('ok',false,'code','QUOTE_CHANGED');
   end if;
   if p_quote->>'service_type' is distinct from v_existing.service_type
      or p_quote->>'quote_token'<>p_update_token then
     return jsonb_build_object('ok',false,'code','CUSTOMER_MISMATCH');
   end if;
   -- Ignore this quote and check only identifiers being changed. Legacy
   -- duplicates with unchanged contact details can still be revised.
   select jsonb_build_object('id',id,'quote_token',quote_token,'customer_name',customer_name)
     into v_match from public.quote_emails
     where id<>v_existing.id and (
       (v_email<>public.smoke_quote_email_key(v_existing.customer_email)
         and public.smoke_quote_email_key(customer_email)=v_email)
       or (v_phone<>public.smoke_quote_phone_key(v_existing.customer_phone)
         and public.smoke_quote_phone_key(customer_phone)=v_phone)
       or (v_address<>'' and v_address<>public.smoke_quote_address_key(v_existing.customer_address)
         and public.smoke_quote_address_key(customer_address)=v_address
         and (public.smoke_quote_email_key(customer_email)=v_email or public.smoke_quote_phone_key(customer_phone)=v_phone))
     )
     order by sent_at desc nulls last,id desc limit 1;
   if v_match is not null then
     return jsonb_build_object('ok',false,'code','CUSTOMER_ALREADY_HAS_QUOTE','duplicate',v_match);
   end if;
   insert into public.smoke_quote_revisions(quote_token,revision,snapshot)
     values(p_update_token,v_existing.quote_revision,to_jsonb(v_existing));
   update public.quote_emails set
     customer_name=btrim(p_quote->>'customer_name'),customer_email=v_email,
     customer_phone=btrim(p_quote->>'customer_phone'),customer_address=nullif(btrim(p_quote->>'customer_address'),''),
     alarm_qty=(p_quote->>'alarm_qty')::integer,alarm_total=(p_quote->>'alarm_total')::numeric,
     alarm_unit_price=(p_quote->>'alarm_unit_price')::numeric,ctrl_qty=(p_quote->>'ctrl_qty')::integer,
     ctrl_total=(p_quote->>'ctrl_total')::numeric,fee_label=p_quote->>'fee_label',fee_amount=(p_quote->>'fee_amount')::numeric,
     grand_total=p_quote->>'grand_total',grand_total_numeric=(p_quote->>'grand_total_numeric')::numeric,
     agent_name=p_quote->>'agent_name',status='sent',accepted=false,sent_at=now(),quote_revision=quote_revision+1,
     quote_delivery_status='pending',reminder_count=0,last_reminder_sent_at=null
   where id=v_existing.id returning * into v_saved;
 end if;
 return jsonb_build_object('ok',true,'quote',to_jsonb(v_saved));
end;
$$;
revoke all on function public.smoke_quote_email_key(text),public.smoke_quote_phone_key(text) from public,anon,authenticated;
-- Expression indexes require these harmless normalisers for existing public table reads/writes.
grant execute on function public.smoke_quote_email_key(text),public.smoke_quote_phone_key(text) to anon,authenticated,service_role;
revoke all on function public.find_smoke_customer_quote(text,text),public.reserve_smoke_staff_quote(jsonb,text,integer) from public,anon,authenticated;
grant execute on function public.find_smoke_customer_quote(text,text),public.reserve_smoke_staff_quote(jsonb,text,integer) to service_role;
