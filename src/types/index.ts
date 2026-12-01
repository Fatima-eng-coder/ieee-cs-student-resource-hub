// Shared domain types. These mirror the shape a future REST/GraphQL API would return,
// so swapping dummy JSON for real fetch calls should not require changing consumers.

export type VerificationStatus = 'verified' | 'unverified' | 'pending';

export interface Announcement {
  id: string;
  title: string;
  summary: string;
  body: string;
  date: string;
  category: 'general' | 'event' | 'academic' | 'navigation' | 'projects';
  /** Sorts this announcement to the top of the announcements page, and shows a "Pinned" badge. */
  pinned?: boolean;
  /**
   * Whether it plays in the scrolling ticker above the header. Independent of `pinned` — the
   * ticker used to infer itself from that flag, which meant pinning one announcement dropped
   * every other one out of the bar.
   *
   * Required, unlike `pinned`. `pinned?: boolean` is exactly what let the old ticker filter
   * typecheck, and a flag that silently reads as `undefined` here empties the bar site-wide
   * with no error to follow; a missing value should be a compile error instead.
   */
  showInTicker: boolean;
}

export interface Banner {
  id: string;
  title: string;
  subtitle?: string;
  image: string;
  ctaLabel: string;
  ctaLink: string;
  type: 'sponsor' | 'workshop' | 'announcement' | 'partner' | 'campaign';
  /**
   * How the carousel frames it. Every banner was implicitly landscape and a portrait poster was
   * cropped through the middle; this is how one says it is tall. Optional so a caller that has
   * not been updated still compiles, and absent reads as landscape — the old behaviour.
   */
  orientation?: 'landscape' | 'portrait';
}

export type EventCategory = 'workshop' | 'competition' | 'seminar' | 'session' | 'hackathon' | 'other';
export type EventTiming = 'upcoming' | 'previous' | 'featured';
export type EventImageLayout = 'poster' | 'banner';

export interface EventOutcome {
  attendees: number;
  highlights: string[];
  gallery?: string[];
}

export interface EventItem {
  id: string;
  title: string;
  description: string;
  longDescription: string;
  date: string;
  time: string;
  venue: string;
  category: EventCategory;
  timing: EventTiming;
  featured?: boolean;
  imageLayout?: EventImageLayout;
  registrationOpen: boolean;
  registrationUrl?: string;
  capacity: number;
  registered: number;
  image: string;
  organizers: string[];
  outcome?: EventOutcome;
  /** Optional custom registration form (built in the Forms module). */
  registrationFormId?: string;
  /** What it costs to attend, as written by the admin ("Rs 400"). Empty means free. */
  entryFee?: string;
}

export interface Paper {
  id: string;
  courseId: string;
  courseName: string;
  title: string;
  session: string;
  year: number;
  examType: 'Midterm' | 'Final' | 'Quiz' | 'Assignment';
  instructor: string;
  fileUrl: string;
  uploadedBy: string;
  uploadedDate: string;
  verification: VerificationStatus;
  tags: string[];
  downloads: number;
}

export interface Course {
  id: string;
  code: string;
  name: string;
  creditHours: number;
  /** Theory/lecture hours from the credit structure. */
  theoryHours?: number;
  /** Lab/contact hours from the credit structure. 0 means this is not lab-based. */
  labHours?: number;
  department: string;
  description: string;
  outcomes: string[];
  cdfUrl?: string;
  cdfPath?: string | null;
  labManualUrl?: string;
  labManualPath?: string | null;
  teacherIds: string[];
  /** Course codes this course requires beforehand. */
  prerequisites?: string[];
  usefulLinks: { label: string; url: string }[];
  tips: string[];
}

/** Degree programs offered — used to scope date sheets. */
export const PROGRAMS = [
  'Computer Science',
  'Software Engineering',
  'Artificial Intelligence',
  'Data Science',
  'Cyber Security',
] as const;
export type Program = (typeof PROGRAMS)[number];

export interface DateSheet {
  id: string;
  title: string;
  /** Degree program / major this sheet belongs to. */
  program: Program;
  semester: number;
  /** e.g. "Fall", "Spring". */
  term: string;
  year: number;
  /** Uploaded file (data URL / image / PDF). Empty when not uploaded. */
  fileUrl: string;
  uploadedDate: string;
}

export interface Teacher {
  id: string;
  name: string;
  designation: string;
  department: string;
  email: string;
  office: string;
  courses: string[];
  photo: string;
}

