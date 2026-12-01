import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  AtSign,
  Copy,
  Download,
  ExternalLink,
  FileDown,
  Loader2,
  Mail,
  Plus,
  RefreshCw,
  ScanLine,
  Search,
  Send,
  ShieldAlert,
  Ticket as TicketIcon,
  X,
} from 'lucide-react';
import AdminTopbar from '@/components/admin/AdminTopbar';
import { AdminField, AdminSelect } from '@/components/admin/AdminField';
import ConfirmModal from '@/components/ui/ConfirmModal';
import EmptyState from '@/components/ui/EmptyState';
import Lightbox, { type LightboxImage } from '@/components/ui/Lightbox';
import EmailTicketsDrawer from '@/components/tickets/admin/EmailTicketsDrawer';
import TicketEditDrawer, { type TicketDetailsInput } from '@/components/tickets/admin/TicketEditDrawer';
import TicketHistoryDrawer from '@/components/tickets/admin/TicketHistoryDrawer';
import TicketList from '@/components/tickets/admin/TicketList';
import TicketMetrics from '@/components/tickets/admin/TicketMetrics';
import TicketShareDrawer from '@/components/tickets/admin/TicketShareDrawer';
import {
  FALLBACK_MAIL_SETTINGS,
  NO_ACTORS,
  errorBanner,
  latestMailByTicket,
  plural,
  primaryBtn,
  secondaryBtn,
  successBanner,
  ticketCsvColumns,
  ticketMatches,
  ticketsSentOut,
  type ActorNames,
} from '@/components/tickets/admin/ticketAdmin';
import { SITE_URL, formatTicketCode } from '@/config/site';
import { adminAuthService } from '@/services/adminAuthService';
import { formsService } from '@/services/formsService';
import { mailService } from '@/services/mailService';
import { TICKET_STATUS_LABEL, countTickets, ticketsService } from '@/services/ticketsService';
import {
  CONTENT_MANAGER_ROLE_NAMES,
  type FormDef,
  type MailConnection,
  type MailLogEntry,
  type MailSettings,
  type MailTemplate,
  type Ticket,
  type TicketStatus,
} from '@/types';
import { csvFilename, downloadCsv, toCsv } from '@/utils/csv';
import { copyText } from '@/utils/qr';

/**
 * The ticket desk: who registered for a form, who has been let in, and getting each person their
 * ticket.
 *
 * Built to be left open on event day. The gates check people in through their own accounts, and
 * every change reaches this page over a realtime channel, so the numbers move as the queue does;
 * coming back to the tab re-reads everything as well, because a laptop that slept through the
 * last hour of a realtime connection would otherwise sit there showing the morning.
 */

type StatusFilter = 'all' | TicketStatus;

const FILTERS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'pending', label: TICKET_STATUS_LABEL.pending },
  { value: 'present', label: TICKET_STATUS_LABEL.present },
  { value: 'absent', label: TICKET_STATUS_LABEL.absent },
  { value: 'cancelled', label: TICKET_STATUS_LABEL.cancelled },
];

/** Whether the ticket has been emailed (or copied out) to its holder. */
type SentFilter = 'any' | 'unsent' | 'sent';

const SENT_FILTERS: { value: SentFilter; label: string }[] = [
  { value: 'any', label: 'Any' },
  { value: 'unsent', label: 'Not sent yet' },
  { value: 'sent', label: 'Sent' },
];

/** How a bulk change reads in the confirmation line. */
const BULK_DONE: Record<'present' | 'absent' | 'pending', string> = {
  present: 'marked present',
  absent: 'marked absent',
  pending: 'set back to not checked in',
};

/**
 * Enough of the mail log to cover a large event. Older entries than this only cost a ticket its
 * mail badge, never its ticket.
 */
const MAIL_LOG_LIMIT = 1000;

const GATE_URL = `${SITE_URL}/verifier`;

const bulkBase =
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-semibold text-white transition focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange focus-visible:ring-offset-2 focus-visible:ring-offset-ieee-ink disabled:cursor-not-allowed disabled:opacity-50';
const bulkBtn = `${bulkBase} bg-white/10 hover:bg-white/20`;
const bulkPrimaryBtn = `${bulkBase} bg-ieee-orange hover:bg-ieee-orange-dark`;

const quietLink =
  'inline-flex items-center gap-1.5 rounded-lg px-1 py-0.5 text-sm font-semibold text-slate-600 transition hover:text-ieee-orange focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/60';

const nameOf = (ticket: Ticket) => ticket.attendeeName.trim() || 'This person';

const describe = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

const filterChip = (active: boolean) =>
  `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/60 ${
    active
      ? 'border-ieee-orange bg-ieee-orange text-white shadow-sm'
      : 'border-black/10 bg-white text-slate-600 hover:border-ieee-orange/40 hover:text-ieee-orange'
  }`;

