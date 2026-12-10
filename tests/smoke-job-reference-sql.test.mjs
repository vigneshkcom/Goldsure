import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

test('job reference migration recovers existing IDs and protects access and newer quote bindings',async()=>{
  const db=new PGlite();
  try{
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create table quote_emails(id bigint,quote_token text,accepted_at timestamptz);
      create table smoke_ghl_quote_links(quote_token text,location_id text,pipeline_id text,contact_id text);
      create table smoke_booking_payments(quote_token text,job_id bigint);
      create table smoke_calculator_bookings(quote_token text,dataforce_job_id bigint);
      insert into quote_emails values(1,'old','2026-12-08'),(2,'new','2026-12-09'),(3,'other','2026-12-10');
      insert into smoke_ghl_quote_links values('old','loc','smoke','same-contact'),('new','loc','smoke','same-contact'),('other','loc','smoke','other-contact');
      insert into smoke_booking_payments values('old',37784),('new',37785);
      insert into smoke_calculator_bookings values('new',37785),('other',37786);`);
    await db.exec(await readFile(new URL('../supabase/migrations/20261210010000_smoke_dataforce_job_references.sql',import.meta.url),'utf8'));
    assert.equal((await db.query('select * from smoke_dataforce_job_references')).rows.length,3);
    assert.equal((await db.query("select latest_smoke_job_reference_quote('old') as token")).rows[0].token,'new');
    assert.equal((await db.query("select latest_smoke_job_reference_quote('other') as token")).rows[0].token,'other');
    const permissions=await db.query(`select
      has_table_privilege('anon','smoke_dataforce_job_references','select') as public_read,
      has_function_privilege('authenticated','latest_smoke_job_reference_quote(text)','execute') as public_rpc,
      has_function_privilege('service_role','latest_smoke_job_reference_quote(text)','execute') as service_rpc,
      (select relrowsecurity from pg_class where relname='smoke_dataforce_job_references') as rls`);
    assert.deepEqual(permissions.rows[0],{public_read:false,public_rpc:false,service_rpc:true,rls:true});
  }finally{await db.close();}
});
