-- The operations manager and the treasurer get exactly the web master's privileges.
--
-- Until now four roles could manage the site -- web master, chairperson, vice chairperson and
-- general secretary -- and the operations manager and treasurer could open the portal but not
-- change anything in it. The committee wants those two working on the site as well.
--
-- private.can_manage_content() is the one gate nearly every policy, storage rule and definer
-- function on this database checks, so widening it is what grants the access. The role list it
-- checks now lives in a single helper, private.is_content_manager_role(), because the same list
-- was also copied by hand into delete_student_account() and into a duplicate faculty policy,
-- and a list kept in three places is a list that drifts.
--
-- Not changed: assign_portal_role() stays chairperson-only (the web master cannot assign roles
-- either), the profiles role CHECK already allows both values, and is_society_member() already
-- includes them.

set local statement_timeout = '60s';

CREATE OR REPLACE FUNCTION "private"."is_content_manager_role"("p_role" "text") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO 'public'
    AS $$
  select coalesce(p_role in (
    'webmaster',
    'chairperson',
    'vice_chairperson',
    'general_secretary',
    'operations_manager',
    'treasurer'
  ), false);
$$;

ALTER FUNCTION "private"."is_content_manager_role"("p_role" "text") OWNER TO "postgres";

COMMENT ON FUNCTION "private"."is_content_manager_role"("p_role" "text") IS
  'The roles that manage site content. The single list behind can_manage_content() and the content-manager protection in delete_student_account().';

REVOKE ALL ON FUNCTION "private"."is_content_manager_role"("p_role" "text") FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "private"."is_content_manager_role"("p_role" "text") TO "authenticated";


-- Same signature, same definer and search_path as the baseline, so every policy that calls it
-- picks up the wider list without being touched, and the existing grant is kept.
CREATE OR REPLACE FUNCTION "private"."can_manage_content"() RETURNS boolean
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  select exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and private.is_content_manager_role(role)
  );
$$;


-- A second, older faculty policy carried the four roles inline. It was already redundant with
-- "Content managers can manage faculty" (same commands, via can_manage_content()), and as a
-- permissive policy it could only ever widen access -- but leaving a stale copy of the role list
-- behind is how the next change to it gets missed.
DROP POLICY IF EXISTS "Content managers manage faculty" ON "public"."faculty";


-- Identical to the live definition (20260901001500) except for the protected-role check, which
-- now asks the shared helper: an operations manager or treasurer can manage content, so another
-- officer must not be able to delete their account outright either.
CREATE OR REPLACE FUNCTION "public"."delete_student_account"("p_user_id" "uuid")
RETURNS "jsonb"
LANGUAGE "plpgsql"
SECURITY DEFINER
SET "search_path" TO 'public'
AS $$
declare
  v_caller  uuid := (select auth.uid());
  v_role    text;
  v_email   text;
  v_name    text;
  v_kept    integer := 0;
  v_touched integer;
begin
  if not private.can_manage_content() then
    raise exception 'Only content managers can delete an account'
      using errcode = '42501';
  end if;

  -- An admin who deletes themselves is locked out of the portal with no way back in, and the
  -- action is irreversible, so it is refused rather than confirmed.
  if p_user_id = v_caller then
    raise exception 'You cannot delete your own account'
      using errcode = '42501';
  end if;

  select p.role, lower(p.email), p.name
    into v_role, v_email, v_name
    from public.profiles p
   where p.id = p_user_id;

  if not found then
    raise exception 'No account with that id'
      using errcode = 'P0002';
  end if;

  -- Deleting a fellow content manager would let any one officer remove the others. Removing
  -- someone from the committee is a role change, and it is a different, reversible decision;
  -- demote first, then delete if that is really what is wanted.
  if private.is_content_manager_role(v_role) then
    raise exception 'That account can manage content. Change its role first if it really should be deleted.'
      using errcode = '42501';
  end if;

  -- Detach, in dependency order, every reference that would otherwise abort the delete. Each
  -- row stays exactly where it is; only the pointer to a login that is about to stop existing
  -- is cleared.
  update public.announcements               set created_by   = null where created_by   = p_user_id;
  update public.events                      set created_by   = null where created_by   = p_user_id;
  update public.courses                     set created_by   = null where created_by   = p_user_id;
  update public.gallery_albums              set created_by   = null where created_by   = p_user_id;
  update public.gallery_photos              set created_by   = null where created_by   = p_user_id;
  update public.faqs                        set created_by   = null where created_by   = p_user_id;
  update public.quick_links                 set created_by   = null where created_by   = p_user_id;
  update public.paper_requests              set reviewed_by  = null where reviewed_by  = p_user_id;
  update public.course_resource_submissions set reviewed_by  = null where reviewed_by  = p_user_id;

  -- The four that carry student_email, counted because they are the ones a re-link can bring
  -- back and therefore the number worth showing the admin before they confirm.
  update public.course_materials            set created_by   = null where created_by   = p_user_id;
  get diagnostics v_touched = row_count; v_kept := v_kept + v_touched;

  update public.paper_requests              set submitted_by = null where submitted_by = p_user_id;
  get diagnostics v_touched = row_count; v_kept := v_kept + v_touched;

  update public.course_resource_submissions set submitted_by = null where submitted_by = p_user_id;
  get diagnostics v_touched = row_count; v_kept := v_kept + v_touched;

  update public.event_image_submissions     set submitted_by = null where submitted_by = p_user_id;
  get diagnostics v_touched = row_count; v_kept := v_kept + v_touched;

  -- faculty_suggestions and form_responses detach themselves via ON DELETE SET NULL, but they
  -- are counted here so the total the admin sees matches what a re-link will actually adopt.
  select v_kept
       + (select count(*) from public.faculty_suggestions where submitted_by = p_user_id)
       + (select count(*) from public.form_responses      where submitted_by = p_user_id)
    into v_kept;

  -- profiles cascades from here (profiles_id_fkey ON DELETE CASCADE), and the auth schema's
  -- own children -- identities, sessions, refresh tokens, mfa factors -- cascade with it.
  delete from auth.users where id = p_user_id;

  return jsonb_build_object(
    'deleted_id',            p_user_id,
    'name',                  v_name,
    'email',                 v_email,
    'contributions_kept',    v_kept
  );
end;
$$;

ALTER FUNCTION "public"."delete_student_account"("p_user_id" "uuid") OWNER TO "postgres";

REVOKE ALL ON FUNCTION "public"."delete_student_account"("p_user_id" "uuid") FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."delete_student_account"("p_user_id" "uuid") FROM "anon";
GRANT EXECUTE ON FUNCTION "public"."delete_student_account"("p_user_id" "uuid") TO "authenticated";
