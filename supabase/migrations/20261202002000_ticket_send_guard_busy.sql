-- claim_ticket_send(): tell "being sent" apart from "sent", and judge "sent" by the inbox.
--
-- 20261202001000 answered one {skip} for both a recent 'sending' row and a recent 'sent' row.
-- They are not the same:
--
--   * 'sent' means the email went. Refusing a second copy for three minutes is the point.
--   * 'sending' means another request has the ticket in hand, and its outcome is unknown: it may
--     still fail, or belong to a run that was cut off and will never finish. Reported as
--     "skipped", the Email tickets panel took it as settled and never offered it again, so a
--     ticket that never went out could end with "Done". It is now {busy}, which send-mail reports
--     as a failure: the ticket stays in the panel's "try again" list, and the next try either
--     finds it sent in the Outbox or sends it (once the cut-off row has aged out).
--
-- And a recent 'sent' row now blocks only when it went to the same inbox. Correcting a mistyped
-- address with Edit details and sending again straight away is not a duplicate -- the first copy
-- went nowhere useful -- and was being refused for three minutes. The 'sending' check stays per
-- ticket whatever the address, so two sends of one ticket still never overlap.
--
-- Everything else is as in 20261202001000.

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
       and status = 'sending'
       and created_at > now() - interval '3 minutes'
  ) then
    return jsonb_build_object(
      'busy', 'This ticket is being emailed right now by another send, or that send was cut off. It was not sent twice: check again in a few minutes, and send it if it did not go.'
    );
  end if;

  if exists (
    select 1 from public.mail_log
     where kind = 'ticket'
       and ticket_id = p_ticket_id
       and status = 'sent'
       and created_at > now() - interval '3 minutes'
       and to_mailbox = private.mailbox_key(coalesce(p_to_email, ''))
  ) then
    return jsonb_build_object(
      'skip', 'This ticket was emailed to this address less than three minutes ago, so it was not sent again. Wait a few minutes to send another copy.'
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
  'send-mail only: records a ticket email as sending and returns its Outbox id; {busy} when another send of the ticket is in progress (or was cut off under three minutes ago), {skip} when it was emailed to the same inbox in the last three minutes.';