export interface RouteEntrance {
  id: string;
  name: string;
  description: string;
}

export interface DestinationType {
  id: string;
  label: string;
  icon: string;
}

export interface Destination {
  id: string;
  name: string;
  typeId: string;
  floor: string;
  description: string;
}

export interface RouteStep {
  order: number;
  instruction: string;
}

export interface RouteInfo {
  id: string;
  entranceId: string;
  destinationId: string;
  steps: RouteStep[];
  estimatedTimeMinutes: number;
}

export interface ProjectItem {
  id: string;
  title: string;
  tagline: string;
  problem: string;
  solution: string;
  features: string[];
  team: { name: string; role: string }[];
  supervisor: string;
  techStack: string[];
  screenshots: string[];
  demoUrl?: string;
  githubUrl?: string;
  learnings: string[];
  category: string;
  year: number;
  verification: VerificationStatus;
}

// --- Accounts & the Projects social module -------------------------------
// These mirror what a real auth/projects API will return. The service layer in
// src/services swaps its localStorage bodies for fetch() calls without any
// consumer changes.

export interface User {
  id: string;
  name: string;
  email: string;
  /** Optional avatar URL; when empty the UI renders initials. */
  avatar: string;
  createdAt: string;
}

export interface ProjectComment {
  id: string;
  authorId: string;
  authorName: string;
  authorAvatar: string;
  body: string;
  createdAt: string;
}

/**
 * A shared student project post (the "Projects" social module). Likes and
 * reposts track the account ids that performed them so they can be toggled per
 * user; base* fields carry seeded popularity so counts/sorting work before any
 * real accounts exist.
 */
export interface ProjectPost {
  id: string;
  title: string;
  tagline: string;
  description: string;
  /** One or more people who built it. */
  creators: string[];
  techStack: string[];
  /** Up to 3 image URLs / data URLs. */
  screenshots: string[];
  githubUrl?: string;
  demoUrl?: string;
  category?: string;
  /** Account that posted it (null for seeded content). */
  authorId: string | null;
  authorName: string;
  authorAvatar: string;
  createdAt: string;
  baseLikes: number;
  likedBy: string[];
  baseReposts: number;
  repostedBy: string[];
  comments: ProjectComment[];
}

// --- Forms module (Google-Forms-style builder + responses) ----------------

export type FormFieldType =
  | 'short-text'
  | 'long-text'
  | 'email'
  | 'number'
  | 'date'
  | 'dropdown'
  | 'radio'
  | 'checkbox'
  | 'file'
  | 'image';

/**
 * Re-exported from the module that owns the rules, so the type and its checks stay together.
 * Imported as well as re-exported because `export ... from` does not bind the name locally, and
 * FormField below needs to refer to it.
 */
import type { FormFieldFormat } from '@/utils/formFormats';

export type { FormFieldFormat };

export interface FormFieldOption {
  id: string;
  label: string;
}

/**
 * What a question's answer IS, beyond its text: the person's name, their email address, or their
 * photo. Tickets, the gate and confirmation emails read these; 'none' is every other question.
 */
export type FormFieldRole = 'none' | 'name' | 'email' | 'photo';

export interface FormField {
  id: string;
  type: FormFieldType;
  label: string;
  /** Stored as form_fields.help_text. Rendered ABOVE the input, under the question. */
  description?: string;
  /** Sample text shown INSIDE the empty input. Stored as form_fields.placeholder. */
  placeholder?: string;
  required: boolean;
  /**
   * Shape the answer has to take — a number, a Gmail address, a FA24-BCS-059 registration
   * number. See src/utils/formFormats.ts; re-checked server-side by a trigger, because anon
   * can insert responses. Absent means 'none'.
   */
  format?: FormFieldFormat;
  /** For dropdown / radio / checkbox. */
  options?: FormFieldOption[];
  /** Absent means 'none'. At most one field per role; the builder keeps it that way. */
  role?: FormFieldRole;
}

export interface FormPage {
  id: string;
  title?: string;
  description?: string;
  fields: FormField[];
}

/**
 * draft = built but never released; open = accepting responses; closed = kept
 * with its data but no longer accepting. The database enforces these three, so
 * the app mirrors them rather than carrying its own vocabulary.
 */
export type FormStatus = 'draft' | 'open' | 'closed';

