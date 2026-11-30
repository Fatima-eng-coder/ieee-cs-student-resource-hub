-- Registration uploads (candidate photos, CNIC scans, transcripts) get a bucket of their own.
--
-- They have lived under event-images/form-uploads/, and event-images carries two bucket-wide
-- SELECT policies for anon. Reading a public object never needs a policy -- the public URL
-- bypasses RLS -- but LISTING does, so anyone holding the site's publishable key could enumerate
-- form-uploads/<formId>/ and download every applicant's photo and documents. For a registration
-- form that asks people for their face, that is the wrong default.
--
-- The new bucket is still public, because the URL itself is what the portal, the ticket page and
-- the gate verifier display: the verifier is not a Supabase login and cannot mint signed URLs.
-- What changes is that nobody but a content manager can list it, and every file name carries a
-- random component, so a URL is effectively a capability -- the same model as a shared photo link.
--
-- Uploads are only accepted into the folder of a form that is open right now, checked against
-- the forms table rather than trusted from the path.

set local statement_timeout = '60s';

INSERT INTO "storage"."buckets" ("id", "name", "public", "file_size_limit", "allowed_mime_types")
VALUES (
    'form-uploads',
    'form-uploads',
    true,
    -- The client downscales photos before uploading, so this is room for a PDF, not for a raw
    -- 12-megapixel phone photo.
    10485760,
    ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
)
ON CONFLICT ("id") DO UPDATE
    SET "public" = EXCLUDED."public",
        "file_size_limit" = EXCLUDED."file_size_limit",
        "allowed_mime_types" = EXCLUDED."allowed_mime_types";


-- Anyone filling in an open form may upload into that form's folder, and nowhere else. The
-- subquery runs under the caller's own row security, which lets anon see open forms and only
-- open forms, so a closed or draft form's folder is refused without a special case.
DROP POLICY IF EXISTS "Applicants can upload to open forms" ON "storage"."objects";
CREATE POLICY "Applicants can upload to open forms" ON "storage"."objects"
    FOR INSERT TO "anon", "authenticated"
    WITH CHECK (
        "bucket_id" = 'form-uploads'
        AND array_length("storage"."foldername"("name"), 1) = 1
        AND EXISTS (
            SELECT 1
            FROM "public"."forms" "f"
            WHERE "f"."id"::"text" = ("storage"."foldername"("name"))[1]
              AND "f"."status" = 'open'
              AND ("f"."opens_at" IS NULL OR "f"."opens_at" <= now())
              AND ("f"."closes_at" IS NULL OR "f"."closes_at" > now())
        )
    );

-- Content managers can list and remove applicant files (the uploader never can: a submitted
-- file is part of the record). Remove needs SELECT as well, because the Storage API deletes
-- with RETURNING.
DROP POLICY IF EXISTS "Content managers can read form uploads" ON "storage"."objects";
CREATE POLICY "Content managers can read form uploads" ON "storage"."objects"
    FOR SELECT TO "authenticated"
    USING ("bucket_id" = 'form-uploads' AND ( SELECT "private"."can_manage_content"() AS "can_manage_content"));

DROP POLICY IF EXISTS "Content managers can delete form uploads" ON "storage"."objects";
CREATE POLICY "Content managers can delete form uploads" ON "storage"."objects"
    FOR DELETE TO "authenticated"
    USING ("bucket_id" = 'form-uploads' AND ( SELECT "private"."can_manage_content"() AS "can_manage_content"));


-- Close the listing hole on the files already uploaded under event-images/form-uploads/.
--
-- The two public SELECT policies on event-images (one from the dashboard, one from a migration,
-- identical) are replaced by one that excludes that folder. Every image on the site keeps
-- loading -- public URLs do not consult these policies at all -- only enumeration of the folder
-- stops. Content managers keep full read access to the bucket so the portal's delete calls,
-- which read before they remove, still work.
DROP POLICY IF EXISTS "Anyone can view event images" ON "storage"."objects";
DROP POLICY IF EXISTS "Public can read event images" ON "storage"."objects";

CREATE POLICY "Public can read event images" ON "storage"."objects"
    FOR SELECT TO "anon", "authenticated"
    USING (
        "bucket_id" = 'event-images'
        AND ("storage"."foldername"("name"))[1] IS DISTINCT FROM 'form-uploads'
    );

DROP POLICY IF EXISTS "Content managers can read event images" ON "storage"."objects";
CREATE POLICY "Content managers can read event images" ON "storage"."objects"
    FOR SELECT TO "authenticated"
    USING ("bucket_id" = 'event-images' AND ( SELECT "private"."can_manage_content"() AS "can_manage_content"));

-- Ticket QR images for email. Gmail does not render base64 images and the cheapest providers do
-- not support inline attachments, so an emailed ticket shows its QR as a hosted PNG. The
-- send-mail Edge Function writes <code>.png here with the service role; nobody else can write,
-- and with no SELECT policy nobody can list the folder -- the 60-bit code in the file name is
-- the only way to a file.
INSERT INTO "storage"."buckets" ("id", "name", "public", "file_size_limit", "allowed_mime_types")
VALUES ('ticket-qr', 'ticket-qr', true, 524288, ARRAY['image/png'])
ON CONFLICT ("id") DO UPDATE
    SET "public" = EXCLUDED."public",
        "file_size_limit" = EXCLUDED."file_size_limit",
        "allowed_mime_types" = EXCLUDED."allowed_mime_types";

-- The old upload path (event-images/form-uploads/) stays open for now: the site that is live
-- while this migration lands still sends files there. It is removed once the new client, which
-- uploads to the form-uploads bucket, has been deployed.
