-- One ticket email at a time per ticket, and not twice within three minutes.
--
-- The send-mail function emails tickets one by one, each after an Outbox row marked 'sending'.
-- Nothing stopped two sends of the same ticket from overlapping, and they can overlap without
-- anyone doing anything odd:
--
--   * a connection drops in the middle of a bulk send. The browser loses the answer, but the
--     request goes on, working through its batch for up to a couple of minutes with nobody
--     listening. Pressing "try again", "Email the N not sent yet" or a row's Send in that window
--     reaches people the first request has not got to yet -- they have no Outbox row, so nothing
--     can tell they are about to be emailed -- and both requests email them;
--   * two committee members send the same tickets from two tabs;
--   * the old "Send again" button, which emailed everyone in the panel again.
--
-- claim_ticket_send() is the step before every ticket email. Under a per-ticket lock it:
--   1. marks 'failed' any 'sending' row of this ticket older than three minutes. A request can
--      run for at most 150 seconds, so such a row belongs to a run that was cut off mid-send and
--      will never be finished; it says so, rather than standing in for an email forever;
--   2. refuses when the ticket has a 'sending' or 'sent' ticket email from the last three minutes:
--      one is going out right now, or has just gone;
--   3. otherwise adds the 'sending' row and returns its id -- the same row send-mail used to insert.
--
-- The lock makes the check and the insert one step, so two requests cannot both find "nothing yet"
-- and both send. Three minutes is longer than any one request can still be sending; a deliberate
-- second copy (someone says it never arrived) can be sent once they have passed.
--
-- Only the send-mail function calls this, with the service role.

CREATE OR REPLACE FUNCTION "public"."claim_ticket_send"(
    "p_ticket_id" "uuid",
    "p_form_id" "uuid",
    "p_template_id" "uuid",
    "p_to_email" "text",
    "p_to_name" "text",
    "p_requested_by" "uuid"
) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_id uuid;
begin
  if p_ticket_id is null then
    raise exception 'A ticket id is needed.' using errcode = '22023';
  end if;

  -- Held until this call's transaction ends: a second claim for the same ticket waits here and
  -- then sees the row this one adds.
  perform pg_advisory_xact_lock(hashtextextended('claim_ticket_send:' || p_ticket_id::text, 0));

  update public.mail_log
     set status = 'failed',
         error = 'This send was cut off part-way, so it may or may not have arrived.'
   where kind = 'ticket'
     and ticket_id = p_ticket_id
     and status = 'sending'
     and created_at < now() - interval '3 minutes';

  if exists (
    select 1 from public.mail_log
     where kind = 'ticket'
       and ticket_id = p_ticket_id
       and status in ('sending', 'sent')
       and created_at > now() - interval '3 minutes'
  ) then
    return jsonb_build_object(
      'skip', 'This ticket was emailed less than three minutes ago, or is being emailed right now, so it was not sent again. Wait a few minutes to send another copy.'
    );
  end if;

  insert into public.mail_log (kind, status, form_id, ticket_id, template_id, to_email, to_name, requested_by, attempts)
  values ('ticket', 'sending', p_form_id, p_ticket_id, p_template_id, coalesce(p_to_email, ''), coalesce(p_to_name, ''), p_requested_by, 1)
  returning id into v_id;

  return jsonb_build_object('id', v_id);
end;
$$;

ALTER FUNCTION "public"."claim_ticket_send"("uuid", "uuid", "uuid", "text", "text", "uuid") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."claim_ticket_send"("uuid", "uuid", "uuid", "text", "text", "uuid") FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."claim_ticket_send"("uuid", "uuid", "uuid", "text", "text", "uuid") FROM "anon";
REVOKE ALL ON FUNCTION "public"."claim_ticket_send"("uuid", "uuid", "uuid", "text", "text", "uuid") FROM "authenticated";
GRANT EXECUTE ON FUNCTION "public"."claim_ticket_send"("uuid", "uuid", "uuid", "text", "text", "uuid") TO "service_role";

COMMENT ON FUNCTION "public"."claim_ticket_send"("uuid", "uuid", "uuid", "text", "text", "uuid") IS
  'send-mail only: records a ticket email as sending and returns its Outbox id, or {skip} when the ticket was emailed in the last three minutes or is being emailed now.';
