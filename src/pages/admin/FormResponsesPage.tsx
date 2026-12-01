import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Download, ExternalLink, RefreshCw, ShieldAlert } from 'lucide-react';
import AdminTopbar from '@/components/admin/AdminTopbar';
import AdminTable, { type AdminTableColumn } from '@/components/admin/AdminTable';
import Lightbox, { type LightboxImage } from '@/components/ui/Lightbox';
import { resolveRoleSources, type RoleSource } from '@/components/admin/forms/personRoles';
import { formatTicketCode } from '@/config/site';
import { adminAuthService } from '@/services/adminAuthService';
import {
  attachmentPathFromUrl,
  formsService,
  isFormUploadUrl,
  subscribeFormResponsesChanged,
} from '@/services/formsService';
import { TICKET_STATUS_LABEL, countTickets, ticketsService } from '@/services/ticketsService';
import { csvFilename, downloadCsv, toCsv, type CsvColumn } from '@/utils/csv';
import {
  CONTENT_MANAGER_ROLE_NAMES,
  type FormAnswer,
  type FormCapacity,
  type FormDef,
  type FormFieldType,
  type FormResponse,
  type Ticket,
  type TicketStatus,
} from '@/types';

/**
 * One collected answer set, flattened into a table column.
 *
 * Responses are stored against field ids plus a snapshot of the labels the
 * student actually saw. Columns are reconciled from both: the form gives the
 * order and the current wording, and the snapshots recover any question that
 * was renamed or deleted afterwards — so no answer ever drops out of the table
 * just because the form moved on.
 */
interface ResponseColumn {
  fieldId: string;
  label: string;
  type?: FormFieldType;
  /** False once the question no longer exists on the form. */
  onForm: boolean;
  /** Labels this question carried at submit time that differ from the header. */
  aliases: string[];
}

function buildColumns(form: FormDef | null, responses: FormResponse[]): ResponseColumn[] {
  const drafts = new Map<string, { column: ResponseColumn; aliases: Set<string> }>();

  for (const page of form?.pages ?? []) {
    for (const field of page.fields) {
      drafts.set(field.id, {
        column: { fieldId: field.id, label: field.label, type: field.type, onForm: true, aliases: [] },
        aliases: new Set(),
      });
    }
  }

  // Oldest first, so a deleted question keeps a stable position and takes the
  // earliest wording it was ever answered under.
  for (const response of [...responses].reverse()) {
    for (const [fieldId, label] of Object.entries(response.fieldLabels)) {
      const draft = drafts.get(fieldId);
      const snapshot = (label ?? '').trim();
      if (draft && snapshot && snapshot !== draft.column.label) draft.aliases.add(snapshot);
    }

    for (const fieldId of Object.keys(response.answers)) {
      if (drafts.has(fieldId)) continue;
      const snapshot = (response.fieldLabels[fieldId] ?? '').trim();
      drafts.set(fieldId, {
        column: {
          fieldId,
          // Without the id fragment two deleted questions that never carried a
          // label would collapse into one indistinguishable column.
          label: snapshot || `Question ${fieldId.slice(0, 8)}`,
          onForm: false,
          aliases: [],
        },
        aliases: new Set(),
      });
    }
  }

  return [...drafts.values()].map(({ column, aliases }) => ({ ...column, aliases: [...aliases] }));
}

function answerText(value: FormAnswer | undefined): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.join(', ');
  return String(value);
}

function formatDateTime(iso: string): string {
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return '—';
  return value.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
}

