# Smoke quote decline confirmation

A quote decline link now opens a confirmation page. Page load performs no quote
lookup, status mutation, notification or CRM update. A deliberate button click
submits the confirmation to the existing callback API.

The server reads the real quote, requires the service-role key, rejects known
crawlers and cross-origin requests, checks expiry and acceptance/payment evidence,
then conditionally changes only the matching sent quote revision. Only a request
that changes a row sends the internal notification and moves GHL. Replays do not
notify again. Customer details in the notification come from the database.

## Rollout

1. Ensure `SUPABASE_SERVICE_ROLE_KEY` is configured for the production portal.
2. Deploy the page, helper, callback API and tracker changes together.
3. Apply `supabase/schema/guard_smoke_quote_rejection.sql` to the portal database.
   This blocks direct public-key transitions to rejected, including old cached
   pages. Staff tracker status changes now use the existing server API.
4. Open a test quote decline link and verify that opening it changes nothing.
   Confirm a disposable test quote once; verify one notification and the GHL
   stage. Reopen and confirm again; verify no second notification.
5. Review affected quote and GHL history separately before recovery. Do not reset
   all rejected quotes to sent, rewrite acceptance evidence, reset issue dates or
   resend customer emails. A quote with an earlier internal accepted status must
   be investigated before changing it.

## Verification

- `node --experimental-vm-modules --test tests/smoke-quote-rejection-confirmation.test.mjs tests/quote-rejected-not-interested-stage.test.mjs`
- `tests/smoke-quote-rejection-guard.sql` tests public roles and service_role
  against a temporary table and rolls back every change.
- JavaScript syntax check of the changed callback API and helper.

## Scope and limitations

This contains the false-decline path. The portal still has broader legacy public
read/update policies and general staff APIs; this change is not a full staff
authentication or database access-control migration. Origin and crawler checks
are supplementary safeguards, not staff authentication.

A failed internal email is logged and does not undo a confirmed customer decline.
A duplicate confirmation does not retry notifications. A durable notification
outbox is a separate reliability improvement.