export interface FormDef {
  id: string;
  title: string;
  description: string;
  pages: FormPage[];
  status: FormStatus;
  createdAt: string;
  updatedAt?: string;
  /** The seeded feedback form is pinned below admin-created forms. */
  isDefault?: boolean;
  /** Before this instant the form is built but not yet accepting responses. */
  opensAt?: string | null;
  /** After this instant the form stops accepting responses. */
  closesAt?: string | null;
  /** null means unlimited. */
  maxResponses?: number | null;
  /** Whether students may see how many seats are left. */
  showRemaining?: boolean;
  createdBy?: string | null;
  /** Email each person who submits, using confirmationTemplateId. */
  confirmationEmail?: boolean;
  confirmationTemplateId?: string | null;
  /** Issue a QR ticket for every registration. */
  issueTickets?: boolean;
  /** When an issued ticket reaches the person; read only while issueTickets is on. */
  ticketDelivery?: TicketDelivery;
  /** The template used when tickets are emailed from the portal. */
  ticketTemplateId?: string | null;
  /** A poster or cover shown at the top of the form, in the event-images bucket under forms/. */
  coverImageUrl?: string | null;
  /** Its storage path, so a replaced or removed cover can be deleted. */
  coverImagePath?: string | null;
}

/**
 * When a registration's ticket reaches the person:
 *   on_submit  on the thank-you screen and in the confirmation email, straight away;
 *   manual     only when someone on the team sends it from the Tickets page (a paid event, where
 *              each payment is checked first). The ticket itself is made at once either way.
 */
export type TicketDelivery = 'on_submit' | 'manual';

/** What the public form gets back after a successful submission. */
export interface FormSubmitResult {
  responseId: string;
  /** Set when the form hands its tickets over on submit. */
  ticketCode: string | null;
  /** A ticket was made but is kept back until the team sends it. */
  ticketLater: boolean;
  /** The confirmation email's state, or null when the form does not send one. */
  confirmation: 'queued' | 'skipped' | null;
}

/**
 * Seat availability for a form. The counts come back null when the form hides
 * them from students; isOpen is always trustworthy.
 */
export interface FormCapacity {
  maxResponses: number | null;
  responseCount: number | null;
  remaining: number | null;
  isOpen: boolean;
}

/** A single answer value: text, a choice, multiple choices, or a file marker. */
export type FormAnswer = string | string[];

export interface FormResponse {
  id: string;
  formId: string;
  /** Auth user id, absent for anonymous submissions. */
  submittedBy?: string;
  /** Stamped server-side from the session; never sent by the client. */
  studentEmail?: string | null;
  submittedAt: string;
  /** Keyed by field id. */
  answers: Record<string, FormAnswer>;
  /** Snapshot of field labels at submit time so responses read correctly even if the form is later edited. */
  fieldLabels: Record<string, string>;
}

/**
 * A seat on the society's org chart.
 *
 * Roles live in their own catalogue rather than as an enum on the member, because the
 * council reshuffles mid-term and the number of Joint Secretaries changes every year.
 * `tier` is depth in the tree and `rank` orders siblings within a tier, so adding or
 * renaming a role never means touching rendering code.
 *
 * Deliberately NOT linked to `profiles`: the Faculty Advisor and most Joint Secretaries
 * have no portal login, and promoting a new council must not silently grant or revoke
 * anyone's admin access.
 */
export interface HierarchyRole {
  slug: string;
  title: string;
  tier: number;
  rank: number;
  /** True where several people hold the same title (Joint Secretary). */
  multiple: boolean;
}

/** The platforms a member's link can be tagged with, so a surface can pick an icon. */
export const MEMBER_LINK_TYPES = [
  'portfolio',
  'github',
  'linkedin',
  'instagram',
  'facebook',
  'x',
  'youtube',
  'email',
  'other',
] as const;

export type MemberLinkType = (typeof MEMBER_LINK_TYPES)[number];

export type MemberGender = 'male' | 'female' | 'unknown';

export interface MemberLink {
  type: MemberLinkType;
  /** Empty means "use the platform's own name". */
  label: string;
  url: string;
}