/** Excel reads YYYY-MM-DD HH:MM as a timestamp; the display format above it as text. */
function csvDateTime(iso: string): string {
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return '';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(
    value.getMinutes(),
  )}`;
}

const isHttpUrl = (text: string) => /^https?:\/\//i.test(text);

/**
 * The readable end of an attachment URL.
 *
 * Attachment answers are hosted URLs now (they used to be a bare filename for `file`, which was
 * never uploaded anywhere, and a base64 data URL for `image`). The full URL in a table cell is
 * 120 characters of storage path, so the filename is shown and the URL kept on the title and
 * the href.
 */
const attachmentLabel = (url: string) => {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
    // Older uploads were prefixed with a timestamp, current ones with a random uuid; neither is
    // part of the name the student chose.
    return name.replace(/^(\d{10,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-/i, '') || url;
  } catch {
    return url;
  }
};

const PHOTO_PATH = /\.(png|jpe?g|webp)$/i;

/**
 * The URL to draw as a photo, or null when the answer must stay a link.
 *
 * Only a file this application stored for a form is ever drawn. submit_form_response() checks
 * where an upload came from, but a response can still be inserted straight into the table, and
 * older responses were never checked at all, so an answer is whatever its submitter sent. An
 * <img> pointed at any other address would load a stranger's server from an admin's browser
 * every time this table is opened, and show whatever that server chose to return. Image
 * questions only accept pictures; a file question accepts PDFs as well, so there the extension
 * decides, as it does for a question that has since been removed and no longer has a type.
 */
function photoUrl(type: FormFieldType | undefined, value: FormAnswer | undefined): string | null {
  // Only file and image questions hold uploads (and a removed question, whose type is unknown);
  // a URL typed into a text answer is never drawn.
  if (type !== undefined && type !== 'image' && type !== 'file') return null;
  if (!isFormUploadUrl(value)) return null;
  const path = (attachmentPathFromUrl(value)?.path ?? '').replace(/[?#].*$/, '');
  if (type === 'image') return /\.pdf$/i.test(path) ? null : value;
  return PHOTO_PATH.test(path) ? value : null;
}

const TICKET_PILL: Record<TicketStatus, string> = {
  pending: 'bg-slate-100 text-slate-600',
  present: 'bg-emerald-50 text-emerald-700',
  absent: 'bg-amber-50 text-amber-700',
  cancelled: 'bg-rose-50 text-rose-600',
};

function TicketStatusPill({ status }: { status: TicketStatus }) {
  return (
    <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${TICKET_PILL[status]}`}>
      {TICKET_STATUS_LABEL[status]}
    </span>
  );
}

/** Who a response belongs to, as far as it says. */
interface Respondent {
  name: string;
  email: string;
}

const quoteList = (labels: string[]) => labels.map((label) => `“${label}”`).join(', ');

const primaryButton =
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-ieee-orange px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-ieee-orange-dark disabled:cursor-not-allowed disabled:opacity-60';

const quietButton =
  'flex items-center gap-1.5 rounded-lg border border-black/5 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 transition hover:border-ieee-orange/40 hover:text-ieee-orange disabled:cursor-not-allowed disabled:opacity-50';

function StatBlock({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="font-mono text-[11px] uppercase tracking-wide text-slate-400">{label}</p>
      <div className="mt-0.5 font-display text-lg font-bold text-slate-900">{children}</div>
    </div>
  );
}

