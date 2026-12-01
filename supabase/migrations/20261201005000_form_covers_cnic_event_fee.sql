-- Three small additions for paid event registrations.
--
-- 1. A poster or cover image on a form. Until now a form could only be text, so the poster for an
--    event lived on the event page and the form the poster's QR code opened showed none of it.
--    The picture goes in the event-images bucket under forms/, which content managers can already
--    write and everyone can already read (the bucket's own policies); only its address and storage
--    path are kept here, the same pair events keep in cover_image_url / cover_image_path.
--
-- 2. A CNIC answer format. Registrations for events held off campus ask for it, and without a
--    format the question took anything. Thirteen digits, dashes optional; the browser stores it as
--    12345-1234567-1. Mirrors FORMAT_SPECS.cnic and POSTGRES_PATTERN.cnic in
--    src/utils/formFormats.ts, like every other format.
--
-- 3. An entry fee on an event. The event page said "Free · open to all students" for every event
--    because nothing told it otherwise -- including events people pay to attend. Empty still
--    means free.
--
-- All three are additive: a build from before this migration reads and writes exactly what it
-- did, so the migration can go first and the new build after it.

-- ---------------------------------------------------------------------------------------
-- 1. Form cover image
-- ---------------------------------------------------------------------------------------

ALTER TABLE "public"."forms"
    ADD COLUMN IF NOT EXISTS "cover_image_url" "text",
    ADD COLUMN IF NOT EXISTS "cover_image_path" "text";

-- An image address and nothing else: https only, no whitespace. The page renders it as an <img>
-- and a link, so a javascript: or data: value must never get as far as the table.
DO $$
BEGIN
    ALTER TABLE "public"."forms"
        ADD CONSTRAINT "forms_cover_image_url_check" CHECK (
            "cover_image_url" IS NULL OR "cover_image_url" ~ '^https://[^[:space:]]+$'
        );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    ALTER TABLE "public"."forms"
        ADD CONSTRAINT "forms_cover_image_path_check" CHECK (
            "cover_image_path" IS NULL OR char_length("cover_image_path") BETWEEN 1 AND 512
        );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

COMMENT ON COLUMN "public"."forms"."cover_image_url" IS
    'Public address of the poster or cover shown at the top of the form. Uploaded to the '
    'event-images bucket under forms/.';
COMMENT ON COLUMN "public"."forms"."cover_image_path" IS
    'Storage path of cover_image_url inside the event-images bucket, so a replaced or removed '
    'cover can be deleted.';

-- No new grants or policies: forms has table-level grants (anon SELECT, authenticated
-- SELECT/INSERT/UPDATE/DELETE), so the new columns inherit them, and the existing row policies
-- already decide who may read (an open form) and who may write (a content manager).

-- ---------------------------------------------------------------------------------------
-- 2. CNIC format
-- ---------------------------------------------------------------------------------------

ALTER TABLE "public"."form_fields" DROP CONSTRAINT IF EXISTS "form_fields_format_check";
ALTER TABLE "public"."form_fields"
    ADD CONSTRAINT "form_fields_format_check" CHECK ("format" = ANY (ARRAY[
        'none'::"text",
        'integer'::"text",
        'decimal'::"text",
        'email'::"text",
        'gmail'::"text",
        'university-email'::"text",
        'registration-number'::"text",
        'phone-pk'::"text",
        'url'::"text",
        'cnic'::"text"
    ]));

-- Identical to 20260907002000 apart from the cnic line. The browser sends the canonical
-- 12345-1234567-1; the dashes are optional here so a scripted POST of the bare digits is also a
-- real CNIC rather than a refusal.
CREATE OR REPLACE FUNCTION "private"."format_pattern"("p_format" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    AS $$
  select case p_format
    when 'integer'             then '^-?[0-9]+$'
    when 'decimal'             then '^-?[0-9]+(\.[0-9]+)?$'
    when 'email'               then '^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$'
    when 'gmail'               then '^[a-zA-Z0-9._%+-]+@[gG][mM][aA][iI][lL]\.[cC][oO][mM]$'
    when 'university-email'    then '^[a-zA-Z]{2}[0-9]{2}-[a-zA-Z]{3,4}-[0-9]{3,4}@isbstudent\.comsats\.edu\.pk$'
    when 'registration-number' then '^[a-zA-Z]{2}[0-9]{2}-[a-zA-Z]{3,4}-[0-9]{3,4}$'
    when 'phone-pk'            then '^(\+92|0092|92|0)?3[0-9]{9}$'
    when 'url'                 then '^https?://[^[:space:]]+$'
    when 'cnic'                then '^[0-9]{5}-?[0-9]{7}-?[0-9]$'
    else null
  end;
$$;

ALTER FUNCTION "private"."format_pattern"("text") OWNER TO "postgres";

-- ---------------------------------------------------------------------------------------
-- 3. Event entry fee
-- ---------------------------------------------------------------------------------------

ALTER TABLE "public"."events"
    ADD COLUMN IF NOT EXISTS "entry_fee" "text";

DO $$
BEGIN
    ALTER TABLE "public"."events"
        ADD CONSTRAINT "events_entry_fee_check" CHECK (
            "entry_fee" IS NULL OR char_length(btrim("entry_fee")) BETWEEN 1 AND 40
        );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

COMMENT ON COLUMN "public"."events"."entry_fee" IS
    'What it costs to attend, as shown on the event page (e.g. "Rs 400"). NULL means free.';
