import type { FormField, FormFieldFormat, FormFieldRole, FormFieldType, FormPage } from '@/types';

/**
 * Which question on a form is the person's name, their email address and their photo.
 *
 * Tickets, the gate and confirmation emails all need those three things, and a form is only a
 * list of questions, so the builder lets an admin point at them. The database reads the markings
 * in private.response_answer_for_role() (20261201003000), and when a role has not been marked it
 * guesses. The guess is mirrored here rule for rule, so the builder can say which question will
 * actually be used, and the responses page can name a respondent the same way their ticket does,
 * rather than either of them finding out from a ticket with no name on it.
 */

export type PersonRole = Exclude<FormFieldRole, 'none'>;

export const PERSON_ROLES: PersonRole[] = ['name', 'email', 'photo'];

export const PERSON_ROLE_LABEL: Record<PersonRole, string> = {
  name: 'Name',
  email: 'Email',
  photo: 'Photo',
};

/**
 * Mirrors FORMATTABLE_TYPES in formsService. The builder keeps a field's format in state when its
 * type changes, but the writer stores 'none' for any type that cannot carry one, so a stale
 * "email" format on what is now a dropdown must not count here either.
 */
const FORMATTABLE_TYPES = new Set<FormFieldType>(['short-text', 'long-text', 'email', 'number']);

/** The formats that make a typed answer an email address: the same three the database accepts. */
const EMAIL_FORMATS = new Set<FormFieldFormat>(['email', 'gmail', 'university-email']);

const hasEmailFormat = (field: Pick<FormField, 'type' | 'format'>) =>
  FORMATTABLE_TYPES.has(field.type) && field.format !== undefined && EMAIL_FORMATS.has(field.format);

/**
 * The roles a question may carry. Narrow on purpose: a "name" read from a dropdown, or a "photo"
 * that is really a PDF, would end up printed on a ticket or shown to a guard who is comparing it
 * with the face in front of them.
 */
export function rolesFor(field: Pick<FormField, 'type' | 'format'>): PersonRole[] {
  switch (field.type) {
    case 'short-text':
      return hasEmailFormat(field) ? ['name', 'email'] : ['name'];
    case 'email':
      return ['email'];
    case 'image':
      return ['photo'];
    default:
      return [];
  }
}

/** The field's role, or 'none' once its type or format no longer allows it. */
export function fittingRole(field: Pick<FormField, 'type' | 'format' | 'role'>): FormFieldRole {
  const role = field.role ?? 'none';
  return role !== 'none' && rolesFor(field).includes(role) ? role : 'none';
}

/** Drops a role the field can no longer carry, e.g. after its type was changed. */
export function withFittingRole(field: FormField): FormField {
  const role = fittingRole(field);
  return (field.role ?? 'none') === role ? field : { ...field, role };
}

/**
 * One field per role, and only roles a field can carry.
 *
 * The database deliberately has no unique index here (moving the email role from one question to
 * another would trip it halfway through the builder's batch save) and simply takes the first
 * field in page and question order when two claim the same role. Keeping that same first field
 * means a form saved from here never changes which answer its tickets already read.
 */
export function normaliseRoles(pages: FormPage[]): FormPage[] {
  const taken = new Set<PersonRole>();
  return pages.map((page) => ({
    ...page,
    fields: page.fields.map((field) => {
      let role = fittingRole(field);
      if (role !== 'none') {
        if (taken.has(role)) role = 'none';
        else taken.add(role);
      }
      return (field.role ?? 'none') === role ? field : { ...field, role };
    }),
  }));
}

/**
 * Puts `role` on one field and takes it off whichever field held it before, which is returned so
 * the builder can say where the role came from. Choosing it is the admin's latest word, so the
 * new field wins rather than the old one.
 */
export function assignRole(
  pages: FormPage[],
  fieldId: string,
  role: FormFieldRole
): { pages: FormPage[]; previousHolder: FormField | null } {
  const previous =
    role === 'none'
      ? undefined
      : pages.flatMap((page) => page.fields).find((field) => field.id !== fieldId && field.role === role);

  const next = pages.map((page) => ({
    ...page,
    fields: page.fields.map((field) => {
      if (field.id === fieldId) return { ...field, role };
      if (previous && field.id === previous.id) return { ...field, role: 'none' as const };
      return field;
    }),
  }));

  return { pages: next, previousHolder: previous ?? null };
}

export interface RoleSource {
  field: FormField;
  /** False when no question is marked and this one is the database's guess. */
  marked: boolean;
}

export type RoleSources = Record<PersonRole, RoleSource | null>;

/** The database's guesses, in private.response_answer_for_role(), for a role nobody marked. */
const GUESSES: Record<PersonRole, (field: FormField) => boolean> = {
  email: (field) => field.type === 'email' || hasEmailFormat(field),
  photo: (field) => field.type === 'image',
  name: (field) => field.type === 'short-text' && /name/i.test(field.label),
};

/** Which question each role is read from: the marked one, else the guess, else nothing. */
export function resolveRoleSources(pages: FormPage[]): RoleSources {
  const fields = pages.flatMap((page) => page.fields);
  const pick = (role: PersonRole): RoleSource | null => {
    const marked = fields.find((field) => field.role === role);
    if (marked) return { field: marked, marked: true };
    const guessed = fields.find(GUESSES[role]);
    return guessed ? { field: guessed, marked: false } : null;
  };
  return { name: pick('name'), email: pick('email'), photo: pick('photo') };
}
