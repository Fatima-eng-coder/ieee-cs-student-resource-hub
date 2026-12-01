import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { Link, useParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowLeft, ArrowRight, Loader2, Check, AlertCircle, Ticket, CircleCheck, Mail } from 'lucide-react';
import type { FormCapacity, FormDef, FormAnswer, FormField, FormSubmitResult } from '@/types';
import { formsService } from '@/services/formsService';
import { checkFormat, normaliseAnswer } from '@/utils/formFormats';
import { useAuth } from '@/context/AuthContext';
import PageHero from '@/components/layout/PageHero';
import PageSection from '@/components/layout/PageSection';
import EmptyState from '@/components/ui/EmptyState';
import SuccessState from '@/components/ui/SuccessState';
import FormFieldInput from '@/components/forms/FormFieldInput';
import RichText from '@/components/ui/RichText';
import { formatTicketCode } from '@/config/site';
import { resolveRoleSources, type RoleSource } from '@/components/admin/forms/personRoles';

function isEmpty(v: FormAnswer | undefined) {
  if (v == null) return true;
  if (Array.isArray(v)) return v.length === 0;
  return v.trim() === '';
}

/** One answer as a line of text, the way the database reads it for a ticket. */
function answerFrom(source: RoleSource | null, answers: Record<string, FormAnswer>): string {
  const value = source ? answers[source.field.id] : undefined;
  return (Array.isArray(value) ? value.join(', ') : (value ?? '')).trim();
}

/** private.clean_person_name(): letters, spaces, apostrophes and hyphens, at most 80 characters. */
const cleanPersonName = (value: string) =>
  value
    .replace(/[^\p{L}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);

/** private.clean_email(): a plausible address, lower-cased, or nothing. */
const cleanEmail = (value: string) => {
  const email = value.trim().toLowerCase();
  return /^[^@\s,;<>"]+@[^@\s,;<>"]+\.[a-z]{2,}$/.test(email) ? email : '';
};

/** The question types a <label for> can name: one native control each. */
const LABELLABLE_TYPES: FormField['type'][] = ['short-text', 'long-text', 'email', 'number', 'date', 'dropdown'];

interface TicketProps {
  code: string;
  eventTitle: string;
  attendeeName?: string | null;
}

/**
 * Shown in place of the ticket when its code could not be downloaded -- the registration went
 * through on a signal that then dropped. The ticket itself is safely stored; the code and its link
 * are all the person needs to reach it again, and neither needs the QR library.
 */
function TicketFallback({ code }: TicketProps) {
  return (
    <div className="mt-6 w-full rounded-2xl border border-black/5 bg-white p-5 text-center">
      <p className="text-sm text-slate-600">
        Your ticket is saved, but it could not be shown here. Your ticket code is:
      </p>
      <p className="mt-2 select-all font-mono text-xl font-semibold tracking-[0.14em] text-slate-900">
        {formatTicketCode(code)}
      </p>
      {/* A full page load: this fallback is shown because a script chunk failed to load, usually a
          new deploy, and a client-side route change would ask for another chunk of the old build. */}
      <Link
        reloadDocument
        to={`/t/${code}`}
        className="mt-4 inline-flex items-center justify-center gap-2 rounded-xl bg-ieee-orange px-5 py-3 text-sm font-semibold text-white transition hover:bg-ieee-orange-dark focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange focus-visible:ring-offset-2"
      >
        Open my ticket <ArrowRight className="h-4 w-4" aria-hidden="true" />
      </Link>
    </div>
  );
}

/**
 * The ticket block of the success screen, on its own chunk (see RegistrationTicket). A failed
 * download resolves to the fallback rather than rejecting: a rejected lazy import is thrown to the
 * router, which would replace "you're registered" with an application error.
 */
const loadRegistrationTicket = () =>
  import('@/components/tickets/RegistrationTicket').catch(() => ({ default: TicketFallback }));
const RegistrationTicket = lazy<ComponentType<TicketProps>>(loadRegistrationTicket);

/** What the success screen needs once a response is in. */
interface Submitted {
  ticketCode: string | null;
  /** A ticket was made, but the team sends it later (a paid event, checked first). */
  ticketLater: boolean;
  confirmation: FormSubmitResult['confirmation'];
  attendeeName: string;
  /** Where the confirmation is going, as far as this page can tell; '' when it cannot. */
  email: string;
}

const formatWhen = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * The opening and closing instants are the only things on this page that move without the
 * reader touching anything, so a form that opens in two minutes has to start rendering
 * itself. Half a minute is finer than any deadline an admin can type, and the interval only
 * runs while there is a boundary left to cross.
 */
function useNow(watching: boolean): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!watching) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [watching]);

  return now;
}

