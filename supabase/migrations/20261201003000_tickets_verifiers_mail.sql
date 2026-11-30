-- Registrations that issue QR tickets, a gate verifier for security staff, and site email.
--
-- The pieces, in the order they are defined below:
--
--   1. Mail: one settings row (sender name, logo, footer), templates an admin writes, and an
--      outbox/log of every message the site sends or an admin copies out by hand.
--   2. Forms: per-form switches (send a confirmation email, issue tickets) and a per-field role
--      that says which answer is the person's name, email and photo.
--   3. Tickets: one per registration (or added by hand), with a short code that the QR carries,
--      and a status the gate and the portal both change: pending, present, absent, cancelled.
--   4. Verifier accounts: usernames and passwords the managers hand to the security team. They
--      are NOT Supabase logins -- a verifier must never be able to open the portal, and creating
--      an auth user for someone else needs the service key -- so they sign in through definer
--      functions that check a bcrypt hash and issue a session token.
--   5. Functions: issuing tickets, submitting a form and getting the ticket back, the public
--      ticket page, the verifier's sign-in and check-in, and account management.
--
-- Nothing here sends an email. The database queues it; the send-mail Edge Function delivers it.

set local statement_timeout = '120s';


-- =============================================================================================
-- 1. Mail
-- =============================================================================================

