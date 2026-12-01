-- Closes the old upload path for form attachments.
--
-- Until the site that uploads registration files to the form-uploads bucket was deployed, the
-- live site still sent them to event-images/form-uploads/, so 20261201002000 left this policy in
-- place. It lets anyone -- signed in or not -- put any file of any kind into that folder, with no
-- check that a form is open or even exists, which makes the society's storage a free file host.
-- Nothing uploads there any more.
--
-- Files already in the folder stay where they are and keep loading: old registrations point at
-- them, and private.is_form_upload_url() still accepts their addresses.

DROP POLICY IF EXISTS "Public can upload form attachments" ON "storage"."objects";