export default function FormFillPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const [form, setForm] = useState<FormDef | null>(null);
  const [capacity, setCapacity] = useState<FormCapacity | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Whether the seat read has come back at all — success or failure. Deciding before it has
  // would show a fillable form to someone who cannot submit, then yank it a moment later.
  const [seatsRead, setSeatsRead] = useState(false);
  const [page, setPage] = useState(0);
  /** The poster's width / height once it has loaded; until then its box is held at 3:4. */
  const [coverShape, setCoverShape] = useState<number | null>(null);
  const [answers, setAnswers] = useState<Record<string, FormAnswer>>({});
  /**
   * fieldId -> the sentence to show under that field.
   *
   * Was a Set of ids, which could only ever mean "this one is wrong" and so only ever rendered
   * the one fixed string "This field is required." A format rule has something specific to say
   * -- "Use the registration number format, like FA24-BCS-059" -- and a student who cannot see
   * WHY their answer was refused will retype the same thing.
   */
  const [errors, setErrors] = useState<Map<string, string>>(new Map());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [seatsUnknown, setSeatsUnknown] = useState(false);
  const [submitted, setSubmitted] = useState<Submitted | null>(null);
  const done = submitted !== null;
  /**
   * The double-submit guard. `busy` cannot be it: state only changes on the next render, so two
   * taps landing in the same frame -- a double-click, an impatient thumb on a slow phone -- both
   * read busy as false and sent the registration twice: two responses, two seats, two tickets.
   */
  const submittingRef = useRef(false);
  /** Questions whose photo or file is still uploading; the answer is not in yet. */
  const uploadingRef = useRef(new Set<string>());
  const [uploadingCount, setUploadingCount] = useState(0);
  const successRef = useRef<HTMLDivElement>(null);

  const now = useNow(Boolean(form?.opensAt || form?.closesAt) && !done);

  const opensLater = Boolean(form?.opensAt && new Date(form.opensAt).getTime() > now);
  const windowPassed = Boolean(form?.closesAt && new Date(form.closesAt).getTime() <= now);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadError(null);
    // Everything below belongs to the form being left behind: a refusal message from the last
    // form would otherwise keep this one's submit button switched off.
    setForm(null);
    setCapacity(null);
    setSeatsRead(false);
    setSeatsUnknown(false);
    setFailure(null);
    setSubmitted(null);
    setPage(0);
    setAnswers({});
    setErrors(new Map());
    uploadingRef.current.clear();
    setUploadingCount(0);

    formsService
      .get(id ?? '')
      .then((f) => {
        if (alive) setForm(f);
      })
      .catch((cause: unknown) => {
        // The rejection used to fall into nothing, which left the loading skeleton on screen
        // for good: a failed read looked exactly like a slow one.
        if (alive) setLoadError(cause instanceof Error ? cause.message : 'This form could not be loaded.');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [id]);

  // Seats are read separately: a form that loads fine can still be full, and a failure here
  // must cost the counter only — never the form itself. It is read again once the opening
  // time passes, because the answer given before then was to a different question.
  useEffect(() => {
    if (!id) {
      setSeatsRead(true);
      return;
    }

    let alive = true;
    setSeatsUnknown(false);
    formsService
      .capacity(id)
      .then((c) => {
        if (alive) setCapacity(c);
      })
      // A failed seat read must not read as "there are seats". The database is the real gate
      // either way, so the form still opens — but the page says it could not check rather
      // than quietly implying it did.
      .catch(() => {
        if (alive) setSeatsUnknown(true);
      })
      .finally(() => {
        if (alive) setSeatsRead(true);
      });

    return () => {
      alive = false;
    };
  }, [id, opensLater]);

  /*
   * The success screen replaces a form that may have been several screens tall, and the submit
   * button was at the very bottom of it -- so without this the ticket appears above the top of
   * the screen and the student sees only the footer.
   */
  useEffect(() => {
    if (!done) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    successRef.current?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  }, [done]);

  // Fetched while the form is being filled in, so the ticket appears the moment it is issued
  // instead of after one more download over whatever signal the student has.
  // Only for a form that shows the ticket on this screen: one that sends tickets later never does.
  const ticketOnScreen = Boolean(form?.issueTickets) && form?.ticketDelivery !== 'manual';
  useEffect(() => {
    if (ticketOnScreen) void loadRegistrationTicket();
  }, [ticketOnScreen]);

  const fieldLabels = useMemo(() => {
    const map: Record<string, string> = {};
    form?.pages.forEach((p) => p.fields.forEach((f) => (map[f.id] = f.label)));
    return map;
  }, [form]);

  if (loading || !seatsRead) {
    return (
      <div className="relative">
        <PageHero compact eyebrow="Forms" title="Loading…" breadcrumb={[{ label: 'Home', to: '/' }, { label: 'Forms', to: '/forms' }, { label: '…' }]} />
        <PageSection tone="cream" top width="narrow">
          <div className="h-96 animate-pulse rounded-3xl border border-black/5 bg-white" />
        </PageSection>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="relative">
        <PageHero
          compact
          eyebrow="Forms"
          breadcrumb={[{ label: 'Home', to: '/' }, { label: 'Forms', to: '/forms' }, { label: 'Unavailable' }]}
          title="This form could not be loaded"
          subtitle={loadError}
        />
        <PageSection tone="cream" top width="narrow">
          <EmptyState
            title="Something went wrong"
            action={
              <Link to="/forms" className="rounded-lg bg-ieee-orange px-5 py-2.5 text-sm font-semibold text-white hover:bg-ieee-orange-dark">
                Back to Forms
              </Link>
            }
          />
        </PageSection>
      </div>
    );
  }

  // is_open is the database's own answer and stays correct even when the seat counts are
  // withheld — so a form that is open, inside its window and still refused is refused for the
  // one remaining reason: it is full. That is how a hidden-count form is named correctly.
  const refusedBySeats = capacity !== null && !capacity.isOpen;
  const isFull =
    (capacity?.remaining != null && capacity.remaining <= 0) ||
    (refusedBySeats && form?.status === 'open' && !opensLater && !windowPassed);
  const unavailable = !form || form.status !== 'open' || opensLater || windowPassed || isFull;

  // A submission that was refused has to be explained where the student is standing. Taking
  // the page over instead would delete everything they typed and the reason along with it.
  const attempted = failure !== null;

  /*
   * The same rule, for the clock.
   *
   * `windowPassed` is recomputed on a 30-second ticker, so a closing time that arrives while
   * somebody is halfway through the form flips `unavailable` to true under them. Taking the
   * page over at that moment threw away every answer they had typed and replaced it with a
   * notice — punishing the student who was filling it in most carefully. Once there is
   * anything in the form, the takeover is off and the closure is delivered as a banner over
   * the answers, which are still there to read, copy, or submit if a seat frees up.
   *
   * With nothing typed there is nothing to lose, so the takeover stays: it is the clearer
   * screen for somebody who has just arrived.
   */
  const hasTyped = Object.values(answers).some((value) => !isEmpty(value));

  // `done` guards the success screen: a closing time that passes in the same second a
  // response lands must not replace "thanks, we have it" with "this form is closed".
  if (!form || (unavailable && !attempted && !done && !hasTyped)) {
    // Reasons are tested in the order private.enforce_form_response_limits() tests them —
    // status, then the opening time, then the closing time, then the seats — so the student
    // is told the same thing the database would have told them.
    const reason = !form
      ? { title: 'Form unavailable', subtitle: 'This form may have been closed or removed.', heading: 'Not open' }
      : form.status === 'draft'
        ? {
            title: 'Not published yet',
            subtitle: `"${form.title}" is still being built, so it is not collecting responses.`,
            heading: 'Draft',
          }
        : form.status !== 'open'
          ? {
              title: 'Form closed',
              subtitle: `"${form.title}" is no longer accepting responses.`,
              heading: 'Closed',
            }
          : opensLater
            ? {
                title: 'Not open yet',
                subtitle: `"${form.title}" opens on ${formatWhen(form.opensAt!)}.`,
                heading: 'Come back soon',
              }
            : windowPassed
              ? {
                  title: 'Form closed',
                  subtitle: `"${form.title}" stopped accepting responses on ${formatWhen(form.closesAt!)}.`,
                  heading: 'Closed',
                }
              : {
                  title: 'Registrations are full',
                  subtitle: `"${form.title}" has reached its limit, so no more responses can be accepted.`,
                  heading: 'No seats left',
                };

    return (
      <div className="relative">
        <PageHero
          compact
          eyebrow="Forms"
          breadcrumb={[{ label: 'Home', to: '/' }, { label: 'Forms', to: '/forms' }, { label: 'Unavailable' }]}
          title={reason.title}
          subtitle={reason.subtitle}
        />
        <PageSection tone="cream" top width="narrow">
          <EmptyState
            title={reason.heading}
            action={
              <Link to="/forms" className="rounded-lg bg-ieee-orange px-5 py-2.5 text-sm font-semibold text-white hover:bg-ieee-orange-dark">
                Back to Forms
              </Link>
            }
          />
        </PageSection>
      </div>
    );
  }

  const pages = form.pages;
  const current = pages[page];
  const isLast = page === pages.length - 1;
  const progress = Math.round(((page + 1) / pages.length) * 100);

  const set = (fieldId: string) => (value: FormAnswer) => {
    setAnswers((a) => ({ ...a, [fieldId]: value }));
    setErrors((e) => {
      if (!e.has(fieldId)) return e;
      const next = new Map(e);
      next.delete(fieldId);
      return next;
    });
  };

  const validatePage = () => {
    const found = new Map<string, string>();

    for (const field of current.fields) {
      if (field.required && isEmpty(answers[field.id])) {
        found.set(field.id, 'This field is required.');
        continue;
      }
      // Format is checked second and only on a non-empty answer: an optional question left
      // blank is not badly formatted, it is unanswered, and saying otherwise would make every
      // formatted field effectively required.
      const problem = checkFormat(field.format, answers[field.id]);
      if (problem) found.set(field.id, problem);
    }

    setErrors(found);
    return found.size === 0;
  };

  const trackUpload = (fieldId: string) => (uploading: boolean) => {
    if (uploading) uploadingRef.current.add(fieldId);
    else uploadingRef.current.delete(fieldId);
    setUploadingCount(uploadingRef.current.size);
  };

  const next = () => {
    if (uploadingRef.current.size > 0) return;
    if (!validatePage()) return;
    setPage((p) => Math.min(p + 1, pages.length - 1));
  };
  const back = () => setPage((p) => Math.max(p - 1, 0));

  const submit = async () => {
    if (submittingRef.current || uploadingRef.current.size > 0) return;
    if (!validatePage()) return;
    submittingRef.current = true;
    setBusy(true);
    setFailure(null);
    try {
      // Canonicalised on the way out: a registration number typed "fa24-bcs-059" is stored
      // FA24-BCS-059 and a mobile becomes E.164, so a column of these sorts and groups instead
      // of splitting one student into two spellings. Only formatted fields are touched.
      const canonical: Record<string, FormAnswer> = { ...answers };
      for (const formPage of pages) {
        for (const field of formPage.fields) {
          if (field.format && field.format !== 'none' && field.id in canonical) {
            canonical[field.id] = normaliseAnswer(field.format, canonical[field.id]) as FormAnswer;
          }
        }
      }

      const result = await formsService.submitResponse(form.id, canonical, fieldLabels, user?.name);
      // Read and cleaned exactly as the database does for the ticket and the confirmation email --
      // the marked question, else its guess -- so the pass shown here is the one stored.
      const sources = resolveRoleSources(pages);
      const typedEmail = answerFrom(sources.email, canonical);
      setSubmitted({
        ticketCode: result.ticketCode,
        ticketLater: result.ticketLater,
        confirmation: result.confirmation,
        // No fallback to the account name: the ticket stores only the answer to the name
        // question, and the pass shown here must match the one the ticket link opens later.
        attendeeName: cleanPersonName(answerFrom(sources.name, canonical)),
        // An empty answer falls back to the signed-in student's address, as the database does;
        // a malformed typed one does not.
        email: cleanEmail(typedEmail || user?.email || ''),
      });
    } catch (cause) {
      // Without this the button simply stopped spinning and the student was left staring at a
      // form they believed they had sent. A refused submission has to say so.
      setFailure(cause instanceof Error ? cause.message : 'Your response could not be submitted right now.');
      // The refusal is usually the seat limit, so pull the fresh count before they retry.
      formsService
        .capacity(form.id)
        .then(setCapacity)
        .catch(() => undefined);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const emailLine =
    submitted?.confirmation === 'queued'
      ? `A confirmation email is on its way${submitted.email ? ` to ${submitted.email}` : ''}.`
      : '';

  return (
    <div className="relative">
      <PageHero
        compact
        eyebrow="Form"
        breadcrumb={[{ label: 'Home', to: '/' }, { label: 'Forms', to: '/forms' }, { label: form.title }]}
        title={form.title}
        // The description is not passed here on purpose. PageHero renders its subtitle inside a
        // <p>, and structured text is a <div> of <p> and <ul> -- nesting those is invalid, and
        // the browser's repair for it is to force the outer paragraph closed, which breaks both
        // the layout and the entrance animation. It is rendered below instead, where it has room
        // and reads as dark text on cream rather than white-on-dark at 60% opacity. A form
        // description is usually instructions, and instructions want to be legible.
      />

      <PageSection tone="cream" top width="narrow">
        {submitted?.ticketCode ? (
          /* A form that issues tickets: the ticket itself is the confirmation, so it is shown
             right here -- most people will screenshot this screen and never open the email. */
          <motion.div
            ref={successRef}
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.35, ease: 'easeOut' }}
            className="mx-auto flex w-full max-w-sm scroll-mt-24 flex-col items-center"
          >
            <div
              role="status"
              className="flex w-full items-start gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-emerald-800"
            >
              <CircleCheck className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-semibold">You&rsquo;re registered!</p>
                <p className="mt-0.5 text-sm text-emerald-700">
                  This is your ticket. Show the QR code at the entrance to get in.
                </p>
              </div>
            </div>

            {emailLine && (
              <p className="mt-3 flex w-full items-start gap-2 rounded-xl border border-black/5 bg-white px-4 py-2.5 text-sm text-slate-600">
                <Mail className="mt-0.5 h-4 w-4 shrink-0 text-ieee-orange" aria-hidden="true" />
                <span className="min-w-0 break-words">
                  {emailLine} It can take a few minutes, so check your spam folder too.
                </span>
              </p>
            )}

            <Suspense
              fallback={
                <div role="status" className="mt-6 w-full">
                  <span className="sr-only">Loading your ticket…</span>
                  <div aria-hidden="true" className="h-[34rem] w-full animate-pulse rounded-3xl bg-white" />
                </div>
              }
            >
              <RegistrationTicket
                code={submitted.ticketCode}
                eventTitle={form.title}
                attendeeName={submitted.attendeeName}
              />
            </Suspense>

            <Link
              to="/forms"
              className="mt-6 rounded-lg px-3 py-2 text-sm font-semibold text-slate-500 transition hover:text-ieee-orange focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange"
            >
              Back to Forms
            </Link>
          </motion.div>
        ) : done ? (
          <div ref={successRef} className="scroll-mt-24">
            <SuccessState
              title={submitted?.ticketLater ? 'You’re registered!' : 'Response submitted!'}
              description={
                submitted?.ticketLater
                  ? // The ticket exists but is the team's to hand over -- after checking a payment, say --
                    // so the person is told to expect it rather than shown it.
                    `Thanks — your registration has been received.${emailLine ? ` ${emailLine}` : ''} Your ticket will be emailed to you${
                      submitted.email ? ` at ${submitted.email}` : ''
                    } separately, once the IEEE CS team has confirmed your registration.`
                  : `Thanks — your response has been recorded. The IEEE CS team will see it.${emailLine ? ` ${emailLine}` : ''}`
              }
              action={
                <Link to="/forms" className="rounded-lg bg-ieee-orange px-5 py-2.5 text-sm font-semibold text-white hover:bg-ieee-orange-dark">
                  Back to Forms
                </Link>
              }
            />
          </div>
        ) : (
          <div className="rounded-3xl border border-black/5 bg-white p-6 shadow-[0_8px_30px_rgba(10,10,12,0.08)] sm:p-8">
            {/* The poster, whole: object-contain on a dark mat, so a portrait poster keeps its QR
                code and date instead of being cropped to a banner. Only on the first page --
                past it the student is answering questions, and the poster would push them down. */}
            {form.coverImageUrl && page === 0 && (
              <a
                href={form.coverImageUrl}
                target="_blank"
                rel="noopener noreferrer"
                // The box is sized before the picture arrives -- a 3:4 poster until the real
                // shape is known -- so a slow phone does not shove the questions down by most of
                // a screen while someone is already typing into them.
                style={{ aspectRatio: coverShape ?? 3 / 4 }}
                className="relative mb-6 block max-h-[78vh] w-full overflow-hidden rounded-2xl bg-ieee-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange"
                aria-label={`Open the ${form.title} poster full size`}
              >
                <img
                  src={form.coverImageUrl}
                  alt={`${form.title} poster`}
                  decoding="async"
                  onLoad={(event) => {
                    const { naturalWidth, naturalHeight } = event.currentTarget;
                    if (naturalWidth > 0 && naturalHeight > 0) setCoverShape(naturalWidth / naturalHeight);
                  }}
                  className="absolute inset-0 h-full w-full object-contain"
                />
              </a>
            )}

            {form.description && (
              <RichText
                text={form.description}
                className="mb-6 border-b border-black/5 pb-5 text-sm leading-relaxed text-slate-600"
              />
            )}

            {/* seats left — only when the admin chose to publish the count */}
            {capacity?.remaining != null && capacity.maxResponses != null && (
              <div
                className={`mb-5 flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium ${
                  capacity.remaining === 0
                    ? 'bg-rose-50 text-rose-700'
                    : capacity.remaining <= 5
                      ? 'bg-amber-50 text-amber-700'
                      : 'bg-slate-50 text-slate-600'
                }`}
              >
                <Ticket className="h-4 w-4 shrink-0" />
                {capacity.remaining === 0 ? (
                  <span>
                    <strong className="font-semibold">No seats left</strong> — all {capacity.maxResponses} have been
                    taken.
                  </span>
                ) : (
                  <span>
                    <strong className="font-semibold">
                      {capacity.remaining} {capacity.remaining === 1 ? 'seat' : 'seats'}
                    </strong>{' '}
                    left of {capacity.maxResponses}
                    {capacity.remaining <= 5 && ' — this fills up fast.'}
                  </span>
                )}
              </div>
            )}

            {/* Closed, full, or expired while this form was open on screen. Everything typed is
                still on the page — this explains why the button stopped working. */}
            {unavailable && hasTyped && !done && (
              <div
                role="status"
                className="mb-5 flex items-start gap-2 rounded-xl bg-rose-50 px-3 py-2.5 text-sm font-medium text-rose-700"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  {isFull
                    ? 'This form filled up while you were filling it in, so it can no longer take your response.'
                    : windowPassed
                      ? `This form closed at ${formatWhen(form.closesAt!)}, while you were filling it in.`
                      : 'This form stopped accepting responses while you were filling it in.'}{' '}
                  Your answers are still here if you want to copy them.
                </span>
              </div>
            )}

            {seatsUnknown && (
              <p className="mb-5 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-500">
                We could not check how many places are left. You can still submit — if it turns
                out to be full, we will say so.
              </p>
            )}

            {/* progress */}
            {pages.length > 1 && (
              <div className="mb-6">
                <div className="flex items-center justify-between font-mono text-[11px] uppercase tracking-wide text-slate-400">
                  <span>
                    Page {page + 1} of {pages.length}
                  </span>
                  <span>{progress}%</span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <motion.div
                    className="h-full rounded-full bg-ieee-orange"
                    animate={{ width: `${progress}%` }}
                    transition={{ duration: 0.3 }}
                  />
                </div>
              </div>
            )}

            <AnimatePresence mode="wait">
              <motion.div
                key={current.id}
                initial={{ opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -24 }}
                transition={{ duration: 0.3 }}
              >
                {current.title && <h2 className="font-display text-xl font-bold text-slate-900">{current.title}</h2>}
                {current.description && (
                  <RichText text={current.description} className="mt-1 text-sm text-slate-600" />
                )}

                <div className={`flex flex-col gap-6 ${current.title || current.description ? 'mt-6' : ''}`}>
                  {current.fields.map((field) => {
                    /*
                     * The question text was a <label> pointing at nothing, so a screen reader
                     * announced every box as an unnamed "edit text". Single inputs are now named
                     * by <label for>; option groups and upload pickers, which a label cannot
                     * name, point back at it with aria-labelledby. Help text and the error are
                     * read with the control rather than having to be found separately.
                     */
                    const inputId = `q-${field.id}`;
                    const labelId = `${inputId}-label`;
                    const helpId = `${inputId}-help`;
                    const errorId = `${inputId}-error`;
                    const describedBy =
                      [field.description ? helpId : '', errors.has(field.id) ? errorId : ''].filter(Boolean).join(' ') ||
                      undefined;
                    return (
                      <div key={field.id}>
                        <label
                          id={labelId}
                          htmlFor={LABELLABLE_TYPES.includes(field.type) ? inputId : undefined}
                          className="text-sm font-semibold text-slate-800"
                        >
                          {field.label}
                          {field.required && (
                            <span className="ml-0.5 text-ieee-orange" aria-hidden="true">
                              *
                            </span>
                          )}
                          {field.required && <span className="sr-only"> (required)</span>}
                        </label>
                        {field.description && (
                          <div id={helpId}>
                            <RichText
                              text={field.description}
                              compact
                              className="mb-2 mt-0.5 text-xs text-slate-500"
                            />
                          </div>
                        )}
                        <div className={field.description ? '' : 'mt-2'}>
                          <FormFieldInput
                            field={field}
                            value={answers[field.id]}
                            onChange={set(field.id)}
                            error={errors.has(field.id)}
                            formId={form.id}
                            inputId={inputId}
                            labelledBy={labelId}
                            describedBy={describedBy}
                            onUploadingChange={trackUpload(field.id)}
                          />
                        </div>
                        {errors.has(field.id) && (
                          <p id={errorId} role="alert" className="mt-1.5 text-xs font-medium text-rose-600">
                            {errors.get(field.id)}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </motion.div>
            </AnimatePresence>

            {failure && (
              <div
                role="alert"
                className="mt-6 flex items-start gap-2 rounded-xl bg-rose-50 px-3 py-2.5 text-sm font-medium text-rose-700"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p>{failure}</p>
                  {unavailable && (
                    <p className="mt-1 text-xs font-normal text-rose-600/90">
                      Your answers are still here, but this form has stopped accepting them.{' '}
                      <Link to="/forms" className="font-semibold underline">
                        See what else is open
                      </Link>
                      .
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* nav */}
            <div className="mt-8 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={back}
                disabled={page === 0}
                className="flex items-center gap-1.5 rounded-xl border border-black/10 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:border-ieee-orange/40 hover:text-ieee-orange disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ArrowLeft className="h-4 w-4" /> Back
              </button>

              {uploadingCount > 0 && (
                <p role="status" className="min-w-0 flex-1 text-center text-xs text-slate-500">
                  Wait for your upload to finish
                </p>
              )}

              {isLast ? (
                <button
                  type="button"
                  onClick={submit}
                  // Retrying against a form the database has already refused only produces the
                  // same refusal, so the button stops offering it.
                  disabled={busy || unavailable || uploadingCount > 0}
                  data-cursor="link"
                  className="flex items-center gap-2 rounded-xl bg-ieee-orange px-6 py-3 text-sm font-semibold text-white shadow-[0_10px_30px_rgba(255,108,12,0.3)] transition hover:bg-ieee-orange-dark disabled:cursor-not-allowed disabled:opacity-70"
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Submit
                </button>
              ) : (
                <button
                  type="button"
                  onClick={next}
                  disabled={uploadingCount > 0}
                  data-cursor="link"
                  className="flex items-center gap-1.5 rounded-xl bg-ieee-orange px-6 py-3 text-sm font-semibold text-white shadow-[0_10px_30px_rgba(255,108,12,0.3)] transition hover:bg-ieee-orange-dark disabled:cursor-not-allowed disabled:opacity-70"
                >
                  Next <ArrowRight className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        )}
      </PageSection>
    </div>
  );
}