-- A single row, enforced by the boolean primary key that can only be true.
CREATE TABLE IF NOT EXISTS "public"."mail_settings" (
    "id" boolean DEFAULT true NOT NULL,
    "sender_name" "text" DEFAULT 'IEEE CS CUI'::"text" NOT NULL,
    "reply_to" "text" DEFAULT ''::"text" NOT NULL,
    "logo_url" "text" DEFAULT ''::"text" NOT NULL,
    "accent_color" "text" DEFAULT '#ff6c0c'::"text" NOT NULL,
    "footer_text" "text" DEFAULT 'IEEE Computer Society, COMSATS University Islamabad'::"text" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_by" "uuid",
    CONSTRAINT "mail_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mail_settings_singleton" CHECK ("id"),
    CONSTRAINT "mail_settings_sender_name_check" CHECK (("btrim"("sender_name") <> ''::"text")),
    CONSTRAINT "mail_settings_accent_color_check" CHECK (("accent_color" ~ '^#[0-9a-fA-F]{6}$'::"text")),
    CONSTRAINT "mail_settings_reply_to_check" CHECK (("reply_to" = ''::"text" OR "reply_to" ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'::"text"))
);
ALTER TABLE "public"."mail_settings" OWNER TO "postgres";
INSERT INTO "public"."mail_settings" ("id") VALUES (true) ON CONFLICT ("id") DO NOTHING;

CREATE TABLE IF NOT EXISTS "public"."mail_templates" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    -- What the template is written for. It decides which placeholders the editor offers; any
    -- template can still be used for any send.
    "kind" "text" DEFAULT 'confirmation'::"text" NOT NULL,
    "subject" "text" NOT NULL,
    "body" "text" DEFAULT ''::"text" NOT NULL,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "mail_templates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mail_templates_name_check" CHECK (("btrim"("name") <> ''::"text")),
    CONSTRAINT "mail_templates_subject_check" CHECK (("btrim"("subject") <> ''::"text")),
    CONSTRAINT "mail_templates_kind_check" CHECK (("kind" = ANY (ARRAY['confirmation'::"text", 'ticket'::"text", 'general'::"text"])))
);
ALTER TABLE "public"."mail_templates" OWNER TO "postgres";


-- =============================================================================================
-- 2. Forms: per-form switches and per-field roles
-- =============================================================================================

ALTER TABLE "public"."forms"
    ADD COLUMN IF NOT EXISTS "confirmation_email" boolean DEFAULT false NOT NULL,
    ADD COLUMN IF NOT EXISTS "confirmation_template_id" "uuid",
    ADD COLUMN IF NOT EXISTS "issue_tickets" boolean DEFAULT false NOT NULL,
    ADD COLUMN IF NOT EXISTS "ticket_template_id" "uuid";

DO $$
BEGIN
    ALTER TABLE ONLY "public"."forms"
        ADD CONSTRAINT "forms_confirmation_template_id_fkey" FOREIGN KEY ("confirmation_template_id")
        REFERENCES "public"."mail_templates"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    ALTER TABLE ONLY "public"."forms"
        ADD CONSTRAINT "forms_ticket_template_id_fkey" FOREIGN KEY ("ticket_template_id")
        REFERENCES "public"."mail_templates"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Which answer is the person's name, email or photo. Not unique in the database: the builder
-- saves a whole form in one batch, and moving the "email" role from one field to another would
-- trip a unique index halfway through that batch. The builder keeps it to one field per role;
-- every reader below takes the first field in page and field order if two ever claim it.
ALTER TABLE "public"."form_fields"
    ADD COLUMN IF NOT EXISTS "role" "text" DEFAULT 'none'::"text" NOT NULL;

DO $$
BEGIN
    ALTER TABLE "public"."form_fields"
        ADD CONSTRAINT "form_fields_role_check"
        CHECK (("role" = ANY (ARRAY['none'::"text", 'name'::"text", 'email'::"text", 'photo'::"text"])));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;


-- =============================================================================================
-- 3. Tickets
-- =============================================================================================

-- Ticket codes: 12 characters of Crockford base32 (0-9 and A-Z without I, L, O, U), so 60 random
-- bits, written XXXX-XXXX-XXXX. Long enough that guessing one is hopeless, short enough to read
-- out at a gate when a phone screen will not scan. 256 is a multiple of 32, so taking each random
-- byte modulo 32 is uniform.
CREATE OR REPLACE FUNCTION "private"."new_ticket_code"() RETURNS "text"
    LANGUAGE "plpgsql" VOLATILE
    SET "search_path" TO 'public'
    AS $$
declare
  alphabet constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  bytes bytea := extensions.gen_random_bytes(12);
  code text := '';
  i int;
begin
  for i in 0..11 loop
    code := code || substr(alphabet, (get_byte(bytes, i) % 32) + 1, 1);
  end loop;
  return code;
end;
$$;
ALTER FUNCTION "private"."new_ticket_code"() OWNER TO "postgres";
REVOKE ALL ON FUNCTION "private"."new_ticket_code"() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "private"."new_ticket_code"() TO "authenticated";

-- What a person typed or a camera read, reduced to the 12 stored characters: the last path
-- segment of a ticket URL, upper-cased, separators dropped, and the letters people confuse with
-- digits read as the digits Crockford says they mean.
CREATE OR REPLACE FUNCTION "private"."normalize_ticket_code"("p_input" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $$
  select translate(
           regexp_replace(
             upper(regexp_replace(coalesce(p_input, ''), '^.*/', '')),
             '[^0-9A-Z]', '', 'g'),
           'OIL', '011');
$$;
ALTER FUNCTION "private"."normalize_ticket_code"("p_input" "text") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "private"."normalize_ticket_code"("p_input" "text") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "private"."normalize_ticket_code"("p_input" "text") TO "authenticated";

CREATE TABLE IF NOT EXISTS "public"."tickets" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "form_id" "uuid" NOT NULL,
    -- NULL for a ticket added by hand (a guest, a speaker, a walk-in).
    "response_id" "uuid",
    "code" "text" DEFAULT "private"."new_ticket_code"() NOT NULL,
    -- Copied from the registration when the ticket is issued, so an admin can correct a typo in
    -- a name without editing the registration itself, which nobody edits after it is submitted.
    "attendee_name" "text" DEFAULT ''::"text" NOT NULL,
    "attendee_email" "text" DEFAULT ''::"text" NOT NULL,
    "photo_url" "text",
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "status_changed_at" timestamp with time zone,
    "status_changed_by_user" "uuid",
    "status_changed_by_verifier" "uuid",
    "note" "text" DEFAULT ''::"text" NOT NULL,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "tickets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "tickets_code_key" UNIQUE ("code"),
    CONSTRAINT "tickets_response_id_key" UNIQUE ("response_id"),
    CONSTRAINT "tickets_code_check" CHECK (("code" ~ '^[0-9A-HJKMNP-TV-Z]{12}$'::"text")),
    CONSTRAINT "tickets_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'present'::"text", 'absent'::"text", 'cancelled'::"text"])))
);
ALTER TABLE "public"."tickets" OWNER TO "postgres";

CREATE INDEX IF NOT EXISTS "tickets_form_id_idx" ON "public"."tickets" USING "btree" ("form_id", "created_at");

-- Every status change, by whom, from the portal or from a gate.
CREATE TABLE IF NOT EXISTS "public"."ticket_status_log" (
    "id" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
    "ticket_id" "uuid" NOT NULL,
    "from_status" "text" NOT NULL,
    "to_status" "text" NOT NULL,
    "by_user" "uuid",
    "by_verifier" "uuid",
    "changed_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "ticket_status_log_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "public"."ticket_status_log" OWNER TO "postgres";
CREATE INDEX IF NOT EXISTS "ticket_status_log_ticket_idx" ON "public"."ticket_status_log" USING "btree" ("ticket_id", "changed_at" DESC);


-- =============================================================================================
-- 4. Verifier accounts and sessions
-- =============================================================================================

CREATE TABLE IF NOT EXISTS "public"."verifier_accounts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "username" "text" NOT NULL,
    "display_name" "text" DEFAULT ''::"text" NOT NULL,
    -- bcrypt. Never readable by any client role: the column is left out of every SELECT grant.
    "password_hash" "text" NOT NULL,
    -- The registration forms this account may check people in for. NULL means every form that
    -- issues tickets -- convenient for a small team, and one switch for a bigger event.
    "form_ids" "uuid"[],
    "is_active" boolean DEFAULT true NOT NULL,
    "failed_attempts" integer DEFAULT 0 NOT NULL,
    "locked_until" timestamp with time zone,
    "last_login_at" timestamp with time zone,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "verifier_accounts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "verifier_accounts_username_check" CHECK (("username" ~ '^[a-z0-9][a-z0-9._-]{2,31}$'::"text"))
);
ALTER TABLE "public"."verifier_accounts" OWNER TO "postgres";
CREATE UNIQUE INDEX IF NOT EXISTS "verifier_accounts_username_key" ON "public"."verifier_accounts" USING "btree" ("username");

-- A NULL inside the list would make "is this form in it?" answer NULL rather than false, and a
-- NULL condition is treated as "not refused". The scope checks below are written so that cannot
-- happen anyway; this keeps the data itself honest.
DO $$
BEGIN
    ALTER TABLE "public"."verifier_accounts"
        ADD CONSTRAINT "verifier_accounts_form_ids_no_nulls"
        CHECK (("form_ids" IS NULL OR "array_position"("form_ids", NULL) IS NULL));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Sessions live in the private schema, which no API role can reach. Only the token's SHA-256 is
-- stored, so a database read never yields a usable token.
CREATE TABLE IF NOT EXISTS "private"."verifier_sessions" (
    "token_hash" "bytea" NOT NULL,
    "verifier_id" "uuid" NOT NULL REFERENCES "public"."verifier_accounts"("id") ON DELETE CASCADE,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "last_seen_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "verifier_sessions_pkey" PRIMARY KEY ("token_hash")
);
ALTER TABLE "private"."verifier_sessions" OWNER TO "postgres";
CREATE INDEX IF NOT EXISTS "verifier_sessions_verifier_idx" ON "private"."verifier_sessions" USING "btree" ("verifier_id");
REVOKE ALL ON TABLE "private"."verifier_sessions" FROM PUBLIC, "anon", "authenticated";


-- =============================================================================================
-- 1b. The mail outbox (after tickets, which it references)
-- =============================================================================================

-- One inbox, however its address is written: "+tag" suffixes dropped everywhere, and for Gmail
-- the dots as well, because victim+1@gmail.com and v.ictim@gmail.com are the same inbox as
-- victim@gmail.com. The per-address limits on automatic confirmations count by this.
CREATE OR REPLACE FUNCTION "private"."mailbox_key"("p_email" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $$
  select case
           when split_part(e, '@', 2) in ('gmail.com', 'googlemail.com')
             then replace(split_part(split_part(e, '@', 1), '+', 1), '.', '') || '@gmail.com'
           else split_part(split_part(e, '@', 1), '+', 1) || '@' || split_part(e, '@', 2)
         end
    from (select lower(btrim(coalesce(p_email, ''))) as e) as normalized;
$$;
ALTER FUNCTION "private"."mailbox_key"("p_email" "text") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "private"."mailbox_key"("p_email" "text") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "private"."mailbox_key"("p_email" "text") TO "authenticated", "service_role";

CREATE TABLE IF NOT EXISTS "public"."mail_log" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "kind" "text" NOT NULL,
    -- queued: waiting for the Edge Function. sending: claimed by one run. sent/failed: done.
    -- copied: an admin copied the message out to send it from their own mail. skipped: nothing
    -- to send (no address, template deleted) -- recorded so the portal can say why.
    "status" "text" DEFAULT 'queued'::"text" NOT NULL,
    "form_id" "uuid",
    "response_id" "uuid",
    "ticket_id" "uuid",
    "template_id" "uuid",
    "to_email" "text" DEFAULT ''::"text" NOT NULL,
    "to_mailbox" "text" GENERATED ALWAYS AS ("private"."mailbox_key"("to_email")) STORED,
    "to_name" "text" DEFAULT ''::"text" NOT NULL,
    "subject" "text" DEFAULT ''::"text" NOT NULL,
    "error" "text",
    "provider_message_id" "text",
    "attempts" integer DEFAULT 0 NOT NULL,
    "requested_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    -- When a send-mail run claimed the row ('sending'). A run the platform stops mid-send leaves
    -- the row there; the next flush puts rows claimed long ago back in the queue.
    "claimed_at" timestamp with time zone,
    -- Not before: a confirmation held back by the hourly limit waits here instead of being dropped.
    "send_after" timestamp with time zone,
    "sent_at" timestamp with time zone,
    CONSTRAINT "mail_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mail_log_kind_check" CHECK (("kind" = ANY (ARRAY['confirmation'::"text", 'ticket'::"text", 'general'::"text", 'test'::"text"]))),
    CONSTRAINT "mail_log_status_check" CHECK (("status" = ANY (ARRAY['queued'::"text", 'sending'::"text", 'sent'::"text", 'failed'::"text", 'copied'::"text", 'skipped'::"text"])))
);
ALTER TABLE "public"."mail_log" OWNER TO "postgres";
CREATE INDEX IF NOT EXISTS "mail_log_form_idx" ON "public"."mail_log" USING "btree" ("form_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "mail_log_ticket_idx" ON "public"."mail_log" USING "btree" ("ticket_id");
CREATE INDEX IF NOT EXISTS "mail_log_queued_idx" ON "public"."mail_log" USING "btree" ("created_at") WHERE ("status" = 'queued'::"text");
-- One automatic confirmation per registration, however many times a submit is retried.
CREATE UNIQUE INDEX IF NOT EXISTS "mail_log_one_confirmation_per_response" ON "public"."mail_log" USING "btree" ("response_id") WHERE ("kind" = 'confirmation'::"text");
-- For the confirmation limits in after_form_response_insert().
CREATE INDEX IF NOT EXISTS "mail_log_confirmation_mailbox_idx" ON "public"."mail_log" USING "btree" ("to_mailbox", "created_at" DESC) WHERE ("kind" = 'confirmation'::"text");
CREATE INDEX IF NOT EXISTS "mail_log_confirmation_form_idx" ON "public"."mail_log" USING "btree" ("form_id", "to_mailbox") WHERE ("kind" = 'confirmation'::"text");


-- =============================================================================================
-- Foreign keys (ON DELETE SET NULL for people, CASCADE for what a row belongs to)
-- =============================================================================================

DO $$ BEGIN
    ALTER TABLE ONLY "public"."tickets" ADD CONSTRAINT "tickets_form_id_fkey"
        FOREIGN KEY ("form_id") REFERENCES "public"."forms"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE ONLY "public"."tickets" ADD CONSTRAINT "tickets_response_id_fkey"
        FOREIGN KEY ("response_id") REFERENCES "public"."form_responses"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE ONLY "public"."tickets" ADD CONSTRAINT "tickets_status_changed_by_user_fkey"
        FOREIGN KEY ("status_changed_by_user") REFERENCES "auth"."users"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE ONLY "public"."tickets" ADD CONSTRAINT "tickets_status_changed_by_verifier_fkey"
        FOREIGN KEY ("status_changed_by_verifier") REFERENCES "public"."verifier_accounts"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE ONLY "public"."tickets" ADD CONSTRAINT "tickets_created_by_fkey"
        FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE ONLY "public"."ticket_status_log" ADD CONSTRAINT "ticket_status_log_ticket_id_fkey"
        FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE ONLY "public"."ticket_status_log" ADD CONSTRAINT "ticket_status_log_by_user_fkey"
        FOREIGN KEY ("by_user") REFERENCES "auth"."users"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE ONLY "public"."ticket_status_log" ADD CONSTRAINT "ticket_status_log_by_verifier_fkey"
        FOREIGN KEY ("by_verifier") REFERENCES "public"."verifier_accounts"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE ONLY "public"."verifier_accounts" ADD CONSTRAINT "verifier_accounts_created_by_fkey"
        FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE ONLY "public"."mail_templates" ADD CONSTRAINT "mail_templates_created_by_fkey"
        FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE ONLY "public"."mail_settings" ADD CONSTRAINT "mail_settings_updated_by_fkey"
        FOREIGN KEY ("updated_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE ONLY "public"."mail_log" ADD CONSTRAINT "mail_log_form_id_fkey"
        FOREIGN KEY ("form_id") REFERENCES "public"."forms"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE ONLY "public"."mail_log" ADD CONSTRAINT "mail_log_response_id_fkey"
        FOREIGN KEY ("response_id") REFERENCES "public"."form_responses"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE ONLY "public"."mail_log" ADD CONSTRAINT "mail_log_ticket_id_fkey"
        FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE ONLY "public"."mail_log" ADD CONSTRAINT "mail_log_template_id_fkey"
        FOREIGN KEY ("template_id") REFERENCES "public"."mail_templates"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE ONLY "public"."mail_log" ADD CONSTRAINT "mail_log_requested_by_fkey"
        FOREIGN KEY ("requested_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;


-- =============================================================================================
-- updated_at triggers
-- =============================================================================================

CREATE OR REPLACE TRIGGER "mail_templates_set_updated_at" BEFORE UPDATE ON "public"."mail_templates"
    FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();
CREATE OR REPLACE TRIGGER "mail_settings_set_updated_at" BEFORE UPDATE ON "public"."mail_settings"
    FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();
CREATE OR REPLACE TRIGGER "tickets_set_updated_at" BEFORE UPDATE ON "public"."tickets"
    FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();
CREATE OR REPLACE TRIGGER "verifier_accounts_set_updated_at" BEFORE UPDATE ON "public"."verifier_accounts"
    FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();


-- =============================================================================================
-- Ticket status: who changed it, and the log
-- =============================================================================================

-- The status_changed_* columns are written here and only here. A client could otherwise claim
-- that a gate admitted someone the portal admitted, or forge the time. A verifier function marks
-- itself with a transaction-local setting before its update; everything else is the signed-in
-- user. On an update that does not touch the status the stamps are carried over unchanged.
CREATE OR REPLACE FUNCTION "private"."stamp_ticket_status"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_verifier text := nullif(current_setting('app.ticket_verifier_id', true), '');
begin
  if tg_op = 'INSERT' then
    new.status_changed_at := case when new.status = 'pending' then null else now() end;
    new.status_changed_by_user := case when new.status = 'pending' then null else (select auth.uid()) end;
    new.status_changed_by_verifier := null;
    return new;
  end if;

  if new.status is distinct from old.status then
    new.status_changed_at := now();
    if v_verifier is not null then
      new.status_changed_by_verifier := v_verifier::uuid;
      new.status_changed_by_user := null;
    else
      new.status_changed_by_user := (select auth.uid());
      new.status_changed_by_verifier := null;
    end if;
  else
    -- Kept as they were -- except that clearing one is allowed. That is what ON DELETE SET NULL
    -- does when the account behind a stamp is deleted, and restoring the old id there would
    -- break the foreign key and make that account impossible to delete.
    new.status_changed_at := old.status_changed_at;
    if new.status_changed_by_user is not null then
      new.status_changed_by_user := old.status_changed_by_user;
    end if;
    if new.status_changed_by_verifier is not null then
      new.status_changed_by_verifier := old.status_changed_by_verifier;
    end if;
  end if;

  -- The code and the registration a ticket belongs to are what the QR and the history point at.
  new.code := old.code;
  new.response_id := old.response_id;
  new.form_id := old.form_id;
  return new;
end;
$$;
ALTER FUNCTION "private"."stamp_ticket_status"() OWNER TO "postgres";

CREATE OR REPLACE TRIGGER "tickets_stamp_status" BEFORE INSERT OR UPDATE ON "public"."tickets"
    FOR EACH ROW EXECUTE FUNCTION "private"."stamp_ticket_status"();

CREATE OR REPLACE FUNCTION "private"."log_ticket_status"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if new.status is distinct from old.status then
    insert into public.ticket_status_log (ticket_id, from_status, to_status, by_user, by_verifier)
    values (new.id, old.status, new.status, new.status_changed_by_user, new.status_changed_by_verifier);
  end if;
  return null;
end;
$$;
ALTER FUNCTION "private"."log_ticket_status"() OWNER TO "postgres";

CREATE OR REPLACE TRIGGER "tickets_log_status" AFTER UPDATE OF "status" ON "public"."tickets"
    FOR EACH ROW EXECUTE FUNCTION "private"."log_ticket_status"();


-- =============================================================================================
-- Reading a registration: name, email and photo
-- =============================================================================================

-- The answer to the first field carrying the given role, as text. When no field has been tagged,
-- a sensible guess, so a form built before roles existed still issues usable tickets: the first
-- email field (or email-format field) for 'email', the first image field for 'photo', and the
-- first short-text field whose label mentions a name for 'name'.
CREATE OR REPLACE FUNCTION "private"."response_answer_for_role"("p_form_id" "uuid", "p_answers" "jsonb", "p_role" "text") RETURNS "text"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_field uuid;
  v_value jsonb;
begin
  select f.id into v_field
    from public.form_fields f
    join public.form_pages p on p.id = f.page_id
   where f.form_id = p_form_id and f.role = p_role
   order by p.sort_order, f.sort_order, f.created_at
   limit 1;

  if v_field is null then
    select f.id into v_field
      from public.form_fields f
      join public.form_pages p on p.id = f.page_id
     where f.form_id = p_form_id
       and case p_role
             when 'email' then f.field_type = 'email' or f.format in ('email', 'gmail', 'university-email')
             when 'photo' then f.field_type = 'image'
             when 'name'  then f.field_type = 'short_text' and f.label ~* 'name'
             else false
           end
     order by p.sort_order, f.sort_order, f.created_at
     limit 1;
  end if;

  if v_field is null then
    return null;
  end if;

  v_value := p_answers -> v_field::text;
  return case jsonb_typeof(v_value)
           when 'string' then nullif(btrim(v_value #>> '{}'), '')
           when 'array'  then nullif(btrim((select string_agg(x, ', ') from jsonb_array_elements_text(v_value) x)), '')
           else null
         end;
end;
$$;
ALTER FUNCTION "private"."response_answer_for_role"("p_form_id" "uuid", "p_answers" "jsonb", "p_role" "text") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "private"."response_answer_for_role"("p_form_id" "uuid", "p_answers" "jsonb", "p_role" "text") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "private"."response_answer_for_role"("p_form_id" "uuid", "p_answers" "jsonb", "p_role" "text") TO "authenticated";

-- Only addresses that look like one are used for mail; anything else is left blank on the ticket
-- rather than queued for a send that would bounce.
CREATE OR REPLACE FUNCTION "private"."clean_email"("p_value" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $$
  select case
           when lower(btrim(coalesce(p_value, ''))) ~ '^[^@\s,;<>"]+@[^@\s,;<>"]+\.[a-z]{2,}$' then lower(btrim(p_value))
           else ''
         end;
$$;
ALTER FUNCTION "private"."clean_email"("p_value" "text") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "private"."clean_email"("p_value" "text") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "private"."clean_email"("p_value" "text") TO "authenticated";

-- The public URL prefix of THIS project's storage. Upload answers and ticket photos are trusted
-- only when they start here: any Supabase project's URLs share the same shape, and a file in
-- somebody else's bucket can be replaced by them after an admin has looked at it. The project ref
-- is public (it is in every storage URL the site serves); this is the one place that names it.
CREATE OR REPLACE FUNCTION "private"."storage_public_prefix"() RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $$
  select 'https://ssfryhrjuqejlgghsxhb.supabase.co/storage/v1/object/public/'::text;
$$;
ALTER FUNCTION "private"."storage_public_prefix"() OWNER TO "postgres";
REVOKE ALL ON FUNCTION "private"."storage_public_prefix"() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "private"."storage_public_prefix"() TO "authenticated";

-- Whether a URL is a file uploaded for this very form: our storage, the form's own folder, a plain
-- file name. The older event-images/form-uploads/ folder is still accepted, because the site that
-- is live while this migration lands uploads there; it can be dropped once that site is replaced.
CREATE OR REPLACE FUNCTION "private"."is_form_upload_url"("p_url" "text", "p_form_id" "uuid") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $$
  select coalesce(p_url, '') ~ (
    '^' || replace(private.storage_public_prefix(), '.', '\.')
    || '(form-uploads|event-images/form-uploads)/' || p_form_id::text
    || '/[A-Za-z0-9][A-Za-z0-9._-]*$'
  );
$$;
ALTER FUNCTION "private"."is_form_upload_url"("p_url" "text", "p_form_id" "uuid") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "private"."is_form_upload_url"("p_url" "text", "p_form_id" "uuid") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "private"."is_form_upload_url"("p_url" "text", "p_form_id" "uuid") TO "authenticated";

-- A registrant's name as it may appear in an email the society sends: letters, spaces,
-- apostrophes and hyphens only, at most 80 characters. Anything else -- dots, slashes, digits --
-- is what turns "a name" into "verify your account at evil.example", which a mail client would
-- happily make clickable under the society's name.
CREATE OR REPLACE FUNCTION "private"."clean_person_name"("p_value" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $$
  select left(btrim(regexp_replace(
           regexp_replace(coalesce(p_value, ''), '[^[:alpha:][:space:]''-]', ' ', 'g'),
           '\s+', ' ', 'g')), 80);
$$;
ALTER FUNCTION "private"."clean_person_name"("p_value" "text") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "private"."clean_person_name"("p_value" "text") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "private"."clean_person_name"("p_value" "text") TO "authenticated";

-- Issues the ticket for one registration, or returns the one it already has.
CREATE OR REPLACE FUNCTION "private"."issue_ticket_for_response"("p_response_id" "uuid") RETURNS "public"."tickets"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_response public.form_responses;
  v_ticket   public.tickets;
  v_photo    text;
begin
  select * into v_ticket from public.tickets where response_id = p_response_id;
  if found then
    return v_ticket;
  end if;

  select * into v_response from public.form_responses where id = p_response_id;
  if not found then
    raise exception 'No registration with that id' using errcode = 'P0002';
  end if;

  v_photo := private.response_answer_for_role(v_response.form_id, v_response.answers, 'photo');
  -- Only a file uploaded for this form, in our own storage, is ever shown on a ticket or at the
  -- gate. The answer trigger already refuses anything else; this is the second lock on the door.
  if v_photo is not null and not private.is_form_upload_url(v_photo, v_response.form_id) then
    v_photo := null;
  end if;

  insert into public.tickets (form_id, response_id, attendee_name, attendee_email, photo_url)
  values (
    v_response.form_id,
    v_response.id,
    -- Cleaned like a confirmation's name: it is shown at the gate and goes out in ticket emails.
    private.clean_person_name(private.response_answer_for_role(v_response.form_id, v_response.answers, 'name')),
    private.clean_email(coalesce(
      private.response_answer_for_role(v_response.form_id, v_response.answers, 'email'),
      v_response.student_email)),
    v_photo
  )
  on conflict (response_id) do nothing
  returning * into v_ticket;

  if v_ticket.id is null then
    select * into v_ticket from public.tickets where response_id = p_response_id;
  end if;
  return v_ticket;
end;
$$;
ALTER FUNCTION "private"."issue_ticket_for_response"("p_response_id" "uuid") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "private"."issue_ticket_for_response"("p_response_id" "uuid") FROM PUBLIC;

-- After a registration is stored: a ticket if the form issues them, and the confirmation email
-- queued if the form sends one. A trigger rather than code in the submit function, so a response
-- that arrives any other way -- an older copy of the site still open in someone's tab -- gets
-- exactly the same treatment.
--
-- The confirmation goes to whatever address the registrant typed, and registering needs no login,
-- so without limits this would be a way to make the society's sender email anyone, as often as a
-- script likes. The limits count by INBOX (private.mailbox_key), so "+tag" and Gmail dot variants
-- of one address are one address:
--
--   * at most three automatic confirmations to one inbox per day, across every form;
--   * on a form that does not issue tickets, one per inbox per form -- a second registration
--     naming the same address is stored but not emailed again. Ticket forms are left out of this
--     one on purpose: each registration's ticket is unique, and holding it back would let anyone
--     who registers first with someone else's address suppress that person's own ticket;
--   * at most 120 automatic confirmations per form per hour. Past that a confirmation is not
--     dropped but DEFERRED by an hour (send_after), so a registration rush delays emails rather
--     than losing them, while a flood still cannot spend the whole day's provider quota at once.
--
-- A message held back by a per-inbox limit is recorded as 'skipped' with the reason, and an admin
-- can still send it from the portal. The per-form count cannot race: the seat-limit trigger holds
-- the form's row locked until this transaction commits.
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
      when not v_form.issue_tickets and exists (
        select 1 from public.mail_log m
         where m.kind = 'confirmation' and m.form_id = new.form_id and m.to_mailbox = v_mailbox
           and m.status in ('queued', 'sending', 'sent'))
        then 'A confirmation was already sent to this address for this form.'
      when (select count(*) from public.mail_log m
             where m.kind = 'confirmation' and m.to_mailbox = v_mailbox
               and m.status in ('queued', 'sending', 'sent')
               and m.created_at > now() - interval '1 day') >= 3
        then 'Held back: this address already received three confirmations today. Send it from the portal if it is genuine.'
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

CREATE OR REPLACE TRIGGER "form_responses_after_insert" AFTER INSERT ON "public"."form_responses"
    FOR EACH ROW EXECUTE FUNCTION "private"."after_form_response_insert"();


-- =============================================================================================
-- Checking a response's answers, on every way in
-- =============================================================================================

-- Anon may still insert into form_responses directly (the site that is live while this lands does
-- exactly that), so the checks live in a BEFORE INSERT trigger rather than in the submit function
-- alone. It runs after the open/closed and seat-limit trigger and the format trigger (triggers of
-- the same timing fire in name order), so "this form is closed" is still the answer a late
-- submission gets.
--
--   * answers for questions the form does not have are dropped rather than stored;
--   * the whole answer object is capped in size;
--   * required questions must be answered (the form page checked this; a hand-made request did not
--     have to);
--   * an upload answer must be a file uploaded for THIS form to OUR storage, so nobody can put an
--     arbitrary URL, a file from another form, or an image they can still swap, in front of an
--     admin or a gate.
CREATE OR REPLACE FUNCTION "private"."enforce_form_answer_shape"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_field  record;
  v_answer jsonb;
  v_text   text;
begin
  if new.answers is null or jsonb_typeof(new.answers) <> 'object' then
    raise exception 'The answers are missing.' using errcode = '22023';
  end if;
  if new.field_labels is not null and jsonb_typeof(new.field_labels) <> 'object' then
    raise exception 'The question labels are malformed.' using errcode = '22023';
  end if;
  if pg_column_size(new.answers) > 200000 or pg_column_size(new.field_labels) > 50000 then
    raise exception 'The answers are too long.' using errcode = '22023';
  end if;

  new.answers := (
    select coalesce(jsonb_object_agg(e.k, e.v), '{}'::jsonb)
      from jsonb_each(new.answers) as e(k, v)
     where exists (select 1 from public.form_fields f where f.form_id = new.form_id and f.id::text = e.k)
  );

  for v_field in
    select f.id, f.label, f.field_type, f.required
      from public.form_fields f
     where f.form_id = new.form_id
  loop
    v_answer := new.answers -> v_field.id::text;
    v_text := case jsonb_typeof(v_answer)
                when 'string' then btrim(v_answer #>> '{}')
                when 'array'  then case when jsonb_array_length(v_answer) > 0 then 'x' else '' end
                else ''
              end;

    if v_field.required and coalesce(v_text, '') = '' then
      raise exception 'Please answer "%".', v_field.label using errcode = '23514';
    end if;

    if v_field.field_type in ('file', 'image') and coalesce(v_text, '') <> '' then
      if jsonb_typeof(v_answer) <> 'string' or not private.is_form_upload_url(v_text, new.form_id) then
        raise exception 'The upload for "%" did not come from this form.', v_field.label using errcode = '23514';
      end if;
    end if;
  end loop;

  return new;
end;
$$;
ALTER FUNCTION "private"."enforce_form_answer_shape"() OWNER TO "postgres";

CREATE OR REPLACE TRIGGER "form_responses_enforce_shape" BEFORE INSERT ON "public"."form_responses"
    FOR EACH ROW EXECUTE FUNCTION "private"."enforce_form_answer_shape"();


-- =============================================================================================
-- Submitting a form and getting the ticket back
-- =============================================================================================

-- The public form used to insert directly, and anon cannot read back a row, so the person who had
-- just registered could never be shown their ticket. This inserts the same row -- every trigger
-- still runs: the open/closed window and seat limit, answer formats and shape, the student email
-- stamp, and after it the ticket and the confirmation -- and hands back the response id, the
-- ticket code if one was issued, and the confirmation's status.
CREATE OR REPLACE FUNCTION "public"."submit_form_response"("p_form_id" "uuid", "p_answers" "jsonb", "p_field_labels" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_status  text;
  v_id      uuid;
  v_ticket  public.tickets;
  v_mail    text;
begin
  -- Read under no special privilege beyond what the caller has anyway: an open form is visible to
  -- everyone. A draft or closed form is refused here with a clear message; the timing window and
  -- the seat limit are the limit trigger's to judge.
  select status into v_status from public.forms where id = p_form_id;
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
    'ticket_code', v_ticket.code,
    'confirmation', v_mail
  );
end;
$$;
ALTER FUNCTION "public"."submit_form_response"("p_form_id" "uuid", "p_answers" "jsonb", "p_field_labels" "jsonb") OWNER TO "postgres";
COMMENT ON FUNCTION "public"."submit_form_response"("p_form_id" "uuid", "p_answers" "jsonb", "p_field_labels" "jsonb") IS
  'Stores a form response through the same triggers as a direct insert and returns the response id, the ticket code if the form issues tickets, and the confirmation email status.';
REVOKE ALL ON FUNCTION "public"."submit_form_response"("p_form_id" "uuid", "p_answers" "jsonb", "p_field_labels" "jsonb") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."submit_form_response"("p_form_id" "uuid", "p_answers" "jsonb", "p_field_labels" "jsonb") TO "anon", "authenticated";


-- =============================================================================================
-- The public ticket page
-- =============================================================================================

-- What the person holding a ticket sees when they open its link: the event, their name and
-- whether they have been checked in. The code is the credential; 60 random bits cannot be guessed.
-- Email and photo are deliberately not returned.
CREATE OR REPLACE FUNCTION "public"."ticket_public"("p_code" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_code text := private.normalize_ticket_code(p_code);
  v_row  record;
begin
  if length(v_code) <> 12 then
    return null;
  end if;

  select t.code, t.attendee_name, t.status, t.status_changed_at, f.title as form_title
    into v_row
    from public.tickets t
    join public.forms f on f.id = t.form_id
   where t.code = v_code;

  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'code', v_row.code,
    'attendee_name', v_row.attendee_name,
    'status', v_row.status,
    'status_changed_at', v_row.status_changed_at,
    'form_title', v_row.form_title
  );
end;
$$;
ALTER FUNCTION "public"."ticket_public"("p_code" "text") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."ticket_public"("p_code" "text") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."ticket_public"("p_code" "text") TO "anon", "authenticated";


-- =============================================================================================
-- Portal: issuing tickets in bulk
-- =============================================================================================

CREATE OR REPLACE FUNCTION "public"."issue_tickets_for_form"("p_form_id" "uuid") RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_id uuid;
  v_count integer := 0;
begin
  if not private.can_manage_content() then
    raise exception 'Only content managers can issue tickets.' using errcode = '42501';
  end if;

  for v_id in
    select r.id from public.form_responses r
     where r.form_id = p_form_id
       and not exists (select 1 from public.tickets t where t.response_id = r.id)
     order by r.created_at
  loop
    perform private.issue_ticket_for_response(v_id);
    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;
ALTER FUNCTION "public"."issue_tickets_for_form"("p_form_id" "uuid") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."issue_tickets_for_form"("p_form_id" "uuid") FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."issue_tickets_for_form"("p_form_id" "uuid") FROM "anon";
GRANT EXECUTE ON FUNCTION "public"."issue_tickets_for_form"("p_form_id" "uuid") TO "authenticated";

-- Lets the send-mail Edge Function ask, with the caller's own token, whether they may send.
CREATE OR REPLACE FUNCTION "public"."can_manage_content"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select private.can_manage_content();
$$;
ALTER FUNCTION "public"."can_manage_content"() OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."can_manage_content"() FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."can_manage_content"() FROM "anon";
GRANT EXECUTE ON FUNCTION "public"."can_manage_content"() TO "authenticated";


-- =============================================================================================
-- Portal: verifier accounts
-- =============================================================================================

CREATE OR REPLACE FUNCTION "private"."assert_verifier_password"("p_password" "text") RETURNS void
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $$
begin
  if p_password is null or length(p_password) < 10 then
    raise exception 'The password must be at least 10 characters.' using errcode = '22023';
  end if;
  if length(p_password) > 72 then
    -- bcrypt only reads the first 72 bytes; refusing more is clearer than ignoring the rest.
    raise exception 'The password must be at most 72 characters.' using errcode = '22023';
  end if;
end;
$$;
ALTER FUNCTION "private"."assert_verifier_password"("p_password" "text") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "private"."assert_verifier_password"("p_password" "text") FROM PUBLIC;

CREATE OR REPLACE FUNCTION "public"."create_verifier_account"("p_username" "text", "p_display_name" "text", "p_password" "text", "p_form_ids" "uuid"[]) RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_id uuid;
begin
  if not private.can_manage_content() then
    raise exception 'Only content managers can create verifier accounts.' using errcode = '42501';
  end if;
  perform private.assert_verifier_password(p_password);

  insert into public.verifier_accounts (username, display_name, password_hash, form_ids, created_by)
  values (
    lower(btrim(p_username)),
    left(btrim(coalesce(p_display_name, '')), 80),
    extensions.crypt(p_password, extensions.gen_salt('bf', 10)),
    case when p_form_ids is null or cardinality(array_remove(p_form_ids, null)) = 0 then null else array_remove(p_form_ids, null) end,
    (select auth.uid())
  )
  returning id into v_id;

  return v_id;
exception
  when unique_violation then
    raise exception 'That username is already taken.' using errcode = '23505';
  when check_violation then
    raise exception 'Usernames are 3 to 32 characters: lowercase letters, digits, dots, dashes and underscores.' using errcode = '23514';
end;
$$;
ALTER FUNCTION "public"."create_verifier_account"("p_username" "text", "p_display_name" "text", "p_password" "text", "p_form_ids" "uuid"[]) OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."create_verifier_account"("p_username" "text", "p_display_name" "text", "p_password" "text", "p_form_ids" "uuid"[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."create_verifier_account"("p_username" "text", "p_display_name" "text", "p_password" "text", "p_form_ids" "uuid"[]) FROM "anon";
GRANT EXECUTE ON FUNCTION "public"."create_verifier_account"("p_username" "text", "p_display_name" "text", "p_password" "text", "p_form_ids" "uuid"[]) TO "authenticated";

-- A new password also signs the account out everywhere and lifts any lockout.
CREATE OR REPLACE FUNCTION "public"."set_verifier_password"("p_id" "uuid", "p_password" "text") RETURNS void
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if not private.can_manage_content() then
    raise exception 'Only content managers can change verifier passwords.' using errcode = '42501';
  end if;
  perform private.assert_verifier_password(p_password);

  update public.verifier_accounts
     set password_hash = extensions.crypt(p_password, extensions.gen_salt('bf', 10)),
         failed_attempts = 0,
         locked_until = null
   where id = p_id;
  if not found then
    raise exception 'That verifier account no longer exists.' using errcode = 'P0002';
  end if;

  delete from private.verifier_sessions where verifier_id = p_id;
  delete from private.verifier_login_attempts
   where username = (select username from public.verifier_accounts where id = p_id);
end;
$$;
ALTER FUNCTION "public"."set_verifier_password"("p_id" "uuid", "p_password" "text") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."set_verifier_password"("p_id" "uuid", "p_password" "text") FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."set_verifier_password"("p_id" "uuid", "p_password" "text") FROM "anon";
GRANT EXECUTE ON FUNCTION "public"."set_verifier_password"("p_id" "uuid", "p_password" "text") TO "authenticated";

-- Ends every open session of an account: for "this phone was lost" without changing the password.
CREATE OR REPLACE FUNCTION "public"."sign_out_verifier"("p_id" "uuid") RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_count integer;
begin
  if not private.can_manage_content() then
    raise exception 'Only content managers can sign verifiers out.' using errcode = '42501';
  end if;
  delete from private.verifier_sessions where verifier_id = p_id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
ALTER FUNCTION "public"."sign_out_verifier"("p_id" "uuid") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."sign_out_verifier"("p_id" "uuid") FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."sign_out_verifier"("p_id" "uuid") FROM "anon";
GRANT EXECUTE ON FUNCTION "public"."sign_out_verifier"("p_id" "uuid") TO "authenticated";

-- Deactivating an account also ends its sessions, so "disable" takes effect at the gate at once.
CREATE OR REPLACE FUNCTION "private"."end_sessions_of_inactive_verifier"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if new.is_active is false and old.is_active is true then
    delete from private.verifier_sessions where verifier_id = new.id;
  end if;
  return null;
end;
$$;
ALTER FUNCTION "private"."end_sessions_of_inactive_verifier"() OWNER TO "postgres";

CREATE OR REPLACE TRIGGER "verifier_accounts_end_sessions" AFTER UPDATE OF "is_active" ON "public"."verifier_accounts"
    FOR EACH ROW EXECUTE FUNCTION "private"."end_sessions_of_inactive_verifier"();


-- =============================================================================================
-- The gate: verifier sign-in and check-in
-- =============================================================================================

-- The forms a verifier may work on: every form that issues tickets or already has some, narrowed
-- to the account's list when it has one.
CREATE OR REPLACE FUNCTION "private"."verifier_forms"("p_verifier_id" "uuid") RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'title', f.title) order by f.created_at desc), '[]'::jsonb)
    from public.forms f
    join public.verifier_accounts v on v.id = p_verifier_id
   where (f.issue_tickets or exists (select 1 from public.tickets t where t.form_id = f.id))
     and (v.form_ids is null or f.id = any (v.form_ids));
$$;
ALTER FUNCTION "private"."verifier_forms"("p_verifier_id" "uuid") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "private"."verifier_forms"("p_verifier_id" "uuid") FROM PUBLIC;

-- The account behind a live session token, or an error. Touches last_seen_at at most once a
-- minute, so a busy gate does not write a row per scan.
CREATE OR REPLACE FUNCTION "private"."verifier_from_token"("p_token" "text") RETURNS "public"."verifier_accounts"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_hash bytea;
  v_session private.verifier_sessions;
  v_account public.verifier_accounts;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    raise exception 'Please sign in again.' using errcode = '28000';
  end if;
  v_hash := extensions.digest(p_token, 'sha256');

  select * into v_session from private.verifier_sessions where token_hash = v_hash;
  if not found or v_session.expires_at <= now() then
    raise exception 'Your session has ended. Please sign in again.' using errcode = '28000';
  end if;

  select * into v_account from public.verifier_accounts where id = v_session.verifier_id;
  if not found or not v_account.is_active then
    raise exception 'This verifier account has been switched off.' using errcode = '28000';
  end if;

  if v_session.last_seen_at < now() - interval '1 minute' then
    update private.verifier_sessions set last_seen_at = now() where token_hash = v_hash;
  end if;

  return v_account;
end;
$$;
ALTER FUNCTION "private"."verifier_from_token"("p_token" "text") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "private"."verifier_from_token"("p_token" "text") FROM PUBLIC;

-- Where a sign-in attempt came from, as well as PostgREST can tell: the edge's own client-IP
-- header first, then the address the nearest proxy appended (the LAST x-forwarded-for entry; the
-- first can be anything the client likes). An IPv6 address is reduced to its /64: one machine
-- can use any address in its /64, so counting full addresses would hand it millions of "sources".
CREATE OR REPLACE FUNCTION "private"."request_source"() RETURNS "text"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO 'public'
    AS $$
declare
  v_headers   jsonb;
  v_forwarded text[];
  v_raw       text;
  v_ip        inet;
begin
  begin
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;
  exception when others then
    v_headers := null;
  end;
  if v_headers is null then
    return 'unknown';
  end if;

  v_raw := nullif(btrim(v_headers ->> 'cf-connecting-ip'), '');
  if v_raw is null then
    v_raw := nullif(btrim(v_headers ->> 'x-real-ip'), '');
  end if;
  if v_raw is null then
    v_forwarded := string_to_array(coalesce(v_headers ->> 'x-forwarded-for', ''), ',');
    if cardinality(v_forwarded) > 0 then
      v_raw := nullif(btrim(v_forwarded[cardinality(v_forwarded)]), '');
    end if;
  end if;
  if v_raw is null then
    return 'unknown';
  end if;

  begin
    v_ip := v_raw::inet;
    return case when family(v_ip) = 6 then network(set_masklen(v_ip, 64))::text else host(v_ip) end;
  exception when others then
    return left(v_raw, 64);
  end;
end;
$$;
ALTER FUNCTION "private"."request_source"() OWNER TO "postgres";
REVOKE ALL ON FUNCTION "private"."request_source"() FROM PUBLIC;

-- Sign-in attempts per source and username in the current ten-minute window. The row with
-- username '*' is the source's total (a real username can never be '*').
CREATE TABLE IF NOT EXISTS "private"."verifier_login_attempts" (
    "source" "text" NOT NULL,
    "username" "text" NOT NULL,
    "window_start" timestamp with time zone DEFAULT "now"() NOT NULL,
    "attempts" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "verifier_login_attempts_pkey" PRIMARY KEY ("source", "username")
);
ALTER TABLE "private"."verifier_login_attempts" OWNER TO "postgres";
REVOKE ALL ON TABLE "private"."verifier_login_attempts" FROM PUBLIC, "anon", "authenticated";
ALTER TABLE "private"."verifier_login_attempts" ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS "verifier_login_attempts_window_idx" ON "private"."verifier_login_attempts" USING "btree" ("window_start");

-- Counts one attempt in a (source, username) window and returns the count so far.
CREATE OR REPLACE FUNCTION "private"."count_login_attempt"("p_source" "text", "p_username" "text") RETURNS integer
    LANGUAGE "sql"
    SET "search_path" TO 'public'
    AS $$
  insert into private.verifier_login_attempts as a (source, username, window_start, attempts)
  values (p_source, p_username, now(), 1)
  on conflict (source, username) do update
     set attempts = case when a.window_start < now() - interval '10 minutes' then 1 else a.attempts + 1 end,
         window_start = case when a.window_start < now() - interval '10 minutes' then now() else a.window_start end
  returning attempts;
$$;
ALTER FUNCTION "private"."count_login_attempt"("p_source" "text", "p_username" "text") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "private"."count_login_attempt"("p_source" "text", "p_username" "text") FROM PUBLIC;

-- Signing in.
--
-- Every failure before the password is proven gets the same answer, and every path that checks a
-- password -- unknown username, wrong password, locked account -- pays for exactly one bcrypt
-- round, so neither the response nor its timing says whether a username exists or is locked.
--
-- The limits, all counted BEFORE any hashing so an anonymous caller cannot keep the database busy
-- with bcrypt:
--
--   * 20 attempts per username per source in ten minutes. On a venue's shared Wi-Fi an attendee
--     who hammers one gate account spends that account's budget on that network only; the guard on
--     mobile data, or already signed in (sessions last 16 hours), is unaffected;
--   * 300 attempts per source in ten minutes, whatever the usernames;
--   * 100 wrong passwords for an account from anywhere lock it for ten minutes -- the backstop
--     against guessing spread across many networks. A manager lifts it by setting a new password.
--
-- The counters are written and the failure is RETURNED rather than raised: an exception would roll
-- the counters back with it.
CREATE OR REPLACE FUNCTION "public"."verifier_login"("p_username" "text", "p_password" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_failed   constant jsonb := jsonb_build_object('error', 'Wrong username or password, or too many attempts. Wait a few minutes and try again.');
  v_username text := lower(btrim(coalesce(p_username, '')));
  v_source   text := private.request_source();
  v_valid    boolean;
  v_account  public.verifier_accounts;
  v_token    text;
  v_expires  timestamptz := now() + interval '16 hours';
begin
  v_valid := v_username ~ '^[a-z0-9][a-z0-9._-]{2,31}$'
             and length(coalesce(p_password, '')) between 1 and 72;

  if private.count_login_attempt(v_source, '*') > 300 then
    return v_failed;
  end if;
  if v_valid and private.count_login_attempt(v_source, v_username) > 20 then
    return v_failed;
  end if;

  -- Bounded housekeeping on every call, so a flood cannot grow the table without limit.
  delete from private.verifier_login_attempts
   where ctid in (select ctid from private.verifier_login_attempts
                   where window_start < now() - interval '1 day' limit 50);

  if not v_valid then
    perform extensions.crypt('x', extensions.gen_salt('bf', 10));
    return v_failed;
  end if;

  -- No row lock while hashing: the counters below are updated atomically after the fact.
  select * into v_account from public.verifier_accounts where username = v_username;

  if not found then
    perform extensions.crypt(p_password, extensions.gen_salt('bf', 10));
    return v_failed;
  end if;

  if v_account.locked_until is not null and v_account.locked_until > now() then
    perform extensions.crypt(p_password, v_account.password_hash);
    return v_failed;
  end if;

  if extensions.crypt(p_password, v_account.password_hash) <> v_account.password_hash then
    update public.verifier_accounts
       set failed_attempts = case when failed_attempts + 1 >= 100 then 0 else failed_attempts + 1 end,
           locked_until = case when failed_attempts + 1 >= 100 then now() + interval '10 minutes' else locked_until end
     where id = v_account.id;
    return v_failed;
  end if;

  -- From here on the password is proven, so a specific answer gives nothing away.
  if not v_account.is_active then
    raise exception 'This verifier account has been switched off.' using errcode = '28000';
  end if;

  update public.verifier_accounts
     set failed_attempts = 0, locked_until = null, last_login_at = now()
   where id = v_account.id;
  -- A guard who mistyped a few times on this network starts afresh after signing in.
  delete from private.verifier_login_attempts where source = v_source and username = v_username;
  delete from private.verifier_sessions where verifier_id = v_account.id and expires_at <= now();

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into private.verifier_sessions (token_hash, verifier_id, expires_at)
  values (extensions.digest(v_token, 'sha256'), v_account.id, v_expires);

  return jsonb_build_object(
    'token', v_token,
    'expires_at', v_expires,
    'verifier', jsonb_build_object('id', v_account.id, 'username', v_account.username, 'display_name', v_account.display_name),
    'forms', private.verifier_forms(v_account.id)
  );
end;
$$;
ALTER FUNCTION "public"."verifier_login"("p_username" "text", "p_password" "text") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."verifier_login"("p_username" "text", "p_password" "text") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."verifier_login"("p_username" "text", "p_password" "text") TO "anon", "authenticated";

CREATE OR REPLACE FUNCTION "public"."verifier_session"("p_token" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_account public.verifier_accounts := private.verifier_from_token(p_token);
begin
  return jsonb_build_object(
    'verifier', jsonb_build_object('id', v_account.id, 'username', v_account.username, 'display_name', v_account.display_name),
    'forms', private.verifier_forms(v_account.id)
  );
end;
$$;
ALTER FUNCTION "public"."verifier_session"("p_token" "text") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."verifier_session"("p_token" "text") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."verifier_session"("p_token" "text") TO "anon", "authenticated";

CREATE OR REPLACE FUNCTION "public"."verifier_logout"("p_token" "text") RETURNS void
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
begin
  if p_token is not null and p_token ~ '^[0-9a-f]{64}$' then
    delete from private.verifier_sessions where token_hash = extensions.digest(p_token, 'sha256');
  end if;
end;
$$;
ALTER FUNCTION "public"."verifier_logout"("p_token" "text") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."verifier_logout"("p_token" "text") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."verifier_logout"("p_token" "text") TO "anon", "authenticated";

-- What the gate shows about a ticket. Email is left out: security staff need the face and the
-- name, not the address.
CREATE OR REPLACE FUNCTION "private"."ticket_for_gate"("p_ticket" "public"."tickets") RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select jsonb_build_object(
    'id', p_ticket.id,
    'code', p_ticket.code,
    'form_id', p_ticket.form_id,
    'form_title', (select title from public.forms where id = p_ticket.form_id),
    'attendee_name', p_ticket.attendee_name,
    'photo_url', p_ticket.photo_url,
    'status', p_ticket.status,
    'status_changed_at', p_ticket.status_changed_at,
    'status_changed_by', coalesce(
      (select coalesce(nullif(display_name, ''), username) from public.verifier_accounts where id = p_ticket.status_changed_by_verifier),
      (select name from public.profiles where id = p_ticket.status_changed_by_user)
    )
  );
$$;
ALTER FUNCTION "private"."ticket_for_gate"("p_ticket" "public"."tickets") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "private"."ticket_for_gate"("p_ticket" "public"."tickets") FROM PUBLIC;

-- Scan to admit, in one step. Reads the code, checks it belongs to the event the gate is working
-- and that this account may work it, and admits a pending (or earlier marked absent) ticket. A
-- ticket already admitted comes back as "already_present" with when and by whom, which is the
-- answer that matters when a screenshot of one QR is passed down a queue. The row lock makes two
-- gates scanning the same code at the same moment admit it once.
CREATE OR REPLACE FUNCTION "public"."verifier_check_in"("p_token" "text", "p_code" "text", "p_form_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_account public.verifier_accounts := private.verifier_from_token(p_token);
  v_code    text := private.normalize_ticket_code(p_code);
  v_ticket  public.tickets;
begin
  if length(v_code) <> 12 then
    return jsonb_build_object('result', 'not_found');
  end if;

  select * into v_ticket from public.tickets where code = v_code for update;
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  if v_account.form_ids is not null and array_position(v_account.form_ids, v_ticket.form_id) is null then
    return jsonb_build_object('result', 'not_allowed', 'form_title', (select title from public.forms where id = v_ticket.form_id));
  end if;

  if p_form_id is not null and v_ticket.form_id <> p_form_id then
    return jsonb_build_object('result', 'wrong_event', 'ticket', private.ticket_for_gate(v_ticket));
  end if;

  if v_ticket.status = 'cancelled' then
    return jsonb_build_object('result', 'cancelled', 'ticket', private.ticket_for_gate(v_ticket));
  end if;

  if v_ticket.status = 'present' then
    return jsonb_build_object('result', 'already_present', 'ticket', private.ticket_for_gate(v_ticket));
  end if;

  perform set_config('app.ticket_verifier_id', v_account.id::text, true);
  update public.tickets set status = 'present' where id = v_ticket.id returning * into v_ticket;
  perform set_config('app.ticket_verifier_id', '', true);

  return jsonb_build_object('result', 'admitted', 'ticket', private.ticket_for_gate(v_ticket));
end;
$$;
ALTER FUNCTION "public"."verifier_check_in"("p_token" "text", "p_code" "text", "p_form_id" "uuid") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."verifier_check_in"("p_token" "text", "p_code" "text", "p_form_id" "uuid") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."verifier_check_in"("p_token" "text", "p_code" "text", "p_form_id" "uuid") TO "anon", "authenticated";

-- Corrections at the gate: undo an admission, mark someone absent, put them back to pending.
-- Cancelling a ticket is a portal decision, not a gate one.
CREATE OR REPLACE FUNCTION "public"."verifier_set_status"("p_token" "text", "p_ticket_id" "uuid", "p_status" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_account public.verifier_accounts := private.verifier_from_token(p_token);
  v_ticket  public.tickets;
begin
  if p_status not in ('pending', 'present', 'absent') then
    raise exception 'That status cannot be set from the gate.' using errcode = '22023';
  end if;

  select * into v_ticket from public.tickets where id = p_ticket_id for update;
  if not found then
    raise exception 'That ticket no longer exists.' using errcode = 'P0002';
  end if;
  if v_account.form_ids is not null and array_position(v_account.form_ids, v_ticket.form_id) is null then
    raise exception 'This account cannot check people in for that event.' using errcode = '42501';
  end if;
  if v_ticket.status = 'cancelled' then
    raise exception 'This ticket has been cancelled.' using errcode = '42501';
  end if;

  perform set_config('app.ticket_verifier_id', v_account.id::text, true);
  update public.tickets set status = p_status where id = v_ticket.id returning * into v_ticket;
  perform set_config('app.ticket_verifier_id', '', true);

  return jsonb_build_object('ticket', private.ticket_for_gate(v_ticket));
end;
$$;
ALTER FUNCTION "public"."verifier_set_status"("p_token" "text", "p_ticket_id" "uuid", "p_status" "text") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."verifier_set_status"("p_token" "text", "p_ticket_id" "uuid", "p_status" "text") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."verifier_set_status"("p_token" "text", "p_ticket_id" "uuid", "p_status" "text") TO "anon", "authenticated";

-- Head counts for the event the gate is working, plus its last few admissions.
CREATE OR REPLACE FUNCTION "public"."verifier_stats"("p_token" "text", "p_form_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  v_account public.verifier_accounts := private.verifier_from_token(p_token);
begin
  if p_form_id is null or (v_account.form_ids is not null and array_position(v_account.form_ids, p_form_id) is null) then
    raise exception 'This account cannot check people in for that event.' using errcode = '42501';
  end if;

  return (
    select jsonb_build_object(
      'total',     count(*) filter (where status <> 'cancelled'),
      'present',   count(*) filter (where status = 'present'),
      'absent',    count(*) filter (where status = 'absent'),
      'pending',   count(*) filter (where status = 'pending'),
      'cancelled', count(*) filter (where status = 'cancelled')
    )
    from public.tickets where form_id = p_form_id
  );
end;
$$;
ALTER FUNCTION "public"."verifier_stats"("p_token" "text", "p_form_id" "uuid") OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."verifier_stats"("p_token" "text", "p_form_id" "uuid") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."verifier_stats"("p_token" "text", "p_form_id" "uuid") TO "anon", "authenticated";


-- =============================================================================================
-- Row level security and grants
-- =============================================================================================

ALTER TABLE "public"."mail_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mail_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mail_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."tickets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."ticket_status_log" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."verifier_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "private"."verifier_sessions" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Content managers can manage mail settings" ON "public"."mail_settings";
CREATE POLICY "Content managers can manage mail settings" ON "public"."mail_settings" TO "authenticated"
    USING (( SELECT "private"."can_manage_content"() AS "can_manage_content"))
    WITH CHECK (( SELECT "private"."can_manage_content"() AS "can_manage_content"));

DROP POLICY IF EXISTS "Content managers can manage mail templates" ON "public"."mail_templates";
CREATE POLICY "Content managers can manage mail templates" ON "public"."mail_templates" TO "authenticated"
    USING (( SELECT "private"."can_manage_content"() AS "can_manage_content"))
    WITH CHECK (( SELECT "private"."can_manage_content"() AS "can_manage_content"));

DROP POLICY IF EXISTS "Content managers can manage the mail log" ON "public"."mail_log";
CREATE POLICY "Content managers can manage the mail log" ON "public"."mail_log" TO "authenticated"
    USING (( SELECT "private"."can_manage_content"() AS "can_manage_content"))
    WITH CHECK (( SELECT "private"."can_manage_content"() AS "can_manage_content"));

DROP POLICY IF EXISTS "Content managers can manage tickets" ON "public"."tickets";
CREATE POLICY "Content managers can manage tickets" ON "public"."tickets" TO "authenticated"
    USING (( SELECT "private"."can_manage_content"() AS "can_manage_content"))
    WITH CHECK (( SELECT "private"."can_manage_content"() AS "can_manage_content"));

DROP POLICY IF EXISTS "Content managers can read the ticket log" ON "public"."ticket_status_log";
CREATE POLICY "Content managers can read the ticket log" ON "public"."ticket_status_log" FOR SELECT TO "authenticated"
    USING (( SELECT "private"."can_manage_content"() AS "can_manage_content"));

DROP POLICY IF EXISTS "Content managers can manage verifier accounts" ON "public"."verifier_accounts";
CREATE POLICY "Content managers can manage verifier accounts" ON "public"."verifier_accounts" TO "authenticated"
    USING (( SELECT "private"."can_manage_content"() AS "can_manage_content"))
    WITH CHECK (( SELECT "private"."can_manage_content"() AS "can_manage_content"));

GRANT SELECT, UPDATE ON TABLE "public"."mail_settings" TO "authenticated";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."mail_templates" TO "authenticated";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."mail_log" TO "authenticated";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."tickets" TO "authenticated";
GRANT SELECT ON TABLE "public"."ticket_status_log" TO "authenticated";

-- Verifier accounts: readable and editable column by column, so the password hash and the lockout
-- counters can only ever be written by the definer functions above. New accounts are created only
-- through create_verifier_account(), which hashes the password.
GRANT SELECT ("id", "username", "display_name", "form_ids", "is_active", "locked_until", "last_login_at", "created_by", "created_at", "updated_at")
    ON TABLE "public"."verifier_accounts" TO "authenticated";
GRANT UPDATE ("display_name", "form_ids", "is_active") ON TABLE "public"."verifier_accounts" TO "authenticated";
GRANT DELETE ON TABLE "public"."verifier_accounts" TO "authenticated";

-- The send-mail Edge Function runs with the service role, which on this project holds no table
-- privileges by default. It gets exactly what delivering mail needs.
GRANT SELECT ON TABLE "public"."forms" TO "service_role";
GRANT SELECT ON TABLE "public"."form_fields" TO "service_role";
GRANT SELECT ON TABLE "public"."form_pages" TO "service_role";
GRANT SELECT ON TABLE "public"."form_responses" TO "service_role";
GRANT SELECT ON TABLE "public"."tickets" TO "service_role";
GRANT SELECT ON TABLE "public"."mail_settings" TO "service_role";
GRANT SELECT ON TABLE "public"."mail_templates" TO "service_role";
GRANT SELECT, INSERT, UPDATE ON TABLE "public"."mail_log" TO "service_role";
-- mail_log.to_mailbox is computed by private.mailbox_key(), and computing it on insert needs the
-- schema as well as the function. The service role reaches nothing else in private through this:
-- the private tables revoke everything, and it is the server's own trusted key regardless.
GRANT USAGE ON SCHEMA "private" TO "service_role";

REVOKE TRUNCATE ON TABLE "public"."mail_settings" FROM "anon", "authenticated";
REVOKE TRUNCATE ON TABLE "public"."mail_templates" FROM "anon", "authenticated";
REVOKE TRUNCATE ON TABLE "public"."mail_log" FROM "anon", "authenticated";
REVOKE TRUNCATE ON TABLE "public"."tickets" FROM "anon", "authenticated";
REVOKE TRUNCATE ON TABLE "public"."ticket_status_log" FROM "anon", "authenticated";
REVOKE TRUNCATE ON TABLE "public"."verifier_accounts" FROM "anon", "authenticated";


-- =============================================================================================
-- Realtime: the portal's attendance view updates as the gates check people in
-- =============================================================================================

DO $$
BEGIN
    ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."tickets";
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

NOTIFY pgrst, 'reload schema';
