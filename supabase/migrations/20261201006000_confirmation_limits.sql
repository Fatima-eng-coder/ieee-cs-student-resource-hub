-- Loosens the limits on automatic confirmation emails.
--
-- 20261201003000 held a confirmation back in two per-inbox cases. Both are changed here:
--
--   * "One per inbox per form" (forms without tickets) is removed. A second registration with the
--     same address -- someone fixing a mistake, registering a friend from their own inbox, a
--     committee member testing -- was stored but silently got no email, and the registrant had no
--     way to know the form had worked. Every registration now gets its confirmation.
--
--   * "Three per inbox per day, across every form" is raised to ten. It still has a job: the forms
--     take any address without a login, so without some ceiling the society's sender could be
--     pointed at a stranger's inbox as often as a script likes. Ten covers group sign-ups and a
--     day of testing; anything past it is still recorded as 'skipped' and can be sent from the
--     portal's Outbox with "Send now".
--
-- The 120-per-form-per-hour deferral is unchanged. Apart from those two lines, the function body is
-- exactly the live definition it replaces (read back with pg_get_functiondef before writing this).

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
      new.form_id, new.id, v_ticket.id, v_form.confirmation_template_id,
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