const chipCount = (active: boolean) => `rounded-full px-1.5 font-mono text-[10px] ${active ? 'bg-white/20' : 'bg-slate-100 text-slate-500'}`;

function formLabel(form: FormDef): string {
  const notes = [form.issueTickets ? 'issues tickets' : '', form.status !== 'open' ? form.status : ''].filter(Boolean);
  return notes.length ? `${form.title} (${notes.join(', ')})` : form.title;
}

export default function AdminTicketsPage() {
  // Tickets hold names, email addresses and photos, and the database gives them to content
  // managers only; anyone else would be shown an empty desk that looks like nobody registered.
  const canManage = adminAuthService.canManageContent();

  const [searchParams, setSearchParams] = useSearchParams();
  const formId = searchParams.get('form') ?? '';
  /** ?ticket=<id> opens that ticket ready to send -- the Responses page links each row here. */
  const ticketParam = searchParams.get('ticket');

  const [forms, setForms] = useState<FormDef[] | null>(null);
  const [formsError, setFormsError] = useState<string | null>(null);

  // Each read is tagged with the form it belongs to. Switching forms must never leave the last
  // form's people under the new form's name -- that is the list somebody takes to the door.
  const [data, setData] = useState<{ formId: string; tickets: Ticket[] } | null>(null);
  const [mailLog, setMailLog] = useState<{ formId: string; log: MailLogEntry[] } | null>(null);
  const [registered, setRegistered] = useState<{ formId: string; count: number | null } | null>(null);
  const [loadError, setLoadError] = useState<{ formId: string; message: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [actors, setActors] = useState<ActorNames | null>(null);
  const [templates, setTemplates] = useState<MailTemplate[]>([]);
  const [settings, setSettings] = useState<MailSettings>(FALLBACK_MAIL_SETTINGS);
  const [connection, setConnection] = useState<MailConnection | null>(null);

  const [notice, setNotice] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [working, setWorking] = useState<'issue' | 'bulk' | null>(null);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sentFilter, setSentFilter] = useState<SentFilter>('any');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());

  const [editing, setEditing] = useState<{ ticket: Ticket | null } | null>(null);
  const [shareId, setShareId] = useState<string | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Ticket | null>(null);
  /**
   * Who "Email tickets" is for: the selected rows, or everyone still waiting for their ticket. Either
   * list is fixed when the drawer opens, so it does not shrink under the admin's eyes as the first
   * emails land and those people drop out of a "Not sent yet" or "Not checked in" filter.
   */
  const [emailFor, setEmailFor] = useState<{ kind: 'selected' | 'unsent'; ids: ReadonlySet<string> } | null>(null);
  /** A bulk email run keeps going while the drawer is open; it cannot be closed or restarted until it ends. */
  const [mailing, setMailing] = useState(false);
  const [photoIndex, setPhotoIndex] = useState<number | null>(null);

  const tickets = data && data.formId === formId ? data.tickets : null;
  const log = mailLog && mailLog.formId === formId ? mailLog.log : null;
  const failure = loadError && loadError.formId === formId ? loadError.message : null;
  const selectedForm = forms?.find((form) => form.id === formId) ?? null;
  const people = actors ?? NO_ACTORS;

  const say = (tone: 'error' | 'success', text: string) => setNotice({ tone, text });

  // A confirmation clears itself after a while, because it is pinned over the bottom of the list;
  // an error stays until it is dismissed, so it cannot be missed.
  useEffect(() => {
    if (notice?.tone !== 'success') return;
    const timer = setTimeout(() => setNotice((current) => (current === notice ? null : current)), 8000);
    return () => clearTimeout(timer);
  }, [notice]);

  // --- Loading -----------------------------------------------------------------------------

  useEffect(() => {
    if (!canManage) return;
    let alive = true;
    formsService
      .list()
      .then((rows) => {
        if (alive) setForms(rows);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setForms([]);
        setFormsError(describe(err, 'The forms could not be loaded.'));
      });
    return () => {
      alive = false;
    };
  }, [canManage]);

  // Everything the desk needs besides the tickets, read once. None of it is allowed to block the
  // list: without templates the share drawer falls back to its built-in message, without
  // settings to the default look, and without names a change still says "by a gate account".
  useEffect(() => {
    if (!canManage) return;
    let alive = true;
    ticketsService
      .actorNames()
      .then((names) => {
        if (alive) setActors(names);
      })
      .catch(() => {
        if (alive) setActors(NO_ACTORS);
      });
    mailService
      .listTemplates()
      .then((rows) => {
        if (alive) setTemplates(rows);
      })
      .catch(() => undefined);
    mailService
      .getSettings()
      .then((value) => {
        if (alive) setSettings(value);
      })
      .catch(() => undefined);
    void mailService.connection().then((value) => {
      if (alive) setConnection(value);
    });
    return () => {
      alive = false;
    };
  }, [canManage]);

  // Land on a form rather than on nothing: the newest one that issues tickets, or else the
  // newest form of all (the list comes newest first).
  useEffect(() => {
    if (!forms?.length || selectedForm) return;
    const preferred = forms.find((form) => form.issueTickets) ?? forms[0];
    setSearchParams({ form: preferred.id }, { replace: true });
  }, [forms, selectedForm, setSearchParams]);

  /**
   * Every read is numbered, and an answer older than one already shown is dropped. Realtime
   * events, the window regaining focus and the admin's own writes all trigger reads, and they can
   * come back in any order; without this a slow early answer could put back a status that a
   * faster later one had already moved on from.
   */
  const requestSeq = useRef(0);
  const appliedSeq = useRef(0);
  const load = useCallback(async (id: string) => {
    const seq = ++requestSeq.current;
    try {
      const [rows, entries, count] = await Promise.all([
        ticketsService.listForForm(id),
        // The mail column is a convenience; a log that cannot be read must not cost the desk its list.
        mailService.listLog({ formId: id, limit: MAIL_LOG_LIMIT }).catch(() => null),
        // Read fresh with the tickets, so "N have no ticket yet" grows as people register.
        formsService.countResponses(id).catch(() => null),
      ]);
      if (seq < appliedSeq.current) return;
      appliedSeq.current = seq;
      setData({ formId: id, tickets: rows });
      setRegistered({ formId: id, count });
      if (entries) setMailLog({ formId: id, log: entries });
      setLoadError(null);
    } catch (err) {
      if (seq < appliedSeq.current) return;
      setLoadError({ formId: id, message: describe(err, 'The tickets could not be loaded.') });
    }
  }, []);
  /** The admin's own write is newer than any read already in flight; those reads are dropped. */
  const supersedeReads = () => {
    appliedSeq.current = ++requestSeq.current;
  };

  useEffect(() => {
    if (!canManage || !formId) return;
    void load(formId);
    const unsubscribe = ticketsService.subscribe(formId, () => void load(formId));
    const onFocus = () => void load(formId);
    window.addEventListener('focus', onFocus);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', onFocus);
    };
  }, [canManage, formId, load]);

  // A gate account made after this page opened -- the usual case on event day -- is not in the
  // names read at the start. Ask again once for each id nobody has a name for yet.
  const actorsAsked = useRef(new Set<string>());
  useEffect(() => {
    if (!actors || !tickets) return;
    const unknown = new Set<string>();
    for (const ticket of tickets) {
      const verifier = ticket.statusChangedByVerifier;
      const user = ticket.statusChangedByUser;
      if (verifier && !actors.verifiers.has(verifier) && !actorsAsked.current.has(verifier)) unknown.add(verifier);
      if (user && !actors.users.has(user) && !actorsAsked.current.has(user)) unknown.add(user);
    }
    if (unknown.size === 0) return;
    unknown.forEach((id) => actorsAsked.current.add(id));
    ticketsService
      .actorNames()
      .then(setActors)
      .catch(() => undefined);
  }, [actors, tickets]);

  const refresh = async () => {
    if (!formId) return;
    setRefreshing(true);
    await load(formId);
    setRefreshing(false);
  };

  const reloadMail = () => {
    if (formId) void load(formId);
  };

  // --- Derived ------------------------------------------------------------------------------

  const counts = useMemo(() => countTickets(tickets ?? []), [tickets]);
  const latestMail = useMemo(() => latestMailByTicket(log ?? []), [log]);
  const sentOut = useMemo(() => ticketsSentOut(log ?? []), [log]);
  // Still waiting for their ticket. A cancelled ticket is not waiting for anything: it is someone
  // turned away, and sending to everyone must never reach them.
  const unsent = useMemo(
    () => (tickets ?? []).filter((ticket) => ticket.status !== 'cancelled' && !sentOut.has(ticket.id)),
    [tickets, sentOut]
  );
  const sentCount = useMemo(() => (tickets ?? []).filter((ticket) => sentOut.has(ticket.id)).length, [tickets, sentOut]);
  // With no email history read (yet, or at all) the filter is off: it would otherwise call every
  // ticket unsent, and its buttons are hidden then, so it could not even be cleared.
  const matchesSent = useCallback(
    (ticket: Ticket) =>
      sentFilter === 'any' ||
      !log ||
      (sentFilter === 'sent' ? sentOut.has(ticket.id) : ticket.status !== 'cancelled' && !sentOut.has(ticket.id)),
    [sentFilter, sentOut, log]
  );
  const rows = useMemo(
    () =>
      (tickets ?? []).filter(
        (ticket) => (statusFilter === 'all' || ticket.status === statusFilter) && matchesSent(ticket) && ticketMatches(ticket, query)
      ),
    [tickets, statusFilter, matchesSent, query]
  );
  // Only what is on screen: worked out against the filtered rows, so a selection made on another
  // form, or a ticket the filter or search now hides (or a gate moved out of it), is never acted on.
  const selectedTickets = useMemo(() => rows.filter((ticket) => selected.has(ticket.id)), [rows, selected]);

  const photoTickets = useMemo(() => (tickets ?? []).filter((ticket) => ticket.photoUrl), [tickets]);
  const photos = useMemo<LightboxImage[]>(
    () =>
      photoTickets.map((ticket) => ({
        id: ticket.id,
        url: ticket.photoUrl ?? '',
        caption: `${ticket.attendeeName || 'No name given'} · ${formatTicketCode(ticket.code)}`,
      })),
    [photoTickets]
  );
  // Stable, because the viewer re-arms its keyboard handling and focus whenever these change, and
  // this page re-renders on every check-in.
  const closePhoto = useCallback(() => setPhotoIndex(null), []);

  // Opened from a link to one ticket: shown ready to send once the list is in, and the parameter
  // dropped, so a refresh or the Back button does not open it again.
  useEffect(() => {
    if (!ticketParam || !tickets) return;
    if (tickets.some((ticket) => ticket.id === ticketParam)) setShareId(ticketParam);
    else setNotice({ tone: 'error', text: 'That ticket is not on this form any more. It may have been deleted.' });
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('ticket');
        return next;
      },
      { replace: true }
    );
  }, [ticketParam, tickets, setSearchParams]);

  const shareTicket = tickets?.find((ticket) => ticket.id === shareId) ?? null;
  const emailTickets = emailFor ? (tickets ?? []).filter((ticket) => emailFor.ids.has(ticket.id)) : [];
  const sendsLater = Boolean(selectedForm?.issueTickets) && selectedForm?.ticketDelivery === 'manual';
  const historyTicket = tickets?.find((ticket) => ticket.id === historyId) ?? null;

  const responseCount = registered && registered.formId === formId ? registered.count : null;
  const withoutTicket =
    responseCount !== null && tickets ? Math.max(0, responseCount - tickets.filter((ticket) => ticket.responseId).length) : 0;

  // --- Writes -------------------------------------------------------------------------------

  const markBusy = (ids: string[], busy: boolean) =>
    setBusyIds((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (busy) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const merge = (updated: Ticket[]) => {
    supersedeReads();
    setData((current) => {
      if (!current || updated.length === 0) return current;
      const byId = new Map(updated.map((ticket) => [ticket.id, ticket]));
      return { ...current, tickets: current.tickets.map((ticket) => byId.get(ticket.id) ?? ticket) };
    });
  };

  const setStatus = async (ticket: Ticket, status: TicketStatus) => {
    markBusy([ticket.id], true);
    try {
      merge([await ticketsService.setStatus(ticket.id, status, ticket.status)]);
      if (status === 'cancelled') {
        say('success', `${nameOf(ticket)}'s ticket is cancelled. The gate will turn it away until you restore it.`);
      } else if (ticket.status === 'cancelled') {
        say('success', `${nameOf(ticket)}'s ticket is restored and can be used at the gate again.`);
      }
    } catch (err) {
      say('error', describe(err, 'The status could not be changed. Please try again.'));
    } finally {
      markBusy([ticket.id], false);
    }
  };

  const setStatusForSelected = async (status: 'present' | 'absent' | 'pending') => {
    // Cancelled tickets are left alone: marking one present would quietly un-cancel it, which is
    // a decision somebody should take on purpose, one ticket at a time.
    const cancelled = selectedTickets.filter((ticket) => ticket.status === 'cancelled').length;
    const targets = selectedTickets.filter((ticket) => ticket.status !== 'cancelled' && ticket.status !== status);
    const leftAlone = cancelled ? ` ${plural(cancelled, 'cancelled ticket')} left as ${cancelled === 1 ? 'it is' : 'they are'}.` : '';

    if (targets.length === 0) {
      say(
        'success',
        cancelled === selectedTickets.length
          ? 'Every selected ticket is cancelled, so nothing was changed. Restore a ticket from its row first.'
          : `Nothing to change: the selected tickets are already ${TICKET_STATUS_LABEL[status].toLowerCase()}.${leftAlone}`
      );
      return;
    }

    const ids = targets.map((ticket) => ticket.id);
    setWorking('bulk');
    markBusy(ids, true);
    try {
      const updated = await ticketsService.setStatusMany(ids, status);
      merge(updated);
      const missed = targets.length - updated.length;
      say(
        missed > 0 ? 'error' : 'success',
        `${plural(updated.length, 'ticket')} ${BULK_DONE[status]}.${
          missed > 0 ? ` ${missed} could not be changed — reload to see what is stored.` : ''
        }${leftAlone}`
      );
    } catch (err) {
      say('error', describe(err, 'The tickets could not be changed. Please try again.'));
    } finally {
      markBusy(ids, false);
      setWorking(null);
    }
  };

  const issueAll = async () => {
    if (!formId) return;
    setWorking('issue');
    try {
      const issued = await ticketsService.issueForForm(formId);
      say('success', issued > 0 ? `${plural(issued, 'ticket')} issued.` : 'Everyone already has a ticket.');
      await load(formId);
    } catch (err) {
      say('error', describe(err, 'The tickets could not be issued. Please try again.'));
    } finally {
      setWorking(null);
    }
  };

  /** Throws on failure, so the drawer can say why inside itself. */
  const saveDetails = async (input: TicketDetailsInput) => {
    if (!editing || !formId) return;
    if (editing.ticket) {
      const saved = await ticketsService.update(editing.ticket.id, input);
      merge([saved]);
      setEditing(null);
      say('success', `${nameOf(saved)}'s ticket is updated.`);
      return;
    }

    const created = await ticketsService.createManual(formId, input);
    supersedeReads();
    setData((current) =>
      current && current.formId === created.formId
        ? { ...current, tickets: [...current.tickets.filter((ticket) => ticket.id !== created.id), created] }
        : current
    );
    setEditing(null);
    // Straight on to sharing it: a ticket added by hand is almost always about to be handed over.
    setShareId(created.id);
    say('success', `Ticket added for ${nameOf(created)}.`);
  };

  const confirmDelete = async () => {
    const ticket = deleting;
    if (!ticket) return;
    setDeleting(null);
    markBusy([ticket.id], true);
    try {
      await ticketsService.remove(ticket.id);
      supersedeReads();
      setData((current) =>
        current ? { ...current, tickets: current.tickets.filter((item) => item.id !== ticket.id) } : current
      );
      setSelected((current) => {
        const next = new Set(current);
        next.delete(ticket.id);
        return next;
      });
      say('success', `${nameOf(ticket)}'s ticket is deleted.`);
    } catch (err) {
      say('error', describe(err, 'The ticket could not be deleted. Please try again.'));
    } finally {
      markBusy([ticket.id], false);
    }
  };

  const copyAddresses = async (list: Ticket[]) => {
    const emails = [...new Set(list.map((ticket) => ticket.attendeeEmail.trim()).filter(Boolean))];
    if (emails.length === 0) {
      say('error', 'None of the selected people have an email address.');
      return;
    }
    if (await copyText(emails.join(', '))) {
      say(
        'success',
        `${plural(emails.length, 'email address', 'email addresses')} copied. Paste them into Bcc, so nobody sees everyone else's address.`
      );
    } else {
      say('error', 'Your browser did not allow copying. Please try again.');
    }
  };

  const copyGateLink = async () => {
    if (await copyText(GATE_URL)) {
      say('success', 'Gate link copied. Send it to the security team with the usernames and passwords from Gate Verifiers.');
    } else {
      say('error', `Your browser did not allow copying. The gate page is ${GATE_URL}`);
    }
  };

  const exportRows = (list: Ticket[], suffix: string) => {
    if (!selectedForm || list.length === 0) return;
    downloadCsv(csvFilename(`${selectedForm.title}-${suffix}`), toCsv(list, ticketCsvColumns(people)));
  };

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleAll = (ids: string[], select: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (select) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const changeForm = (id: string) => {
    setSearchParams({ form: id });
    setSelected(new Set());
    setNotice(null);
  };

  // --- Rendering ----------------------------------------------------------------------------

  if (!canManage) {
    return (
      <div>
        <AdminTopbar title="Tickets" subtitle="Attendance and QR tickets" />
        <div className="p-4 sm:p-6">
          <div className="flex flex-col items-center justify-center rounded-2xl border border-black/5 bg-white px-6 py-16 text-center shadow-[0_8px_30px_rgba(10,10,12,0.06)]">
            <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-500">
              <ShieldAlert className="h-6 w-6" />
            </span>
            <h3 className="font-display text-base font-bold text-slate-700">You do not have access</h3>
            <p className="mt-1 max-w-md text-sm text-slate-500">
              Tickets carry people's names, email addresses and photos, so only {CONTENT_MANAGER_ROLE_NAMES} can open the
              ticket desk.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const busyTop = working !== null || !selectedForm;

  return (
    <div>
      <AdminTopbar
        title="Tickets"
        subtitle="Attendance and QR tickets"
        action={
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={!formId || refreshing}
            aria-label="Refresh the tickets"
            title="Refresh the tickets"
            className="flex h-9 items-center gap-1.5 rounded-xl border border-black/5 bg-white px-3 text-sm font-semibold text-slate-600 transition hover:border-ieee-orange/40 hover:text-ieee-orange focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/60 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        }
      />

      <div className="flex flex-col gap-4 p-4 sm:p-6">
        {formsError && (
          <div role="alert" className={errorBanner}>
            {formsError}
          </div>
        )}

        <section aria-label="Form and actions" className="rounded-2xl border border-black/5 bg-white p-4 shadow-[0_8px_30px_rgba(10,10,12,0.06)] sm:p-5">
          <div className="flex flex-col gap-4 xl:flex-row xl:items-end">
            <div className="min-w-0 xl:flex-1">
              <AdminField label="Registration form">
                <AdminSelect value={formId} disabled={!forms?.length} onChange={(event) => changeForm(event.target.value)}>
                  {forms === null && <option value="">Loading forms…</option>}
                  {forms?.length === 0 && <option value="">No forms to choose from</option>}
                  {forms && forms.length > 0 && !selectedForm && <option value="">Choose a form</option>}
                  {forms?.map((form) => (
                    <option key={form.id} value={form.id}>
                      {formLabel(form)}
                    </option>
                  ))}
                </AdminSelect>
              </AdminField>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={`${primaryBtn} flex-1 sm:flex-none`} disabled={busyTop} onClick={() => void issueAll()}>
                {working === 'issue' ? <Loader2 className="h-4 w-4 animate-spin" /> : <TicketIcon className="h-4 w-4" />}
                Issue tickets for all registrations
              </button>
              <button
                type="button"
                className={`${secondaryBtn} flex-1 sm:flex-none`}
                disabled={!selectedForm}
                onClick={() => setEditing({ ticket: null })}
              >
                <Plus className="h-4 w-4" /> Add a ticket
              </button>
              <button
                type="button"
                className={`${secondaryBtn} flex-1 sm:flex-none`}
                disabled={!tickets?.length}
                onClick={() => exportRows(tickets ?? [], 'tickets')}
              >
                <Download className="h-4 w-4" /> Export CSV
              </button>
            </div>
          </div>

          {selectedForm && !selectedForm.issueTickets && (
            <div className="mt-4 flex gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p>
                This form does not issue tickets by itself, so new registrations will not get one. Turn on tickets in the{' '}
                <Link to={`/portal/forms/${selectedForm.id}/edit`} className="font-semibold underline hover:text-ieee-orange">
                  form builder
                </Link>
                , or press “Issue tickets for all registrations” whenever you want to catch up.
              </p>
            </div>
          )}
          {withoutTicket > 0 && (
            <p className="mt-3 text-sm text-slate-600">
              {plural(withoutTicket, 'registration has', 'registrations have')} no ticket yet.
            </p>
          )}

          {sendsLater && selectedForm && (
            <div className="mt-4 flex flex-col gap-3 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex gap-3">
                <Send className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div>
                  <p>
                    <span className="font-semibold">You send this form&rsquo;s tickets.</span> Nobody sees their ticket until
                    you send it: press <span className="font-semibold">Send</span> on a row for one person, or email everyone
                    still waiting at once. Cancel anyone you turn away first, so they are skipped.
                  </p>
                  <p className="mt-1 text-xs text-sky-800">
                    {tickets && log ? `${sentCount} sent · ${unsent.length} not sent yet · ` : tickets ? 'Checking which tickets were already sent… · ' : ''}
                    <Link to={`/portal/forms/${selectedForm.id}/edit`} className="font-semibold underline hover:text-ieee-orange">
                      Change this in the form builder
                    </Link>
                  </p>
                </div>
              </div>
              <button
                type="button"
                className={`${primaryBtn} shrink-0`}
                // Never before the email history is read: without it everyone looks "not sent", and
                // the people who already have their ticket would be sent it again.
                disabled={!tickets || !log || unsent.length === 0 || mailing}
                onClick={() => setEmailFor({ kind: 'unsent', ids: new Set(unsent.map((ticket) => ticket.id)) })}
              >
                <Mail className="h-4 w-4" />
                {!log ? 'Email everyone not sent yet' : unsent.length === 0 ? 'Everyone has their ticket' : `Email the ${unsent.length} not sent yet`}
              </button>
            </div>
          )}

          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-black/5 pt-3">
            <Link to="/portal/verifiers" className={quietLink}>
              <ScanLine className="h-4 w-4" /> Gate Verifiers
            </Link>
            <a href={GATE_URL} target="_blank" rel="noreferrer" className={quietLink}>
              <ExternalLink className="h-4 w-4" /> Open the gate page
              <span className="sr-only"> in a new tab</span>
            </a>
            <button type="button" className={quietLink} onClick={() => void copyGateLink()}>
              <Copy className="h-4 w-4" /> Copy gate link
            </button>
            <span className="inline-flex items-center gap-2 text-xs text-slate-500 sm:ml-auto">
              <span className="relative flex h-2 w-2" aria-hidden="true">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75 motion-reduce:hidden" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </span>
              Live: check-ins at the gate show up here as they happen
            </span>
          </div>
        </section>

        {tickets && <TicketMetrics counts={counts} />}

        {failure && tickets && (
          <div role="alert" className={errorBanner}>
            The list could not be refreshed: {failure} What you see may be out of date.
          </div>
        )}

        {forms?.length === 0 ? (
          // When the forms could not be read, the banner above already says so; "no forms yet"
          // under it would be a guess.
          formsError ? null : (
            <EmptyState
              icon="ticket"
              title="No registration forms yet"
              description="Tickets belong to a registration form. Build one, turn on tickets, and come back here."
              action={
                <Link to="/portal/forms/new" className={primaryBtn}>
                  <Plus className="h-4 w-4" /> Build a form
                </Link>
              }
            />
          )
        ) : !formId || (tickets === null && !failure) ? (
          <div role="status" className="h-80 animate-pulse rounded-2xl border border-black/5 bg-white">
            <span className="sr-only">Loading the tickets…</span>
          </div>
        ) : tickets === null ? (
          <div className="rounded-2xl border border-black/5 bg-white px-6 py-16 text-center shadow-[0_8px_30px_rgba(10,10,12,0.06)]">
            <span className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-500">
              <ShieldAlert className="h-6 w-6" />
            </span>
            <h3 className="font-display text-base font-bold text-slate-700">The tickets could not be loaded</h3>
            <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
              {failure} This form may well have tickets; an empty list here would be a guess, so there is none.
            </p>
            <button type="button" onClick={() => void refresh()} disabled={refreshing} className={`${primaryBtn} mt-4`}>
              <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} /> Try again
            </button>
          </div>
        ) : tickets.length === 0 ? (
          <EmptyState
            icon="ticket"
            title="No tickets yet"
            description={
              selectedForm?.issueTickets
                ? 'Tickets are issued as people register. Anyone who registered before tickets were turned on gets theirs with “Issue tickets for all registrations”.'
                : 'This form has no tickets. Issue them for everyone who has registered, or add one by hand for a guest.'
            }
          />
        ) : (
          <section aria-label="Tickets" className="flex flex-col gap-3">
            <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
              <div className="flex flex-col gap-2">
                <div role="group" aria-label="Show tickets by status" className="flex flex-wrap gap-2">
                  {FILTERS.map((filter) => {
                    const count = filter.value === 'all' ? tickets.length : counts[filter.value];
                    const active = statusFilter === filter.value;
                    return (
                      <button
                        key={filter.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setStatusFilter(filter.value)}
                        className={filterChip(active)}
                      >
                        {filter.label}
                        <span className={chipCount(active)}>{count}</span>
                      </button>
                    );
                  })}
                </div>
                {/* Only with the email history read: without it every ticket would count as unsent. */}
                {log && (
                  <div role="group" aria-label="Show tickets by whether they have been sent" className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-slate-500">Ticket sent:</span>
                    {SENT_FILTERS.map((filter) => {
                      const count = filter.value === 'any' ? tickets.length : filter.value === 'sent' ? sentCount : unsent.length;
                      const active = sentFilter === filter.value;
                      return (
                        <button
                          key={filter.value}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setSentFilter(filter.value)}
                          className={filterChip(active)}
                        >
                          {filter.label}
                          <span className={chipCount(active)}>{count}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="relative xl:w-80 xl:shrink-0">
                <label htmlFor="ticket-search" className="sr-only">
                  Search tickets by name, email or code
                </label>
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                <input
                  id="ticket-search"
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search name, email or code"
                  autoComplete="off"
                  className="w-full rounded-xl border border-black/10 bg-white py-2.5 pl-9 pr-9 text-sm text-slate-800 outline-none transition placeholder:text-slate-400 focus:border-ieee-orange focus:ring-2 focus:ring-ieee-orange/20"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    aria-label="Clear the search"
                    className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-slate-400 transition hover:bg-black/5 hover:text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange/60"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>

            <p className="text-xs text-slate-500" aria-live="polite">
              {rows.length === tickets.length
                ? `${plural(tickets.length, 'ticket')}`
                : `${rows.length} of ${plural(tickets.length, 'ticket')} shown`}
            </p>

            {rows.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-6 py-12 text-center">
                <h3 className="font-display text-base font-bold text-slate-700">No tickets match</h3>
                <p className="mt-1 text-sm text-slate-500">Try another search, or show every ticket.</p>
                <button
                  type="button"
                  className={`${secondaryBtn} mt-4`}
                  onClick={() => {
                    setQuery('');
                    setStatusFilter('all');
                    setSentFilter('any');
                  }}
                >
                  Show all tickets
                </button>
              </div>
            ) : (
              <TicketList
                rows={rows}
                resetKey={`${formId}|${statusFilter}|${sentFilter}|${query}`}
                selected={selected}
                onToggle={toggle}
                onToggleAll={toggleAll}
                actors={people}
                latestMail={latestMail}
                busyIds={busyIds}
                onSetStatus={(ticket, status) => void setStatus(ticket, status)}
                onShare={(ticket) => setShareId(ticket.id)}
                onEdit={(ticket) => setEditing({ ticket })}
                onHistory={(ticket) => setHistoryId(ticket.id)}
                onDelete={setDeleting}
                onOpenPhoto={(ticket) => {
                  const index = photoTickets.findIndex((item) => item.id === ticket.id);
                  if (index >= 0) setPhotoIndex(index);
                }}
              />
            )}
          </section>
        )}

        {/* Feedback and the bulk actions stay pinned to the bottom of the screen, so a change made
            on row 150 is answered where the admin is looking, not at the top of the page. */}
        {(notice || selectedTickets.length > 0) && (
          <div className="sticky bottom-3 z-20 flex flex-col gap-2 sm:bottom-4">
            {notice && (
              <div
                role={notice.tone === 'error' ? 'alert' : 'status'}
                className={`flex items-start justify-between gap-3 shadow-lg ${notice.tone === 'error' ? errorBanner : successBanner}`}
              >
                <span>{notice.text}</span>
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  aria-label="Dismiss this message"
                  className="-mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition hover:bg-black/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-current"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            {selectedTickets.length > 0 && (
              <div
                role="region"
                aria-label="Actions for the selected tickets"
                className="rounded-2xl border border-white/10 bg-ieee-ink p-3 text-white shadow-[0_18px_40px_rgba(10,10,12,0.3)] sm:p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold">{plural(selectedTickets.length, 'ticket')} selected</p>
                  <button
                    type="button"
                    onClick={() => setSelected(new Set())}
                    className="rounded-lg px-2 py-1 text-xs font-semibold text-white/70 transition hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-ieee-orange"
                  >
                    Clear selection
                  </button>
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <span className="text-xs text-white/60">Mark as</span>
                  {(['present', 'absent', 'pending'] as const).map((status) => (
                    <button
                      key={status}
                      type="button"
                      className={bulkBtn}
                      disabled={working !== null}
                      onClick={() => void setStatusForSelected(status)}
                    >
                      {TICKET_STATUS_LABEL[status]}
                    </button>
                  ))}
                  {working === 'bulk' && <Loader2 className="h-4 w-4 animate-spin text-white/70" aria-label="Saving" />}
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={bulkPrimaryBtn}
                    disabled={mailing}
                    onClick={() => setEmailFor({ kind: 'selected', ids: new Set(selectedTickets.map((ticket) => ticket.id)) })}
                  >
                    <Mail className="h-3.5 w-3.5" /> Email tickets
                  </button>
                  <button type="button" className={bulkBtn} onClick={() => void copyAddresses(selectedTickets)}>
                    <AtSign className="h-3.5 w-3.5" /> Copy email addresses
                  </button>
                  <button type="button" className={bulkBtn} onClick={() => exportRows(selectedTickets, 'selected-tickets')}>
                    <FileDown className="h-3.5 w-3.5" /> Export selected
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <TicketEditDrawer
        open={!!editing}
        ticket={editing?.ticket ?? null}
        onClose={() => setEditing(null)}
        onSave={saveDetails}
      />

      <TicketShareDrawer
        ticket={shareTicket}
        onClose={() => setShareId(null)}
        formId={formId}
        formTitle={selectedForm?.title ?? ''}
        templates={templates}
        preferredTemplateId={selectedForm?.ticketTemplateId}
        settings={settings}
        connection={connection}
        latestMail={shareTicket ? latestMail.get(shareTicket.id) : undefined}
        onMailChanged={reloadMail}
      />

      <TicketHistoryDrawer ticket={historyTicket} actors={people} onClose={() => setHistoryId(null)} />

      <EmailTicketsDrawer
        open={!!emailFor}
        onClose={() => {
          if (!mailing) setEmailFor(null);
        }}
        subtitle={emailFor?.kind === 'unsent' ? `Everyone not sent their ticket yet: ${plural(emailTickets.length, 'person', 'people')}` : undefined}
        onBusyChange={setMailing}
        tickets={emailTickets}
        templates={templates}
        preferredTemplateId={selectedForm?.ticketTemplateId}
        latestMail={latestMail}
        onSent={(summary, ok) => {
          say(ok ? 'success' : 'error', summary);
          reloadMail();
        }}
        onConnection={setConnection}
      />

      <ConfirmModal
        open={!!deleting}
        title="Delete this ticket?"
        description={
          deleting
            ? `${nameOf(deleting)}'s ticket ${formatTicketCode(deleting.code)} stops working at the gate straight away, and this cannot be undone.${
                deleting.responseId
                  ? ' Their registration stays on the form; issuing tickets again would give them a new code.'
                  : ''
              } To keep someone out for now, cancel the ticket instead — that can be undone.`
            : undefined
        }
        confirmLabel="Delete ticket"
        danger
        onCancel={() => setDeleting(null)}
        onConfirm={() => void confirmDelete()}
      />

      <Lightbox images={photos} index={photoIndex} onClose={closePhoto} onIndexChange={setPhotoIndex} />
    </div>
  );
}
