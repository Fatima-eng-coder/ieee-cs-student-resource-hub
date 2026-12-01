import type { FormField, FormFieldRole } from '@/types';
import { PERSON_ROLE_LABEL, fittingRole, rolesFor } from '@/components/admin/forms/personRoles';

/**
 * "This answer is the person's: — / Name / Email / Photo", on one question card.
 *
 * Only offered on the types a role can be read from (see rolesFor), and only with the roles that
 * type can carry, so the picker never lists a choice the builder would drop on save.
 */
export default function FieldRoleSelect({
  field,
  onChange,
}: {
  field: FormField;
  onChange: (role: FormFieldRole) => void;
}) {
  const roles = rolesFor(field);
  if (roles.length === 0) return null;

  const selectId = `field-role-${field.id}`;

  return (
    <div className="flex items-center gap-2">
      <label htmlFor={selectId} className="whitespace-nowrap text-xs font-medium text-slate-600">
        This answer is the person&rsquo;s
      </label>
      <select
        id={selectId}
        value={fittingRole(field)}
        onChange={(event) => onChange(event.target.value as FormFieldRole)}
        className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-medium text-slate-700 outline-none transition focus:border-ieee-orange focus-visible:ring-2 focus-visible:ring-ieee-orange/20"
      >
        <option value="none" aria-label="Nothing in particular">
          —
        </option>
        {roles.map((role) => (
          <option key={role} value={role}>
            {PERSON_ROLE_LABEL[role]}
          </option>
        ))}
      </select>
    </div>
  );
}