export interface HierarchyMember {
  id: string;
  name: string;
  /** Catalogue slug. Falls back to free text for roles created ad hoc. */
  roleSlug: string;
  /** Order among people sharing a role; ignored unless the role allows several. */
  seat?: number;
  photo: string;
  /** Chooses the placeholder portrait when `photo` is empty. Never inferred from the name. */
  gender: MemberGender;
  /** Several typed links per person. Supersedes `email` and `linkedin` below. */
  links: MemberLink[];
  /**
   * Kept because they are a published shape and rows may still carry values; every surface
   * reads `links`, into which the migration folded whatever these held.
   *
   * @deprecated Use `links`.
   */
  email?: string;
  linkedin?: string;
}

export interface HierarchyTerm {
  /** Session code, e.g. "FA26". Unique. */
  term: string;
  /** Exactly one term is current; promoting a new one demotes the previous. */
  isCurrent: boolean;
  /** Human label for the archive selector, e.g. "Fall 2026". */
  label: string;
  members: HierarchyMember[];
}

export interface TimelineEvent {
  id: string;
  date: string;
  /** How much of `date` is known — see @/utils/milestoneDate. */
  precision: 'year' | 'month' | 'day';
  title: string;
  description: string;
}

export interface NavLinkItem {
  id: string;
  label: string;
  to: string;
  /** Whether it currently shows in the public navbar. */
  enabled: boolean;
}

export type FooterColumn = 'Explore' | 'Society' | 'Support';

export interface FooterLinkItem {
  id: string;
  label: string;
  to: string;
  /** Which footer column it lives under. */
  column: FooterColumn;
  /** Whether it currently shows in the footer. */
  enabled: boolean;
}

export interface QuickLink {
  id: string;
  label: string;
  url: string;
  category:
    | 'University Portals'
    | 'Academic Resources'
    | 'Society Links'
    | 'Forms'
    | 'Event Links'
    | 'Past Paper Links'
    | 'Student Help';
  icon?: string;
}

export interface FAQ {
  id: string;
  question: string;
  answer: string;
  category:
    | 'IEEE CS'
    | 'Past Papers'
    | 'Courses'
    | 'Events'
    | 'Navigation'
    | 'Projects Expo'
    | 'Contributions'
    | 'Technical Issues';
}

export interface GalleryImage {
  id: string;
  url: string;
  caption: string;
  /** The tile shape the album page gives it. Null for photos stored before shapes were recorded. */
  orientation: 'landscape' | 'portrait' | null;
}

export interface GalleryAlbum {
  id: string;
  title: string;
  date: string;
  coverImage: string;
  description: string;
  images: GalleryImage[];
}

export type SubmissionType =
  | 'paper'
  | 'course-correction'
  | 'project'
  | 'navigation-report'
  | 'event-photos'
  | 'feedback'
  | 'sponsorship'
  | 'teacher-suggestion'
  | 'event-image'
  | 'paper-request'
  | 'course-resource'
  | 'event-registration'
  | 'contact';

export interface Submission {
  id: string;
  type: SubmissionType;
  submittedBy: string;
  submittedAt: string;
  status: 'pending' | 'approved' | 'rejected';
  data: Record<string, string>;
}

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: 'super-admin' | 'editor' | 'moderator';
  lastActive: string;
}

export interface SearchResult {
  id: string;
  title: string;
  type: string;
  description: string;
  tags: string[];
  link: string;
}

// --- Credits page ---------------------------------------------------------
//
// Split across two sources on purpose. Who is credited, and for what, is authored in
// src/data/developers.ts -- that is the record, and an admin screen able to rewrite it is a way
// to lose or misattribute somebody's work. What goes stale is editable: see CreditProfile.

/** The three sections of the credits page, in the order they are shown. */
export type CreditSection = 'founder' | 'developers' | 'brainstormers';

/** One thing a developer is credited with. */
export interface CreditWork {
  title: string;
  /** Optional expansion, shown under the title. */
  detail?: string;
}

/** A person as the roster names them. Authored in code; never edited from the admin. */
export interface CreditPerson {
  /** Kebab-case, and the key into public.developer_profiles. Never rename one. */
  id: string;
  name: string;
}

/**
 * The editable half of a person, stored in public.developer_profiles.
 *
 * Every field is optional in practice: a person with no row yet still appears on the page, with
 * the placeholder portrait and no links, because a missing profile must never remove somebody
 * from their own credits.
 */
export interface CreditProfile {
  designation: string;
  photoUrl: string;
  photoPath: string | null;
  gender: MemberGender;
  links: MemberLink[];
}

/** What every card on the page renders from. */
export type CreditedPerson = CreditPerson & CreditProfile;