export default function FormResponsesPage() {
  const { id = '' } = useParams();
  // Responses are private: the database refuses them to anyone else, and the
  // page should say so rather than render an empty table.
  const canManage = adminAuthService.canManageContent();

  const [form, setForm] = useState<FormDef | null>(null);
  // Null until the rows are actually read. An empty array is a form nobody has answered,
  // and a page that cannot tell the two apart says "none" about a form holding forty.
  const [responses, setResponses] = useState<FormResponse[] | null>(null);
  const [capacity, setCapacity] = useState<FormCapacity | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [responsesError, setResponsesError] = useState<string | null>(null);
  // The seat read is issued after the form resolves, so there is a window where capacity is
  // null because nothing has asked yet. Reporting that as "the database could not be asked"
  // put a failure on screen before the request had left.
  const [capacityRead, setCapacityRead] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  // Tickets are kept with the form they were read for, so moving to another form's responses
  // never shows the previous form's tickets against the new rows while the read is in flight.
  const [ticketState, setTicketState] = useState<{ formId: string; rows: Ticket[] } | null>(null);
  const [ticketsError, setTicketsError] = useState<string | null>(null);
  const [ticketsToken, setTicketsToken] = useState(0);
  // Index into the photo set, or null while the viewer is closed.
  const [photoIndex, setPhotoIndex] = useState<number | null>(null);
  // Stable, because the viewer re-runs its focus and scroll-lock effect whenever this changes.
  const closePhoto = useCallback(() => setPhotoIndex(null), []);

  useEffect(() => {
    if (!canManage) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setError(null);
    setResponsesError(null);
    setCapacityRead(false);
    setRefreshing(true);

    (async () => {
      try {
        const definition = await formsService.get(id);
        if (cancelled) return;
        setForm(definition);

        if (definition) {
          // Caught on its own: the form still describes itself truthfully when its answers
          // cannot be read, so the failure costs the table, not the whole page.
          try {
            const rows = await formsService.listResponses(id);
            if (!cancelled) setResponses(rows);
          } catch (err) {
            if (cancelled) return;
            setResponses(null);
            setResponsesError(err instanceof Error ? err.message : 'Responses could not be loaded.');
          }
        }
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'This form could not be loaded.');
      } finally {
        if (!cancelled) {
          setLoading(false);
          setRefreshing(false);
        }
      }

      // Read separately so a capacity failure costs the seat counter, not the
      // responses the admin came here for.
      try {
        const seats = await formsService.capacity(id);
        if (!cancelled) setCapacity(seats);
      } catch {
        if (!cancelled) setCapacity(null);
      } finally {
        if (!cancelled) setCapacityRead(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [id, canManage, reloadToken]);

  useEffect(() => {
    if (!canManage || !id) return;
    return subscribeFormResponsesChanged(id, () => setReloadToken((token) => token + 1));
  }, [id, canManage]);

  // Keyed on the loaded form rather than the route id: a route id that names no form would be
  // sent to a uuid column and come back as an error about tickets on a page about nothing.
  const formId = form?.id ?? null;

  // Read on every refresh of the responses as well as on its own signal. A new registration and
  // its ticket are written in the same transaction, so re-reading both on the response's signal
  // keeps a new row from appearing with "No ticket" beside it until the next ticket event.
  useEffect(() => {
    if (!canManage || !formId) return;
    let cancelled = false;

    ticketsService
      .listForForm(formId)
      .then((rows) => {
        if (cancelled) return;
        setTicketState({ formId, rows });
        setTicketsError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setTicketsError(err instanceof Error ? err.message : 'Tickets could not be loaded.');
      });

    return () => {
      cancelled = true;
    };
  }, [canManage, formId, reloadToken, ticketsToken]);

  // Check-ins at the door change tickets without touching a response, so they have their own feed.
  useEffect(() => {
    if (!canManage || !formId) return;
    return ticketsService.subscribe(formId, () => setTicketsToken((token) => token + 1));
  }, [canManage, formId]);

  const tickets = ticketState && ticketState.formId === formId ? ticketState.rows : null;
  // A form that stopped issuing tickets still has the ones it gave out, and they still get people
  // in at the door, so the column stays for as long as there are any.
  const showTickets = Boolean(form?.issueTickets) || (tickets?.length ?? 0) > 0;

  const ticketsByResponse = useMemo(() => {
    const map = new Map<string, Ticket>();
    for (const ticket of tickets ?? []) if (ticket.responseId) map.set(ticket.responseId, ticket);
    return map;
  }, [tickets]);

  const columns = useMemo(() => buildColumns(form, responses ?? []), [form, responses]);

  const roleSources = useMemo(() => resolveRoleSources(form?.pages ?? []), [form]);

  // Named the way the ticket names them: the ticket's own copy first, since an admin may have
  // corrected it, then the answers the database reads for a ticket, then the signed-in email.
  const respondents = useMemo(() => {
    const map = new Map<string, Respondent>();
    for (const response of responses ?? []) {
      const ticket = ticketsByResponse.get(response.id);
      const answerFor = (source: RoleSource | null) =>
        source ? answerText(response.answers[source.field.id]).trim() : '';
      map.set(response.id, {
        name: ticket?.attendeeName.trim() || answerFor(roleSources.name),
        email: ticket?.attendeeEmail.trim() || answerFor(roleSources.email) || response.studentEmail?.trim() || '',
      });
    }
    return map;
  }, [responses, ticketsByResponse, roleSources]);

  // Every photo in this form's responses, not just the ones on the current page of the table, so
  // the viewer can step through the whole set: newest response first, as the table starts out.
  const photos = useMemo(() => {
    const found: { key: string; url: string; who: string; question: string; fieldId: string }[] = [];
    for (const response of responses ?? []) {
      const person = respondents.get(response.id);
      const who = [person?.name, person?.email].filter(Boolean).join(' · ');
      for (const column of columns) {
        const url = photoUrl(column.type, response.answers[column.fieldId]);
        if (url) found.push({ key: `${response.id}:${column.fieldId}`, url, who, question: column.label, fieldId: column.fieldId });
      }
    }

    // The question is only worth naming when there is more than one photo question to confuse.
    const severalQuestions = new Set(found.map((photo) => photo.fieldId)).size > 1;
    const images: LightboxImage[] = [];
    const indexByKey = new Map<string, number>();
    for (const photo of found) {
      indexByKey.set(photo.key, images.length);
      images.push({
        id: photo.key,
        url: photo.url,
        caption: severalQuestions ? [photo.who, photo.question].filter(Boolean).join(' · ') : photo.who || undefined,
      });
    }
    return { images, indexByKey };
  }, [responses, respondents, columns]);

  const tableColumns = useMemo<AdminTableColumn<FormResponse>[]>(
    () => [
      {
        key: '__submitter',
        header: 'Submitted by',
        sortValue: (response) => response.studentEmail ?? '',
        render: (response) =>
          response.studentEmail ? (
            <span className="font-medium text-slate-900">{response.studentEmail}</span>
          ) : (
            <span className="text-slate-400">Anonymous</span>
          ),
      },
      {
        key: '__submittedAt',
        header: 'Submitted',
        sortValue: (response) => response.submittedAt,
        render: (response) => (
          <span className="whitespace-nowrap text-slate-500">{formatDateTime(response.submittedAt)}</span>
        ),
      },
      ...(showTickets
        ? [
            {
              key: '__ticket',
              header: 'Ticket',
              sortValue: (response: FormResponse) => {
                const ticket = ticketsByResponse.get(response.id);
                return ticket ? `${TICKET_STATUS_LABEL[ticket.status]} ${ticket.code}` : '';
              },
              render: (response: FormResponse) => {
                if (!tickets) return <span className="text-slate-300">…</span>;
                const ticket = ticketsByResponse.get(response.id);
                if (!ticket) return <span className="whitespace-nowrap text-xs text-slate-400">No ticket</span>;
                return (
                  <Link
                    // Straight to this person's ticket, ready to send: the usual next step after
                    // checking a registration here (a payment proof, say).
                    to={`/portal/tickets?form=${formId}&ticket=${ticket.id}`}
                    title="Open this ticket to send it"
                    className="group inline-flex items-center gap-2 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/40"
                  >
                    <span className="whitespace-nowrap font-mono text-xs font-semibold text-slate-800 transition group-hover:text-ieee-orange">
                      {formatTicketCode(ticket.code)}
                    </span>
                    <TicketStatusPill status={ticket.status} />
                  </Link>
                );
              },
            },
          ]
        : []),
      ...columns.map((column) => ({
        key: column.fieldId,
        header: column.label,
        sortValue: (response: FormResponse) => answerText(response.answers[column.fieldId]),
        render: (response: FormResponse) => {
          const value = response.answers[column.fieldId];
          const text = answerText(value);
          if (!text) return <span className="text-slate-300">—</span>;

          const url = photoUrl(column.type, value);
          if (url) {
            const index = photos.indexByKey.get(`${response.id}:${column.fieldId}`);
            const person = respondents.get(response.id);
            const who = person?.name || person?.email;
            return (
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    if (index !== undefined) setPhotoIndex(index);
                  }}
                  aria-label={who ? `View the photo from ${who}` : 'View this photo'}
                  className="shrink-0 rounded-xl transition hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange focus-visible:ring-offset-2"
                >
                  <img
                    src={url}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="h-12 w-12 rounded-xl border border-black/5 bg-slate-100 object-cover"
                  />
                </button>
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded text-[11px] font-semibold text-ieee-orange hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/40"
                >
                  Open original <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </div>
            );
          }

          if (isHttpUrl(text)) {
            return (
              <a
                href={text}
                target="_blank"
                rel="noreferrer"
                title={text}
                className="block max-w-[18rem] truncate font-medium text-ieee-orange hover:underline"
              >
                {(column.type === undefined || column.type === 'file' || column.type === 'image') && isFormUploadUrl(text)
                  ? attachmentLabel(text)
                  : text}
              </a>
            );
          }

          return (
            <span title={text} className="block max-w-[18rem] truncate">
              {text}
            </span>
          );
        },
      })),
    ],
    [columns, showTickets, tickets, ticketsByResponse, formId, photos, respondents],
  );

  const csvColumns = useMemo<CsvColumn<FormResponse>[]>(
    () => [
      { key: 'studentEmail', header: 'Submitted by', value: (response) => response.studentEmail || 'Anonymous' },
      { key: 'submittedAt', header: 'Submitted', value: (response) => csvDateTime(response.submittedAt) },
      // Only once the tickets are actually read: an export taken before then would otherwise
      // show every registration as having no ticket.
      ...(showTickets && tickets
        ? [
            {
              key: 'ticketCode',
              header: 'Ticket code',
              value: (response: FormResponse) => {
                const ticket = ticketsByResponse.get(response.id);
                return ticket ? formatTicketCode(ticket.code) : '';
              },
            },
            {
              key: 'ticketStatus',
              header: 'Ticket status',
              value: (response: FormResponse) => {
                const ticket = ticketsByResponse.get(response.id);
                return ticket ? TICKET_STATUS_LABEL[ticket.status] : '';
              },
            },
          ]
        : []),
      ...columns.map((column) => ({
        key: column.fieldId,
        header: column.label,
        // Handed over raw rather than pre-joined so the encoder can run its
        // formula guard over every element of a multi-choice answer.
        value: (response: FormResponse) => response.answers[column.fieldId] ?? '',
      })),
    ],
    [columns, showTickets, tickets, ticketsByResponse],
  );

  const handleDownloadCsv = () => {
    if (!form || !responses?.length) return;
    downloadCsv(csvFilename(`${form.title}-responses`), toCsv(responses, csvColumns));
  };

  const removedColumns = columns.filter((column) => !column.onForm);
  const renamedColumns = columns.filter((column) => column.aliases.length > 0);

  // The RPC hides its counts on forms that do not show seats to students, but the cap
  // itself is on the form row either way.
  const maxResponses = capacity?.maxResponses ?? form?.maxResponses ?? null;

  // form_capacity() counts the rows inside the database, so its number is exact — but only
  // on a form that publishes its seats. The fetched array is not a count: listResponses asks
  // for no range and PostgREST caps what it hands back, so those rows are what the table
  // shows and never what a "full" or "seats left" verdict is drawn from.
  const countedResponses = capacity?.responseCount ?? null;
  const seatsLeft =
    maxResponses === null || countedResponses === null ? null : Math.max(0, maxResponses - countedResponses);
  const shownCount = countedResponses ?? responses?.length ?? null;
  const truncated = countedResponses !== null && responses !== null && countedResponses > responses.length;

  // Nothing to export means no button in the top bar at all. A disabled one up there is 60%
  // opacity with no explanation, which is how the export came to be reported as missing
  // altogether; the control beside the table stays put in every state and says what it is
  // waiting for.
  const canExport = Boolean(responses?.length);

  const ticketCounts = tickets ? countTickets(tickets) : null;
  // Tickets are issued by a trigger on new responses, so everything that came in before the
  // switch was turned on has none until someone issues them from the Tickets page.
  const withoutTicket =
    form?.issueTickets && tickets && responses
      ? responses.filter((response) => !ticketsByResponse.has(response.id)).length
      : 0;

  if (!canManage) {
    return (
      <div>
        <AdminTopbar title="Responses" subtitle="Form submissions" />
        <div className="p-4 sm:p-6">
          <div className="flex flex-col items-center justify-center rounded-2xl border border-black/5 bg-white px-6 py-16 text-center shadow-[0_8px_30px_rgba(10,10,12,0.06)]">
            <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-500">
              <ShieldAlert className="h-6 w-6" />
            </span>
            <h3 className="font-display text-base font-bold text-slate-700">You do not have access</h3>
            <p className="mt-1 max-w-md text-sm text-slate-500">
              Form responses carry what students wrote about themselves, so only {CONTENT_MANAGER_ROLE_NAMES} can open
              them.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div>
        <AdminTopbar title="Responses" subtitle="Form submissions" />
        <div className="p-4 sm:p-6">
          <div className="h-20 animate-pulse rounded-2xl border border-black/5 bg-white" />
          <div className="mt-4 h-80 animate-pulse rounded-2xl border border-black/5 bg-white" />
        </div>
      </div>
    );
  }

  if (!form) {
    return (
      <div>
        <AdminTopbar title="Responses" subtitle="Form submissions" />
        <div className="p-4 sm:p-6">
          <div className="rounded-2xl border border-black/5 bg-white px-6 py-16 text-center shadow-[0_8px_30px_rgba(10,10,12,0.06)]">
            {/* A read that failed is not a form that is gone, and only one of the two is
                safe to tell an admin who is about to go looking for it. */}
            <h3 className="font-display text-base font-bold text-slate-700">
              {error ? 'This form could not be loaded' : 'Form not found'}
            </h3>
            <p className="mt-1 text-sm text-slate-500">
              {error ?? 'This form may have been deleted. Its responses stay in the database.'}
            </p>
            <Link to="/portal/forms" className="mt-4 inline-block text-sm font-semibold text-ieee-orange">
              Back to Forms
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Why the form is or is not taking answers, tested in the order the insert trigger tests
  // it — status, opening time, closing time, seats — so this reads the same as what a student
  // is being told. The first three are on the form row and can be worded precisely here; the
  // seat question belongs to the database, which counts every row behind form_capacity(), so
  // its is_open settles it. Without that read the page has nothing to say, and says so rather
  // than reporting a form it never asked about as open.
  const now = Date.now();
  const opensLater = Boolean(form.opensAt && new Date(form.opensAt).getTime() > now);
  const windowPassed = Boolean(form.closesAt && new Date(form.closesAt).getTime() <= now);
  const full = maxResponses !== null && countedResponses !== null && countedResponses >= maxResponses;

  const availability =
    form.status === 'draft'
      ? { label: 'Draft', open: false, detail: 'Students cannot see this form at all.' }
      : form.status === 'closed'
        ? { label: 'Closed', open: false, detail: 'Students are told it is no longer accepting responses.' }
        : opensLater
          ? { label: 'Not open yet', open: false, detail: `Opens ${formatDateTime(form.opensAt!)}.` }
          : windowPassed
            ? { label: 'Closed', open: false, detail: `Stopped accepting responses ${formatDateTime(form.closesAt!)}.` }
            : !capacityRead
              ? { label: 'Checking…', open: false, detail: 'Asking the database whether it is still open.' }
              : capacity === null
                ? { label: 'Unknown', open: false, detail: 'The database could not be asked whether it is still open.' }
                : capacity.isOpen
                  ? { label: 'Accepting responses', open: true, detail: null }
                  : full
                    ? { label: 'Full', open: false, detail: 'The response limit has been reached.' }
                    : { label: 'Not accepting', open: false, detail: 'The database is turning new responses away.' };

  return (
    <div>
      <AdminTopbar
        title={form.title}
        subtitle="Form responses"
        action={
          canExport ? (
            <button onClick={handleDownloadCsv} className={primaryButton}>
              <Download className="h-4 w-4" /> Download CSV
            </button>
          ) : undefined
        }
      />

      <div className="p-4 sm:p-6">
        <Link
          to="/portal/forms"
          className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-slate-500 transition hover:text-ieee-orange"
        >
          <ArrowLeft className="h-4 w-4" /> All forms
        </Link>

        {/* The form-read failure has to be reachable here too. It is only rendered above when
            `form` is null, which never happens on a refresh: the previous definition is still
            in state, so a failed reload left everything on screen looking current and said
            nothing. What is shown is now stale, and the admin has to be told which. */}
        {error && (
          <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800">
            {error} What you see below is from the last successful read.
          </div>
        )}

        {responsesError && (
          <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700">
            {responsesError}
          </div>
        )}

        {/* Only spoken about on a form that issues tickets: on any other, a failed read most
            likely means there is nothing to read, and the page has no ticket column to explain. */}
        {ticketsError && (form.issueTickets || tickets !== null) && (
          <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800">
            {ticketsError}{' '}
            {tickets
              ? 'The Ticket column below is from the last successful read.'
              : 'The Ticket column fills in once they can be read.'}
          </div>
        )}

        {withoutTicket > 0 && (
          <div className="mb-4 rounded-xl border border-black/5 bg-white px-4 py-3 text-sm text-slate-600 shadow-[0_8px_30px_rgba(10,10,12,0.06)]">
            {withoutTicket === 1 ? 'One response has' : `${withoutTicket} responses have`} no ticket yet, most likely
            because {withoutTicket === 1 ? 'it' : 'they'} came in before tickets were switched on.{' '}
            <Link
              to={`/portal/tickets?form=${form.id}`}
              className="rounded font-semibold text-ieee-orange hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/40"
            >
              Issue them from the Tickets page
            </Link>
          </div>
        )}

        <div className="mb-4 flex flex-wrap items-center gap-x-8 gap-y-3 rounded-2xl border border-black/5 bg-white px-4 py-3.5 shadow-[0_8px_30px_rgba(10,10,12,0.06)]">
          <StatBlock label="Responses">
            {shownCount === null ? (
              <span className="text-slate-400">Not read</span>
            ) : (
              <>
                {shownCount}
                {maxResponses !== null && <span className="text-slate-400"> / {maxResponses}</span>}
              </>
            )}
          </StatBlock>
          <StatBlock label="Capacity">
            {maxResponses === null ? (
              <span className="text-slate-500">Unlimited</span>
            ) : seatsLeft !== null ? (
              <span>
                {seatsLeft} <span className="text-sm font-semibold text-slate-400">left</span>
              </span>
            ) : (
              // The cap is known, the tally behind it is not: this form withholds its counts
              // from form_capacity(), and the rows below are not a count.
              <span>
                {maxResponses} <span className="text-sm font-semibold text-slate-400">max</span>
              </span>
            )}
          </StatBlock>
          <StatBlock label="Status">
            <span
              className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                availability.open ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'
              }`}
            >
              {availability.label}
            </span>
            {availability.detail && (
              <span className="ml-2 text-xs font-medium text-slate-400">{availability.detail}</span>
            )}
          </StatBlock>
          {showTickets && ticketCounts && (
            <StatBlock label="Checked in">
              <Link
                to={`/portal/tickets?form=${form.id}`}
                className="rounded transition hover:text-ieee-orange focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/40"
              >
                {ticketCounts.present}
                <span className="text-slate-400"> / {ticketCounts.total}</span>
                <span className="sr-only"> tickets checked in. Open this form’s tickets.</span>
              </Link>
            </StatBlock>
          )}

          <button
            onClick={() => setReloadToken((token) => token + 1)}
            disabled={refreshing}
            className={`${quietButton} ml-auto`}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>

        {(removedColumns.length > 0 || renamedColumns.length > 0) && (
          <div className="mb-4 flex flex-col gap-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-800">
            {removedColumns.length > 0 && (
              <p>
                {quoteList(removedColumns.map((column) => column.label))} answered before{' '}
                {removedColumns.length === 1 ? 'that question was' : 'those questions were'} removed from the form. The
                answers are kept here and in the export.
              </p>
            )}
            {renamedColumns.map((column) => (
              <p key={column.fieldId}>
                “{column.label}” was worded {quoteList(column.aliases)} when some of these responses came in.
              </p>
            ))}
          </div>
        )}

        {/* The topbar carries an export button only while there is something to export, so
            this one is the control that is always where the admin is looking — on the table
            it exports — and it states what it is waiting for instead of dimming. */}
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-slate-900">Collected responses</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {responses === null
                ? 'These could not be read, so nothing on this page counts as the answers this form holds.'
                : responses.length === 0
                  ? 'Nothing submitted yet.'
                  : `${truncated ? `The newest ${responses.length} of ${countedResponses}` : `${responses.length} ${responses.length === 1 ? 'response' : 'responses'}, newest first`}. The export carries every column below, including answers to questions that have since been removed.`}
            </p>
          </div>

          {responses === null ? (
            <span className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl border border-dashed border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-medium text-rose-600">
              <Download className="h-4 w-4" /> Nothing to export until the responses load
            </span>
          ) : responses.length === 0 ? (
            <span className="inline-flex items-center gap-2 whitespace-nowrap rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-2.5 text-sm font-medium text-slate-500">
              <Download className="h-4 w-4" /> No responses to export yet
            </span>
          ) : (
            <button onClick={handleDownloadCsv} className={primaryButton}>
              <Download className="h-4 w-4" /> Export {responses.length}{' '}
              {responses.length === 1 ? 'response' : 'responses'} to CSV
            </button>
          )}
        </div>

        {responses === null ? (
          <div className="rounded-2xl border border-black/5 bg-white px-6 py-16 text-center shadow-[0_8px_30px_rgba(10,10,12,0.06)]">
            <span className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-500">
              <ShieldAlert className="h-6 w-6" />
            </span>
            <h3 className="font-display text-base font-bold text-slate-700">Responses could not be loaded</h3>
            <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
              {responsesError ?? 'The answers could not be read.'} This form may still hold answers — an empty table
              here would be a guess, so there is none.
            </p>
            <button
              onClick={() => setReloadToken((token) => token + 1)}
              disabled={refreshing}
              className={`${primaryButton} mt-4`}
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} /> Try again
            </button>
          </div>
        ) : (
          <AdminTable
            columns={tableColumns}
            rows={responses}
            rowKey={(response) => response.id}
            pageSize={10}
            searchable={(response) => {
              const ticket = ticketsByResponse.get(response.id);
              return [
                response.studentEmail ?? 'Anonymous',
                // Both spellings of the code, so it is found however it was read out or typed.
                ...(ticket ? [ticket.code, formatTicketCode(ticket.code), TICKET_STATUS_LABEL[ticket.status]] : []),
                ...columns.map((column) => answerText(response.answers[column.fieldId])),
              ].join(' ');
            }}
            emptyTitle="No responses yet"
            emptyMessage="Answers appear here as soon as students submit this form."
          />
        )}
      </div>

      <Lightbox images={photos.images} index={photoIndex} onClose={closePhoto} onIndexChange={setPhotoIndex} />
    </div>
  );
}
