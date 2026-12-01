-- When a registration's ticket reaches the person who registered.
--
-- Until now a form that issued tickets handed each one over the moment it was made: on the
-- thank-you screen, and in the confirmation email whenever its template had a place for it. That
-- suits a free event. It does not suit a paid one, where the committee checks each payment proof
-- first -- a ticket the registrant is already holding cannot be taken back in any way they would
-- notice, and the gate would let them in.
--
-- forms.ticket_delivery says which a form does:
--
--   on_submit  As before: the ticket is shown on the thank-you screen, and the confirmation email
--              carries it (the send-mail function adds it to the email when the template has no
--              place for it, so the choice made here is never undone by a template).
--
--   manual     The ticket is still made the moment someone registers -- so the ticket desk, the
--              gate's list and the counts are complete from the first registration -- but it is
--              not handed over: not on the thank-you screen, not in the confirmation email. It
--              reaches the person only when a manager sends it from the Tickets page, one at a time
--              or in bulk, whenever they like, while the form is open or after it closes.
--
-- Two functions change, each by exactly what that needs; the rest of both bodies is the live
-- definition (read back with pg_get_functiondef before writing this):
--
--   * after_form_response_insert() links the confirmation to the ticket only for on_submit. The
--     address and name still come from the ticket, which is only where they are read from.
--   * submit_form_response() returns the ticket code only for on_submit, and says when a ticket
--     was made but will come later, so the thank-you screen can tell the person to expect it.
--
-- The send-mail function also reads the column, and refuses to put a manual form's ticket into a
-- confirmation however the row was queued (a confirmation queued before the switch was flipped, or
-- one sent again from the Outbox afterwards).

ALTER TABLE "public"."forms"
    ADD COLUMN IF NOT EXISTS "ticket_delivery" "text" DEFAULT 'on_submit'::"text" NOT NULL;

DO $$
BEGIN
    ALTER TABLE "public"."forms"
        ADD CONSTRAINT "forms_ticket_delivery_check"
        CHECK (("ticket_delivery" = ANY (ARRAY['on_submit'::"text", 'manual'::"text"])));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

COMMENT ON COLUMN "public"."forms"."ticket_delivery" IS
    'When a ticket reaches the registrant: on_submit (thank-you screen and confirmation email) or manual (only when a manager sends it from the Tickets page). Read only when issue_tickets is on.';


CREATE OR REPLACE FUNCTION "private"."after_form_response_insert"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_form    public.forms;
  v_ticket  public.tickets;
  v_email   text;
  v_mailbox text;
  v_name    text;
  v_skip    text;
  v_after   timestamptz;
begin
  select * into v_form from public.forms where id = new.form_id;

  if v_form.issue_tickets then
    v_ticket := private.issue_ticket_for_response(new.id);
  end if;

  if v_form.confirmation_email then
    v_email := coalesce(nullif(v_ticket.attendee_email, ''),
                        private.clean_email(coalesce(
                          private.response_answer_for_role(new.form_id, new.answers, 'email'),
                          new.student_email)), '');
    v_mailbox := private.mailbox_key(v_email);
    v_name := private.clean_person_name(coalesce(nullif(v_ticket.attendee_name, ''),
                       private.response_answer_for_role(new.form_id, new.answers, 'name')));

    v_skip := case
      when v_email = '' then 'The registration has no email address to send to.'
      when v_form.confirmation_template_id is null then 'The form has no confirmation template selected.'
      when (select count(*) from public.mail_log m
             where m.kind = 'confirmation' and m.to_mailbox = v_mailbox
               and m.status in ('queued', 'sending', 'sent')
               and m.created_at > now() - interval '1 day') >= 10
        then 'Held back: this address already received ten confirmations today. Send it from the portal if it is genuine.'
    end;

    if v_skip is null and (
      select count(*) from public.mail_log m
       where m.kind = 'confirmation' and m.form_id = new.form_id
         and m.status in ('queued', 'sending', 'sent')
         and coalesce(m.send_after, m.created_at) > now() - interval '1 hour'
    ) >= 120 then
      v_after := now() + interval '1 hour';
    end if;

    insert into public.mail_log (kind, status, form_id, response_id, ticket_id, template_id, to_email, to_name, error, send_after)
    values (
      'confirmation',
      case when v_skip is null then 'queued' else 'skipped' end,
      new.form_id, new.id,
      -- The ticket rides along only when this form hands tickets over straight away.
      case when v_form.ticket_delivery = 'on_submit' then v_ticket.id end,
      v_form.confirmation_template_id,
      v_email, coalesce(v_name, ''),
      coalesce(v_skip, case when v_after is not null then 'Delayed by an hour: this form reached its hourly limit of automatic emails.' end),
      v_after
    )
    on conflict do nothing;
  end if;

  return null;
end;
$$;

ALTER FUNCTION "private"."after_form_response_insert"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."submit_form_response"("p_form_id" "uuid", "p_answers" "jsonb", "p_field_labels" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_status   text;
  v_delivery text;
  v_id       uuid;
  v_ticket   public.tickets;
  v_mail     text;
begin
  -- Read under no special privilege beyond what the caller has anyway: an open form is visible to
  -- everyone. A draft or closed form is refused here with a clear message; the timing window and
  -- the seat limit are the limit trigger's to judge.
  select status, ticket_delivery into v_status, v_delivery from public.forms where id = p_form_id;
  if v_status is distinct from 'open' then
    raise exception 'This form is not accepting responses.' using errcode = '42501';
  end if;

  insert into public.form_responses (form_id, answers, field_labels, submitted_by)
  values (p_form_id, p_answers, coalesce(p_field_labels, '{}'::jsonb), (select auth.uid()))
  returning id into v_id;

  select * into v_ticket from public.tickets where response_id = v_id;
  -- Only "an email is on its way" or nothing. Why a confirmation was held back (for instance,
  -- this address already registered) is for admins, not for whoever submitted the form.
  select case when status = 'queued' and send_after is null then 'queued' end
    into v_mail
    from public.mail_log where response_id = v_id and kind = 'confirmation';

  return jsonb_build_object(
    'response_id', v_id,
    -- A form that sends tickets later keeps the code to itself: whoever submitted is told a ticket
    -- is coming, not given one.
    'ticket_code', case when v_delivery = 'on_submit' then v_ticket.code end,
    'ticket_later', v_ticket.id is not null and v_delivery is distinct from 'on_submit',
    'confirmation', v_mail
  );
end;
$$;
ALTER FUNCTION "public"."submit_form_response"("p_form_id" "uuid", "p_answers" "jsonb", "p_field_labels" "jsonb") OWNER TO "postgres";
COMMENT ON FUNCTION "public"."submit_form_response"("p_form_id" "uuid", "p_answers" "jsonb", "p_field_labels" "jsonb") IS
  'Stores a form response through the same triggers as a direct insert and returns the response id, the ticket code if the form hands tickets over on submit (or ticket_later when it sends them later), and the confirmation email status.';