export type ProfileRole =
  | 'student'
  | 'webmaster'
  | 'vice_chairperson'
  | 'chairperson'
  | 'general_secretary'
  | 'joint_secretary'
  | 'graphic_designer'
  | 'operations_manager'
  | 'treasurer';

export interface Profile {
  id: string;
  name: string;
  email: string;
  role: ProfileRole;
  createdAt: string;
}

export const SOCIETY_ROLES = [
  'webmaster',
  'vice_chairperson',
  'chairperson',
  'general_secretary',
  'joint_secretary',
  'graphic_designer',
  'operations_manager',
  'treasurer',
] as const satisfies readonly ProfileRole[];

export const CONTENT_MANAGER_ROLES = [
  'webmaster',
  'vice_chairperson',
  'chairperson',
  'general_secretary',
  'operations_manager',
  'treasurer',
] as const satisfies readonly ProfileRole[];

/** For sentences such as "only the web master, chairperson, ... can change this". */
export const CONTENT_MANAGER_ROLE_NAMES =
  'the web master, chairperson, vice chairperson, general secretary, operations manager or treasurer';

// --- Tickets, the gate, and site mail ---------------------------------------

export type TicketStatus = 'pending' | 'present' | 'absent' | 'cancelled';

export interface Ticket {
  id: string;
  formId: string;
  /** Null for a ticket added by hand. */
  responseId: string | null;
  /** Twelve characters, stored without separators; show it with formatTicketCode(). */
  code: string;
  attendeeName: string;
  attendeeEmail: string;
  photoUrl: string | null;
  status: TicketStatus;
  statusChangedAt: string | null;
  statusChangedByUser: string | null;
  statusChangedByVerifier: string | null;
  note: string;
  createdAt: string;
}

export interface TicketStatusChange {
  id: number;
  ticketId: string;
  fromStatus: TicketStatus;
  toStatus: TicketStatus;
  byUser: string | null;
  byVerifier: string | null;
  changedAt: string;
}

export interface TicketCounts {
  total: number;
  present: number;
  absent: number;
  pending: number;
  cancelled: number;
}

export interface VerifierAccount {
  id: string;
  username: string;
  displayName: string;
  /** Null means every form that issues tickets. */
  formIds: string[] | null;
  isActive: boolean;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  createdAt: string;
}

/** A form the gate can work, as the verifier sees it. */
export interface GateForm {
  id: string;
  title: string;
}

/** A ticket as the gate sees it: no email, but the photo for a face check. */
export interface GateTicket {
  id: string;
  code: string;
  formId: string;
  formTitle: string;
  attendeeName: string;
  photoUrl: string | null;
  status: TicketStatus;
  statusChangedAt: string | null;
  statusChangedBy: string | null;
}

export type GateCheckInResult =
  | { result: 'admitted' | 'already_present' | 'cancelled' | 'wrong_event'; ticket: GateTicket }
  | { result: 'not_found' }
  | { result: 'not_allowed'; formTitle: string };

export interface GateSession {
  token: string;
  expiresAt: string;
  verifier: { id: string; username: string; displayName: string };
  forms: GateForm[];
}

export interface PublicTicket {
  code: string;
  attendeeName: string;
  status: TicketStatus;
  statusChangedAt: string | null;
  formTitle: string;
}

export type MailTemplateKind = 'confirmation' | 'ticket' | 'general';

export interface MailTemplate {
  id: string;
  name: string;
  kind: MailTemplateKind;
  subject: string;
  body: string;
  updatedAt: string;
}

export interface MailSettings {
  senderName: string;
  replyTo: string;
  logoUrl: string;
  accentColor: string;
  footerText: string;
  updatedAt: string;
}

export type MailLogStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'copied' | 'skipped';

export interface MailLogEntry {
  id: string;
  kind: 'confirmation' | 'ticket' | 'general' | 'test';
  status: MailLogStatus;
  formId: string | null;
  responseId: string | null;
  ticketId: string | null;
  templateId: string | null;
  toEmail: string;
  toName: string;
  subject: string;
  error: string | null;
  createdAt: string;
  sentAt: string | null;
}

/** Whether the send-mail Edge Function is deployed and has a provider key. */
export interface MailConnection {
  reachable: boolean;
  configured: boolean;
  provider: 'brevo' | 'resend' | null;
  from: string | null;
}
